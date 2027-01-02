/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type * as playwright from '@playwright/test';
import { Code } from './code';
import { acceptToolConfirmationIfPresent } from './chat';
import { closeModelConfigDetails, IModelConfigSection, openModelConfigDetails, readModelConfigSections, selectModelConfigDetailsOption } from './modelConfigPicker';
import { QuickAccess } from './quickaccess';

const AGENTS_WORKBENCH = '.agent-sessions-workbench';
const NEW_SESSION_VIEW = '.sessions-chat-widget .new-chat-widget-container';
const SESSION_TYPE_PICKER = '.sessions-chat-session-type-picker .action-label';
const SESSION_TYPE_PICKER_VISIBLE = `${SESSION_TYPE_PICKER}:not(.hidden)`;
const WORKSPACE_PICKER = `${NEW_SESSION_VIEW} .sessions-workspace-picker-trigger .action-label`;
const ENVIRONMENT_PICKER = `${NEW_SESSION_VIEW} [data-session-picker-id="sessions.focusNewSessionEnvironmentPicker"] .action-label`;
const WORKSPACE_PICKER_ROW = '.action-widget .sessions-new-chat-picker-list .monaco-list-row.action';
const WORKSPACE_PICKER_DEV_CONTAINER_ROW = `${WORKSPACE_PICKER_ROW}:has(.action-list-submenu-indicator.has-submenu):not([aria-label="Remote"]):not([aria-label="Chat"])`;
const WORKSPACE_PICKER_SUBMENU_ROW = '.action-list-submenu-panel .monaco-list-row.action';
// The new-session composer hosts the workbench `ChatInputPart`, like the active session.
const NEW_SESSION_COMPOSER = `${NEW_SESSION_VIEW} .sessions-shared-chat-input`;
const NEW_CHAT_EDITOR = `${NEW_SESSION_COMPOSER} .interactive-input-part .monaco-editor[role="code"]`;
const SEND_BUTTON_ENABLED = `${NEW_SESSION_COMPOSER} .chat-execute-toolbar .action-item.chat-submit-button:not(.disabled) > .action-label`;
const ACTIVE_SESSION = `${AGENTS_WORKBENCH} .session-view.is-active`;
const ACTIVE_SESSION_INPUT_EDITOR = `${ACTIVE_SESSION} .interactive-session .interactive-input-part .monaco-editor[role="code"]`;
const ACTIVE_SESSION_SEND_BUTTON_ENABLED = `${ACTIVE_SESSION} .interactive-session .chat-input-toolbars > .chat-execute-toolbar .monaco-action-bar .action-item:not(.disabled) > .action-label.codicon-arrow-up-compact`;
const ACTIVE_SESSION_STOP_BUTTON_ENABLED = `${ACTIVE_SESSION} .interactive-session .chat-execute-toolbar .action-item:not(.disabled) > .action-label.codicon-stop-circle`;
const RESPONSE = `${AGENTS_WORKBENCH} .interactive-item-container.interactive-response`;
const SESSION_LIST_ROW = `${AGENTS_WORKBENCH} .sessions-list-control .monaco-list-row`;
const REMOTES_WIDGET = '.remotes-widget:visible';
// The workbench keeps other, hidden menus in the DOM, such as those of the custom title bar.
const OPEN_MENU = '.monaco-menu:visible';

// The Agents Window active session input reuses the workbench `ChatInputPart`,
// so its model picker renders the same `.model-picker-name` / `.model-picker-config`
// buttons as the panel chat (see `test/automation/src/chat.ts`). Scope to the
// active session view so we never touch the new-session homepage's picker.
const ACTIVE_SESSION_MODEL_PICKER_NAME = `${ACTIVE_SESSION} .interactive-input-part .model-picker-name`;
const ACTIVE_SESSION_MODEL_PICKER_CONFIG = `${ACTIVE_SESSION} .interactive-input-part .model-picker-config`;
// The action widget popup (model list / config dropdown) is rendered at the
// document body, not inside the chat view, so these selectors are unscoped.
const ACTION_WIDGET = '.action-widget';
const ACTION_WIDGET_ROW = '.action-widget .monaco-list-row.action';

// Context-usage gauge in the active session's secondary toolbar. The inline
// widget only renders a percentage; the absolute context-window denominator
// lives in the click-through details popup (rendered in a body-level hover).
const ACTIVE_SESSION_CONTEXT_USAGE = `${ACTIVE_SESSION} .chat-context-usage-widget`;
const CONTEXT_USAGE_DETAILS = '.chat-context-usage-details';
// The token-count label is the unclassed `<span>` in `.quota-label` (the
// sibling `span.quota-value` holds the percentage).
const CONTEXT_USAGE_TOKEN_LABEL = `${CONTEXT_USAGE_DETAILS} .quota-label span:not(.quota-value)`;

export class AgentsWindow {

	constructor(private code: Code, private quickaccess: QuickAccess) { }

	private get newChatEditorInputSelector(): string {
		return `${NEW_CHAT_EDITOR} ${this.code.editContextEnabled ? '.native-edit-context' : 'textarea'}`;
	}

	private get activeSessionInputSelector(): string {
		return `${ACTIVE_SESSION_INPUT_EDITOR} ${this.code.editContextEnabled ? '.native-edit-context' : 'textarea'}`;
	}

	/**
	 * Run the "Open in Agents" command from the normal workbench window.
	 * VS Code opens a new Agents Window with the current workspace folder
	 * pre-selected in the workspace picker.
	 *
	 * After calling this, use {@link switchToAgentsWindow} to move the
	 * driver focus to the newly opened Agents Window.
	 */
	async openCurrentFolderInAgentsWindow(): Promise<void> {
		await this.quickaccess.runCommand('workbench.action.openWorkspaceInAgentsWindow');
	}

	/**
	 * Start a new session from inside the Agents Window by executing
	 * `workbench.action.sessions.newChat` via the command palette. We
	 * avoid a raw keybinding dispatch because the action's Ctrl+L
	 * binding is gated on `!editorAreaFocus`, which is false after
	 * interacting with the chat editor.
	 */
	async startNewSession(): Promise<void> {
		await this.quickaccess.runCommand('workbench.action.sessions.newChat');
		await this.waitForNewSessionView();
	}

	/**
	 * Wait for a new Electron window to appear beyond the current count,
	 * then switch the driver to it. Returns once the Agents Window's
	 * workbench is restored so the caller can immediately drive UI.
	 */
	async switchToAgentsWindow(previousWindowCount: number, timeoutMs: number = 30_000): Promise<void> {
		const deadline = Date.now() + timeoutMs;
		while (Date.now() < deadline) {
			const windows = this.code.driver.getAllWindows();
			if (windows.length > previousWindowCount) {
				const newIndex = windows.length - 1;
				this.code.driver.switchToWindow(newIndex);
				// Wait for the Agents workbench DOM to be installed instead of
				// sleeping a fixed amount — Copilot review feedback #317545.
				await this.code.waitForElement(AGENTS_WORKBENCH);
				// Client tools such as create_dev_container are registered by
				// AfterRestored contributions, and a turn only gets the tools
				// registered when it starts.
				await this.code.whenWorkbenchRestored();
				return;
			}
			await new Promise(r => setTimeout(r, 300));
		}
		throw new Error(`Timed out waiting for Agents Window to open (${previousWindowCount} → more windows)`);
	}

	/**
	 * Wait until the new-session homepage is visible and the session type
	 * picker is populated (i.e. no longer has the `.hidden` class). The
	 * picker is hidden until the provider has loaded session types; clicking
	 * it before that point silently does nothing.
	 */
	async waitForNewSessionView(retryCount: number = 600): Promise<void> {
		await this.code.waitForElement(NEW_SESSION_VIEW, undefined, retryCount);
		await this.code.waitForElement(SESSION_TYPE_PICKER_VISIBLE, undefined, retryCount);
	}

	async waitForActiveSessionView(timeoutMs: number = 30_000): Promise<void> {
		const retryCount = Math.ceil(timeoutMs / 100);
		await this.code.waitForElement(NEW_SESSION_VIEW, result => !result, retryCount);
		await this.code.waitForElement(ACTIVE_SESSION_INPUT_EDITOR, undefined, retryCount);
	}

	async waitForSessionPreparation(prompt: string): Promise<void> {
		const page = this.code.driver.currentPage;
		const progress = page.locator(`${ACTIVE_SESSION} .interactive-response .progress-container`).filter({ has: page.getByRole('button', { name: 'Show Log', exact: true }) });
		await page.locator(`${ACTIVE_SESSION} .interactive-response`).getByText('Starting Dev Container', { exact: false }).waitFor({ state: 'visible', timeout: 30_000 });
		await page.locator(`${ACTIVE_SESSION} .interactive-request .rendered-markdown`).getByText(prompt, { exact: true }).waitFor({ state: 'visible' });
		await progress.getByRole('button', { name: 'Show Log', exact: true }).waitFor({ state: 'visible' });
		if (await progress.locator('.xterm-screen').count()) {
			throw new Error('Startup logs must remain in the output channel, not the transcript');
		}
		await page.locator(NEW_SESSION_VIEW).waitFor({ state: 'hidden' });
		await page.locator(ACTIVE_SESSION_INPUT_EDITOR).waitFor({ state: 'visible' });
		await page.locator(ACTIVE_SESSION_STOP_BUTTON_ENABLED).waitFor({ state: 'visible' });
		await page.locator(`${ACTIVE_SESSION} .chat-input-toolbar[inert]`).waitFor({ state: 'visible' });
		await page.locator(`${ACTIVE_SESSION} .chat-attachments-container[inert]`).waitFor({ state: 'attached' });
		await page.waitForFunction(selector => !!document.querySelector(selector)?.closest('[inert]'), ACTIVE_SESSION_INPUT_EDITOR);
		await page.locator(ACTIVE_SESSION_SEND_BUTTON_ENABLED).waitFor({ state: 'hidden' });
	}

	async showSessionPreparationLog(): Promise<void> {
		const page = this.code.driver.currentPage;
		await page.locator(`${ACTIVE_SESSION} .interactive-response`).getByRole('button', { name: 'Show Log', exact: true }).click();
		await this.waitForDevContainerLogAndClose();
	}

	/**
	 * Clicks a link in the active session's response that runs `commandId`, accepting tool confirmations until it
	 * renders, and waits for the Dev Container log that it opens.
	 */
	async showDevContainerLogFromLink(commandId: string, timeoutMs = 5 * 60 * 1000): Promise<void> {
		const page = this.code.driver.currentPage;
		const link = page.locator(`${ACTIVE_SESSION} .interactive-response a[data-href^="command:${commandId}"]`).first();
		const deadline = Date.now() + timeoutMs;
		while (!await link.isVisible()) {
			if (Date.now() > deadline) {
				throw new Error(`Timed out waiting for a link that runs ${commandId}`);
			}
			await acceptToolConfirmationIfPresent(this.code);
			await new Promise(resolve => setTimeout(resolve, 100));
		}
		await link.click();
		await this.waitForDevContainerLogAndClose();
	}

	private async waitForDevContainerLogAndClose(): Promise<void> {
		const page = this.code.driver.currentPage;
		await page.locator('.output-view .monaco-editor').waitFor({ state: 'visible' });
		// The log of a Dev Container environment starts with its Docker commands, before the Dev Containers CLI writes to it.
		await this.code.waitForTextContent('.output-view .view-lines', undefined, text => /Starting Dev Container|Dev Containers|Start:|\$\s*docker/.test(text.replace(/\u00a0/g, ' ')));
		await this.quickaccess.runCommand('workbench.action.closePanel');
	}

	async verifyInputEnabledAfterPreparation(): Promise<void> {
		const page = this.code.driver.currentPage;
		await page.waitForFunction(selector => {
			const editor = document.querySelector(selector);
			return editor && !editor.closest('[inert]') && !editor.classList.contains('readonly');
		}, ACTIVE_SESSION_INPUT_EDITOR);
		await page.locator(`${ACTIVE_SESSION} .chat-input-toolbar:not([inert])`).waitFor({ state: 'visible' });
		await this.code.waitAndClick(ACTIVE_SESSION_INPUT_EDITOR);
		await this.code.waitForTypeInEditor(this.activeSessionInputSelector, 'Follow-up after preparation');
		await page.keyboard.press(process.platform === 'darwin' ? 'Meta+a' : 'Control+a');
		await page.keyboard.press('Backspace');
		await this.code.waitForTextContent(`${ACTIVE_SESSION_INPUT_EDITOR} .view-lines`, '', text => text.trim() === '');
	}

	async cancelSessionPreparation(originalPrompt: string): Promise<void> {
		await this.code.waitAndClick(ACTIVE_SESSION_STOP_BUTTON_ENABLED);
		await this.waitForNewSessionView();
		await this.code.waitForTextContent(`${NEW_CHAT_EDITOR} .view-lines`, undefined, text => text.replace(/\u00a0/g, ' ') === originalPrompt);
	}

	async retrySessionPreparation(): Promise<void> {
		await this.code.driver.currentPage.locator(SEND_BUTTON_ENABLED).click();
		await this.code.driver.currentPage.locator(NEW_SESSION_VIEW).waitFor({ state: 'hidden' });
	}

	async connectSSHHost(options: { name: string; host: string; port: number; username: string; password: string; fingerprint: string }, workspacePath: string): Promise<void> {
		const page = this.code.driver.currentPage;
		await this.fillQuickInputAfterCommand('workbench.action.sessions.connectViaSSH', 'Connect via SSH', `${options.username}@${options.host}:${options.port}`, 120_000);
		const authPicker = page.locator('.quick-input-widget:visible').filter({
			has: page.locator('.quick-input-title', { hasText: 'Authentication Method' }),
		});
		await authPicker.getByText('Password', { exact: true }).waitFor();
		// Draft initialization can move focus back to the composer while authentication is open.
		await page.locator(NEW_CHAT_EDITOR).click();
		await authPicker.getByText('Password', { exact: true }).click();
		await this.fillQuickInput('SSH Password', options.password);
		await this.fillQuickInput('Name Remote', options.name);
		const trustDialog = page.locator('.monaco-dialog-box').filter({ hasText: 'The authenticity of host' });
		await trustDialog.getByText(options.fingerprint, { exact: false }).waitFor({ timeout: 30_000 });
		await trustDialog.getByRole('button', { name: 'Connect', exact: true }).click();
		await this.selectRemoteFolder(options.name, workspacePath);
	}

	async connectTunnelHost(name: string, workspacePath: string): Promise<void> {
		const page = this.code.driver.currentPage;
		await this.quickaccess.runCommand('workbench.action.sessions.connectViaTunnel', { keepOpen: true });
		await page.locator('.quick-input-widget:visible .quick-input-list .monaco-list-row').filter({
			has: page.getByText(name, { exact: true }),
		}).click({ timeout: 120_000 });
		await this.selectRemoteFolder(name, workspacePath);
	}

	/**
	 * @param expectedFolderEntry an entry of `workspacePath` whose listing shows that the folder picker has loaded it.
	 */
	async connectWSLHost(distro: string, workspacePath: string, expectedFolderEntry = '.devcontainer'): Promise<void> {
		const page = this.code.driver.currentPage;
		this.code.logger.log(`[agentsWindow] WSL connection: executing Connect via WSL for ${distro}`);
		const distroPicker = page.locator('.quick-input-widget:visible').filter({ has: page.locator('.quick-input-title', { hasText: 'Connect via WSL' }) });
		const folderPicker = page.locator('.quick-input-widget:visible').filter({ has: page.locator('.quick-input-title', { hasText: `Select Folder on ${distro}` }) });
		await this.waitForQuickInputAfterCommand('workbench.action.sessions.connectViaWSL', () => distroPicker.or(folderPicker).first(), 120_000);
		this.code.logger.log('[agentsWindow] WSL connection: command selected; distribution or folder picker opened');
		if (await distroPicker.isVisible()) {
			this.code.logger.log(`[agentsWindow] WSL connection: selecting distribution ${distro}`);
			await distroPicker.locator('.quick-input-list .monaco-list-row').filter({
				has: page.getByText(distro, { exact: true }),
			}).click({ timeout: 30_000 });
		}
		this.code.logger.log(`[agentsWindow] WSL connection: selecting folder on ${distro}`);
		await this.selectRemoteFolder(distro, workspacePath, expectedFolderEntry);
		this.code.logger.log('[agentsWindow] WSL connection: folder selected');
	}

	/**
	 * Opens Remote Environments, connects the remote named `name` unless it is connected, and waits until the More Actions
	 * menu of its row offers the enabled action labeled `actionLabel`. A narrow table hides the Connect and Disconnect
	 * buttons of its rows, so that menu connects the remote then.
	 */
	async waitForRemoteAction(name: string, actionLabel: string, timeoutMs: number = 60_000): Promise<void> {
		await this.quickaccess.runCommand('sessions.openRemotes');
		const widget = this.code.driver.currentPage.locator(REMOTES_WIDGET);
		const connect = widget.getByLabel(`Connect to ${name}`, { exact: true });
		// A hidden button keeps its label, so it still identifies the row and whether the remote is connected. `has`
		// locators match within the row, so they must not repeat the widget scope.
		const page = this.code.driver.currentPage;
		// While it connects, the button's label is its progress, such as `Connecting: name`.
		const rowButton = page.getByLabel(`Connect to ${name}`, { exact: true }).or(page.getByLabel(`Disconnect ${name}`, { exact: true }))
			.or(page.locator(`.remotes-connect-action[aria-label$=${JSON.stringify(`: ${name}`)}]`));
		const row = widget.locator('.monaco-list-row').filter({ has: rowButton }).first();
		await row.waitFor({ timeout: 30_000 });
		if (await connect.count()) {
			this.code.logger.log(`[agentsWindow] Remote Environments: connecting ${name}`);
			if (await connect.isVisible()) {
				await connect.click();
			} else {
				await this.openRemoteRowMenu(row);
				await this.remoteRowMenuItem('Connect', true).click({ timeout: 30_000 });
			}
		}
		// The menu keeps the items it opened with, so it is opened again until the action is enabled.
		const deadline = Date.now() + timeoutMs;
		while (!await this.isRemoteRowMenuActionEnabled(row, actionLabel)) {
			if (Date.now() > deadline) {
				throw new Error(`The More Actions menu of ${name} did not offer an enabled '${actionLabel}' within ${timeoutMs} ms`);
			}
			await new Promise(resolve => setTimeout(resolve, 1000));
		}
	}

	private remoteRowMenuItem(label: string, enabledOnly: boolean) {
		const page = this.code.driver.currentPage;
		return page.locator(`${OPEN_MENU} .action-menu-item${enabledOnly ? ':not(.disabled)' : ''}`).filter({ has: page.getByLabel(label, { exact: true }) }).first();
	}

	private async openRemoteRowMenu(row: playwright.Locator): Promise<void> {
		// The actions of a row show while it is hovered or focused.
		await row.hover();
		await row.locator('.monaco-toolbar .codicon-toolbar-more').click();
		await this.code.driver.currentPage.locator(OPEN_MENU).first().waitFor({ timeout: 10_000 });
	}

	private async isRemoteRowMenuActionEnabled(row: playwright.Locator, label: string): Promise<boolean> {
		await this.openRemoteRowMenu(row);
		const enabled = await this.remoteRowMenuItem(label, true).isVisible();
		await this.code.driver.currentPage.keyboard.press('Escape');
		await this.code.driver.currentPage.locator(OPEN_MENU).first().waitFor({ state: 'detached', timeout: 10_000 });
		return enabled;
	}

	async getRemoteConnectionDiagnostics(): Promise<string> {
		return JSON.stringify(await this.code.driver.currentPage.evaluate(() => {
			const activeElement = document.activeElement;
			return {
				windowFocused: document.hasFocus(),
				activeElement: activeElement ? { tag: activeElement.tagName, id: activeElement.id, className: activeElement.getAttribute('class')?.slice(0, 500) } : undefined,
				quickInputs: Array.from(document.querySelectorAll('.quick-input-widget')).filter(element => element.checkVisibility()).slice(0, 5).map(element => ({
					title: element.querySelector('.quick-input-title')?.textContent?.slice(0, 500),
					value: element.querySelector('input')?.value.slice(0, 500),
					focusedRow: element.querySelector('.monaco-list-row.focused')?.textContent?.slice(0, 500),
					rows: Array.from(element.querySelectorAll('.monaco-list-row')).slice(0, 10).map(row => row.textContent?.slice(0, 500)),
				})),
				notifications: Array.from(document.querySelectorAll('.notification-list-item')).slice(-10).map(element => ({
					message: element.querySelector('.notification-list-item-message')?.textContent?.slice(0, 2000),
					source: element.querySelector('.notification-list-item-source')?.textContent?.slice(0, 500),
				})),
				dialogs: Array.from(document.querySelectorAll('.monaco-dialog-box')).filter(element => element.checkVisibility()).slice(0, 5).map(element => element.textContent?.slice(0, 2000)),
			};
		}));
	}

	/**
	 * Logs in with `username` and `password` to every proxy login dialog until stopped, in any window, as the main
	 * process shows it in the focused or last active one, leaving "Remember my credentials" unchanged. `whenIdle`
	 * resolves once a later check of all windows finds no proxy login dialog, so keyboard input that follows cannot
	 * reach one already shown. `stop` returns the details of the dialogs filled, which name the proxy.
	 */
	fillProxyAuthenticationDialogs(username: string, password: string): { whenIdle(): Promise<void>; stop(): Promise<string[]> } {
		const details: string[] = [];
		let stopped = false;
		let passesStarted = 0;
		const idleWaiters: { readonly minPass: number; readonly resolve: () => void }[] = [];
		const resolveIdleWaiters = (pass: number) => {
			for (let i = idleWaiters.length - 1; i >= 0; i--) {
				if (pass >= idleWaiters[i].minPass) {
					idleWaiters.splice(i, 1)[0].resolve();
				}
			}
		};
		const loop = (async () => {
			while (!stopped) {
				const pass = passesStarted++;
				let detail: string | undefined;
				let failed = false;
				try {
					detail = await this.tryFillProxyAuthenticationDialog(username, password);
				} catch (error) {
					failed = true;
					this.code.logger.log(`[agentsWindow] Failed to log in to a proxy login dialog: ${error}`);
				}
				if (detail !== undefined) {
					details.push(detail);
				} else {
					if (!failed) {
						resolveIdleWaiters(pass);
					}
					await new Promise(resolve => setTimeout(resolve, 250));
				}
			}
			resolveIdleWaiters(Number.MAX_SAFE_INTEGER);
		})();
		return {
			whenIdle: () => stopped ? Promise.resolve() : new Promise<void>(resolve => idleWaiters.push({ minPass: passesStarted, resolve })),
			stop: async () => {
				stopped = true;
				await loop;
				return details;
			}
		};
	}

	/**
	 * Logs in to a visible proxy login dialog of any window, returning its detail, or `undefined` if no window shows one.
	 */
	private async tryFillProxyAuthenticationDialog(username: string, password: string): Promise<string | undefined> {
		for (const page of this.code.driver.getAllWindows()) {
			if (page.isClosed()) {
				continue;
			}
			const dialog = page.locator('.monaco-dialog-box').filter({ hasText: 'Proxy Authentication Required' });
			if (!await dialog.isVisible().catch(() => false)) {
				continue;
			}
			const detail = (await dialog.locator('.dialog-message-detail').textContent()) ?? '';
			this.code.logger.log(`[agentsWindow] Proxy login dialog in ${page.url()}: ${detail}`);
			await dialog.getByPlaceholder('Username', { exact: true }).fill(username);
			await dialog.getByPlaceholder('Password', { exact: true }).fill(password);
			await dialog.getByRole('button', { name: 'Log In', exact: true }).click();
			await dialog.waitFor({ state: 'hidden', timeout: 30_000 });
			return detail;
		}
		return undefined;
	}

	private async fillQuickInput(title: string, value: string): Promise<void> {
		const page = this.code.driver.currentPage;
		const widget = page.locator('.quick-input-widget:visible').filter({ has: page.locator('.quick-input-title', { hasText: title }) });
		const input = widget.locator('.quick-input-box input');
		await input.fill(value, { timeout: 30_000 });
		await input.press('Enter');
	}

	private async fillQuickInputAfterCommand(commandId: string, title: string, value: string, timeoutMs: number): Promise<void> {
		let lastError: unknown;
		for (let attempt = 0; attempt < 2; attempt++) {
			await this.quickaccess.runCommand(commandId, { keepOpen: true });
			const page = this.code.driver.currentPage;
			const widget = page.locator('.quick-input-widget:visible').filter({ has: page.locator('.quick-input-title', { hasText: title }) });
			try {
				await widget.waitFor({ timeout: timeoutMs });
				const input = widget.locator('.quick-input-box input');
				await input.fill(value, { timeout: timeoutMs });
				await input.press('Enter');
				return;
			} catch (error) {
				lastError = error;
			}
		}
		throw lastError instanceof Error ? lastError : new Error(`Timed out waiting for quick input "${title}" after running ${commandId}`);
	}

	private async waitForQuickInputAfterCommand(commandId: string, getWidget: () => { waitFor: (options: { timeout: number }) => Promise<unknown> }, timeoutMs: number): Promise<void> {
		let lastError: unknown;
		for (let attempt = 0; attempt < 2; attempt++) {
			await this.quickaccess.runCommand(commandId, { keepOpen: true });
			const widget = getWidget();
			try {
				await widget.waitFor({ timeout: timeoutMs });
				return;
			} catch (error) {
				lastError = error;
			}
		}
		throw lastError instanceof Error ? lastError : new Error(`Timed out waiting for quick input after running ${commandId}`);
	}

	private async selectRemoteFolder(hostName: string, workspacePath: string, expectedFolderEntry = '.devcontainer'): Promise<void> {
		const page = this.code.driver.currentPage;
		const widget = page.locator('.quick-input-widget:visible').filter({
			has: page.locator('.quick-input-title', { hasText: `Select Folder on ${hostName}` }),
		});
		const input = widget.locator('.quick-input-box input');
		await widget.locator('.quick-input-list .monaco-list-row').first().waitFor({ timeout: 30_000 });
		await input.fill(workspacePath.replace(/\\/g, '/') + '/', { timeout: 120_000 });
		await widget.getByText(expectedFolderEntry, { exact: true }).waitFor({ timeout: 30_000 });
		await widget.locator('.quick-input-progress[aria-hidden="true"]').waitFor({ state: 'attached', timeout: 30_000 });
		await input.press('Enter');
		await widget.waitFor({ state: 'hidden', timeout: 30_000 });
		const environmentPicker = page.locator(ENVIRONMENT_PICKER);
		const picker = await environmentPicker.isVisible() ? environmentPicker : page.locator(WORKSPACE_PICKER);
		await picker.filter({ hasText: hostName }).waitFor({ timeout: 30_000 });
	}

	async selectDevContainer(workspaceLabel?: string): Promise<void> {
		const page = this.code.driver.currentPage;
		const environmentPicker = page.locator(ENVIRONMENT_PICKER);
		const usesEnvironmentPicker = await environmentPicker.isVisible();
		const picker = usesEnvironmentPicker ? environmentPicker : page.locator(WORKSPACE_PICKER).first();
		const devContainerRow = page.locator(WORKSPACE_PICKER_SUBMENU_ROW, { hasText: 'Use Dev Container' }).first();
		const recentDevContainerRow = page.locator(WORKSPACE_PICKER_ROW).filter({
			has: page.locator('.title', { hasText: / Dev Container$/ }),
		}).first();
		const deadline = Date.now() + 120_000;
		let lastError: unknown;

		while (Date.now() < deadline) {
			if (await picker.getAttribute('aria-expanded') === 'true') {
				await page.keyboard.press('Escape');
			}
			try {
				await picker.click();
				if (usesEnvironmentPicker) {
					const container = page.locator(WORKSPACE_PICKER_ROW).filter({ has: page.getByText('Dev Container for Folder', { exact: true }) });
					await container.waitFor({ state: 'visible', timeout: 5_000 });
					await container.click();
				} else {
					if (workspaceLabel) {
						const remoteRow = page.locator('.action-widget .sessions-new-chat-picker-list .monaco-list-row.action[aria-label="Remote"]');
						if (await remoteRow.isVisible()) {
							await remoteRow.locator('.action-list-submenu-indicator.has-submenu').click();
						}
					}
					const workspaceRow = workspaceLabel
						? page.locator('.action-widget .monaco-list-row.action, .action-list-submenu-panel .monaco-list-row.action').filter({ has: page.getByText(workspaceLabel, { exact: true }) }).first()
						: page.locator(WORKSPACE_PICKER_DEV_CONTAINER_ROW).first();
					try {
						await workspaceRow.waitFor({ state: 'visible', timeout: 5_000 });
						await workspaceRow.locator('.action-list-submenu-indicator.has-submenu').click();
						await devContainerRow.waitFor({ state: 'visible', timeout: 5_000 });
						await devContainerRow.click();
					} catch (error) {
						if (workspaceLabel || !await recentDevContainerRow.isVisible()) {
							throw error;
						}
						await recentDevContainerRow.click();
					}
				}
				await page.waitForFunction(
					selector => document.querySelector(selector)?.textContent?.includes('Dev Container') === true,
					usesEnvironmentPicker ? ENVIRONMENT_PICKER : WORKSPACE_PICKER,
					{ timeout: 15_000 },
				);
				return;
			} catch (error) {
				lastError = error;
				if (await picker.getAttribute('aria-expanded') === 'true') {
					await page.keyboard.press('Escape');
				}
				await new Promise(resolve => setTimeout(resolve, 500));
			}
		}
		throw new Error(`Timed out selecting Dev Container. Last error: ${lastError instanceof Error ? lastError.message : String(lastError)}`);
	}

	/**
	 * Switches the new-session environment from Cloud to This Computer.
	 *
	 * The workspace handoff of a window opened with a folder can switch the
	 * environment to This Computer on its own after startup. That re-renders the
	 * composer and closes an open Environment picker, so each attempt is bounded
	 * and the loop ends as soon as the picker no longer shows Cloud.
	 */
	private async selectLocalEnvironment(): Promise<void> {
		const page = this.code.driver.currentPage;
		const environmentPicker = page.locator(ENVIRONMENT_PICKER);
		const cloudEnvironment = environmentPicker.filter({ hasText: /^Cloud$/ });
		const localEnvironment = page.locator(WORKSPACE_PICKER_ROW).filter({ has: page.getByText('This Computer', { exact: true }) });
		const deadline = Date.now() + 60_000;
		let lastError: unknown;
		while (await cloudEnvironment.isVisible()) {
			if (Date.now() >= deadline) {
				throw new Error(`Timed out selecting This Computer in the Environment picker. Last error: ${lastError instanceof Error ? lastError.message : String(lastError)}`);
			}
			try {
				await cloudEnvironment.click({ timeout: 5_000 });
				if (await localEnvironment.isVisible()) {
					await localEnvironment.click({ timeout: 5_000 });
					await environmentPicker.filter({ hasText: 'This Computer' }).waitFor({ timeout: 15_000 });
					return;
				}
				lastError = new Error('This Computer is not listed in the Environment picker');
			} catch (error) {
				lastError = error;
			}
			if (await environmentPicker.getAttribute('aria-expanded', { timeout: 5_000 }).catch(() => undefined) === 'true') {
				await page.keyboard.press('Escape');
			}
			await new Promise(resolve => setTimeout(resolve, 500));
		}
	}

	private async isSessionTypeSelected(label: string): Promise<boolean> {
		const picker = this.code.driver.currentPage.locator(SESSION_TYPE_PICKER_VISIBLE).first();
		return ((await picker.textContent()) ?? '').trim().toLowerCase() === label.trim().toLowerCase();
	}

	private async isSessionTypePickerDisabled(): Promise<boolean> {
		const picker = this.code.driver.currentPage.locator(SESSION_TYPE_PICKER_VISIBLE).first();
		return await picker.getAttribute('aria-disabled') === 'true';
	}

	/**
	 * Returns whether the given session type appears in the new-session picker.
	 *
	 * The picker dropdown is a one-shot snapshot rendered when it opens and is
	 * populated from the (async) registered session providers — so a provider
	 * that registers a few seconds after the page loads (e.g. the agent-host
	 * Codex provider, which spawns a native app-server first) may not be present
	 * the first time the dropdown opens. We therefore **re-open** the dropdown on
	 * each attempt (a stale open dropdown never gains new rows) and poll until the
	 * label appears or `timeoutMs` elapses, dismissing with Escape between tries.
	 *
	 * Use this to gate tests on optionally-registered providers (skip when
	 * absent) instead of relying on {@link selectSessionType} throwing.
	 */
	async isSessionTypeAvailable(label: string, timeoutMs: number = 30_000): Promise<boolean> {
		await this.selectLocalEnvironment();
		await this.code.waitForElement(SESSION_TYPE_PICKER_VISIBLE);

		if (await this.isSessionTypeSelected(label)) {
			return true;
		}

		const itemSel = `.action-widget .monaco-list-row`;
		const needle = label.toLowerCase();
		const isEnabledAction = (el: { className: string }) => el.className.includes('action') && !el.className.includes('option-disabled');
		const actionLabelMatches = (el: { textContent: string; attributes: Record<string, string> }) => {
			const ariaLabel = (el.attributes['aria-label'] ?? '').trim().toLowerCase();
			return ariaLabel === needle || ariaLabel.startsWith(`${needle}, `) || (!ariaLabel && (el.textContent ?? '').trim().toLowerCase() === needle);
		};
		const deadline = Date.now() + timeoutMs;

		while (Date.now() < deadline) {
			if (await this.isSessionTypeSelected(label)) {
				return true;
			}

			// (Re-)open the dropdown so its rows reflect the current provider set.
			await this.code.waitAndClick(SESSION_TYPE_PICKER_VISIBLE);

			let found = false;
			const openDeadline = Math.min(deadline, Date.now() + 2_000);
			while (Date.now() < openDeadline) {
				const items = await this.code.getElements(itemSel, /* recursive */ true);
				if ((items ?? []).some(item => isEnabledAction(item) && actionLabelMatches(item))) {
					found = true;
					break;
				}
				await new Promise(r => setTimeout(r, 200));
			}

			// Dismiss the dropdown so it does not intercept later clicks. Best-effort:
			// a dismiss hiccup must never turn an availability check (and the
			// graceful skip that may follow) into a test failure.
			try {
				await this.code.dispatchKeybinding('escape', async () => { await this.code.waitForElement(itemSel, el => !el, 20); });
			} catch { /* dropdown already gone or slow to close — ignore */ }

			if (found) {
				return true;
			}
			await new Promise(r => setTimeout(r, 500));
		}
		return false;
	}

	/**
	 * Select the given session type from the new-session picker.
	 *
	 * The picker trigger is the `.action-label` inside
	 * `.sessions-chat-session-type-picker`. Clicking it opens the action
	 * widget popup; we then locate the matching `.monaco-list-row` by its
	 * text content and click it. When `options.providerLabel` is provided,
	 * rows are scoped to that provider header when headers are present so
	 * duplicate labels (for example two "Copilot" rows) pick the intended
	 * provider. The dropdown is async-populated, so we wait for at least
	 * the requested label to appear before committing.
	 */
	async selectSessionType(label: string, options?: { providerLabel?: string }): Promise<void> {
		if (!options?.providerLabel) {
			await this.selectLocalEnvironment();
		}
		await this.code.waitForElement(SESSION_TYPE_PICKER_VISIBLE);

		if (await this.isSessionTypeSelected(label) && (!options?.providerLabel || await this.isSessionTypePickerDisabled())) {
			return;
		}

		const itemSel = `.action-widget .monaco-list-row`;
		const maxAttempts = 3;
		const needle = label.toLowerCase();
		const providerNeedle = options?.providerLabel?.trim().toLowerCase();
		const isActionRow = (el: { className: string }) => el.className.includes('action');
		const isEnabledActionRow = (el: { className: string }) => isActionRow(el) && !el.className.includes('option-disabled');
		const rowText = (el: { textContent: string }) => (el.textContent ?? '').trim().toLowerCase();
		const actionLabelMatches = (el: { textContent: string; attributes: Record<string, string> }) => {
			const ariaLabel = (el.attributes['aria-label'] ?? '').trim().toLowerCase();
			return ariaLabel === needle || ariaLabel.startsWith(`${needle}, `) || (!ariaLabel && rowText(el) === needle);
		};
		type IPickerRow = { className: string; textContent: string; attributes: Record<string, string> };
		const findMatchingActionIndex = (items: readonly IPickerRow[]): number => {
			if (!providerNeedle) {
				return items.findIndex(el => isEnabledActionRow(el) && actionLabelMatches(el));
			}

			const hasAnyProviderHeaders = items.some(el => !isActionRow(el) && rowText(el).length > 0);
			const providerHeaderIndex = items.findIndex(el => !isActionRow(el) && rowText(el) === providerNeedle);
			if (providerHeaderIndex >= 0) {
				for (let i = providerHeaderIndex + 1; i < items.length; i++) {
					const row = items[i];
					if (!isActionRow(row)) {
						if (rowText(row).length > 0) {
							break;
						}
						continue;
					}
					if (isEnabledActionRow(row) && actionLabelMatches(row)) {
						return i;
					}
				}
				return -1;
			}

			return hasAnyProviderHeaders ? -1 : items.findIndex(el => isEnabledActionRow(el) && actionLabelMatches(el));
		};

		// The picker click can silently do nothing if the active session
		// isn't fully initialized yet, and the dropdown is async-populated:
		// providers (e.g. the AgentHost-backed Copilot CLI variant) can
		// register a few seconds after the dropdown first renders. Retry
		// opening the dropdown and poll its rows until the requested label
		// appears, instead of just waiting for "any item".
		let lastSeen: string[] = [];
		outer: for (let attempt = 1; attempt <= maxAttempts; attempt++) {
			if (await this.isSessionTypeSelected(label) && (!providerNeedle || await this.isSessionTypePickerDisabled())) {
				return;
			}

			await this.code.waitAndClick(SESSION_TYPE_PICKER_VISIBLE);
			const deadline = Date.now() + 10_000;
			while (Date.now() < deadline) {
				const items = await this.code.getElements(itemSel, /* recursive */ true);
				lastSeen = (items ?? []).map(i => (i.textContent ?? '').trim());
				if (findMatchingActionIndex(items ?? []) >= 0 || (!providerNeedle && (items ?? []).some(item => !isActionRow(item) && rowText(item) === needle))) {
					break outer;
				}
				await new Promise(r => setTimeout(r, 250));
			}
			if (attempt === maxAttempts) {
				throw new Error(`Session type "${label}" not found in picker. Available: ${lastSeen.join(', ')}`);
			}
			await new Promise(r => setTimeout(r, 2000));
		}

		const items = await this.code.waitForElements(itemSel, /* recursive */ true);

		// Prefer an enabled actionable row whose label matches exactly (e.g. a
		// session type label like "Claude" or "Copilot CLI").
		let matchIndex = findMatchingActionIndex(items);
		// Otherwise treat the label as a provider section header (e.g. "Local
		// Agent Host"): headers are non-clickable rows rendered above their
		// session types, so select the first actionable row beneath the header.
		if (matchIndex < 0 && !providerNeedle) {
			const headerIndex = items.findIndex(el => !isActionRow(el) && rowText(el) === needle);
			if (headerIndex >= 0) {
				matchIndex = items.findIndex((el, index) => index > headerIndex && isEnabledActionRow(el));
			}
		}
		if (matchIndex < 0) {
			throw new Error(`Session type "${label}" not found in picker. Available: ${items.map(i => (i.textContent ?? '').trim()).join(', ')}`);
		}
		const dataIndex = items[matchIndex].attributes['data-index'] ?? String(matchIndex);
		await this.code.waitAndClick(`.action-widget .monaco-list-row[data-index="${dataIndex}"]`);
	}

	/**
	 * Submit a prompt from the new-session homepage. Waits for the send
	 * button to be enabled (indicates the session provider/extension host
	 * is ready) before clicking it.
	 *
	 * After clicking, verifies the new-session homepage disappears to
	 * confirm the send took effect. Retries the click if the view is
	 * still visible (the first click can silently fail if the button
	 * moved or an overlay intercepted the event).
	 */
	async submitNewSessionPrompt(prompt: string, sendButtonRetryCount: number = 600): Promise<void> {
		await this.code.waitForElement(NEW_CHAT_EDITOR);
		await this.code.waitAndClick(NEW_CHAT_EDITOR);
		await this.code.waitForTypeInEditor(this.newChatEditorInputSelector, prompt);
		await this.code.waitForElement(SEND_BUTTON_ENABLED, undefined, sendButtonRetryCount);

		const maxClickAttempts = 3;
		for (let attempt = 1; attempt <= maxClickAttempts; attempt++) {
			await this.code.waitAndClick(SEND_BUTTON_ENABLED);
			// Verify the new-session view disappeared (confirms send took effect).
			// Use a generous budget here because on slow dev machines / busy CI the
			// transition can take well over 3 seconds and we don't want to fall
			// through to a retry that then waits 20s for a send button that has
			// since been torn down by the (actually successful) first click.
			try {
				await this.code.waitForElement(NEW_SESSION_VIEW, result => !result, 150 /* ~15 seconds */);
				return; // View gone — send succeeded
			} catch {
				// View still present — click may not have fired. Only retry if the
				// send button is still around; if it's gone, the click did take
				// effect and the view transition is merely lagging behind.
				const sendButtonGone = await this.code
					.waitForElement(SEND_BUTTON_ENABLED, result => !result, 1)
					.then(() => true, () => false);
				if (sendButtonGone) {
					return;
				}
				if (attempt < maxClickAttempts) {
					await new Promise(r => setTimeout(r, 1000));
				}
			}
		}
		// Proceed even if the view didn't disappear — the send may have
		// worked but the view transition is slow.
	}

	/**
	 * Send a follow-up prompt to the currently active session (after the
	 * new-session view has been dismissed by {@link submitNewSessionPrompt}).
	 * Waits for the send button to be enabled before clicking it.
	 *
	 * Pass `expectedActiveLabel` (typically the first response text of the
	 * session you just activated via {@link activateSessionByLabel}) to also
	 * re-verify, immediately before clicking send, that the active session
	 * view still contains a response bubble matching that label. The Agents
	 * Window can auto-swap the active slot to a fresh untitled session
	 * after `activateSessionByLabel` returns; without re-checking, the send
	 * would land in the untitled session and the follow-up never reaches
	 * the intended conversation. When the check fails the active session is
	 * re-activated and the prompt is re-typed before sending.
	 *
	 * `activeRowMatch` (defaulting to `expectedActiveLabel`) is forwarded to
	 * {@link activateSessionByLabel} to locate the row on re-activation; pass
	 * both the first prompt and the response so row matching is robust against
	 * the asynchronously generated session title (see that method's docs).
	 */
	async sendFollowUpMessage(prompt: string, sendButtonRetryCount: number = 600, expectedActiveLabel?: string, activeRowMatch?: string | string[]): Promise<void> {
		const typeAndSend = async () => {
			await this.code.waitForElement(ACTIVE_SESSION_INPUT_EDITOR);
			await this.code.waitAndClick(ACTIVE_SESSION_INPUT_EDITOR);
			await this.code.waitForTypeInEditor(this.activeSessionInputSelector, prompt);
			await this.code.waitForElement(ACTIVE_SESSION_SEND_BUTTON_ENABLED, undefined, sendButtonRetryCount);
		};

		await typeAndSend();

		if (expectedActiveLabel) {
			const stillActive = await this._activeSessionContainsResponse(expectedActiveLabel);
			if (!stillActive) {
				// The active slot swapped between activation and send. Re-bind
				// and re-type the prompt before sending.
				await this.activateSessionByLabel(activeRowMatch ?? expectedActiveLabel, expectedActiveLabel);
				await typeAndSend();
			}
		}

		await this.clickActiveSessionSendButton();
	}

	/**
	 * Clicks the enabled send button of the active session. A modal dialog, such as a proxy login dialog opened by a
	 * concurrent request, swallows the click, so this waits for it to close first, and clicks again if one opened in the
	 * meantime and the prompt was not sent, which disables the send button or replaces it with the stop button.
	 */
	private async clickActiveSessionSendButton(): Promise<void> {
		const page = this.code.driver.currentPage;
		const modalDialog = page.locator('.monaco-dialog-modal-block').first();
		const sendButton = page.locator(ACTIVE_SESSION_SEND_BUTTON_ENABLED).first();
		for (let attempt = 1; ; attempt++) {
			await modalDialog.waitFor({ state: 'hidden', timeout: 2 * 60_000 });
			await this.code.waitAndClick(ACTIVE_SESSION_SEND_BUTTON_ENABLED);
			if (attempt === 3 || !await modalDialog.isVisible().catch(() => false)) {
				return;
			}
			await modalDialog.waitFor({ state: 'hidden', timeout: 2 * 60_000 });
			if (await sendButton.waitFor({ state: 'detached', timeout: 5_000 }).then(() => true, () => false)) {
				return;
			}
			this.code.logger.log('[agentsWindow] A modal dialog swallowed the click on the send button, clicking it again');
		}
	}

	private async _activeSessionContainsResponse(label: string): Promise<boolean> {
		const activeResponseSelector = `${ACTIVE_SESSION} .interactive-item-container.interactive-response .rendered-markdown`;
		const responses = await this.code.getElements(activeResponseSelector, /* recursive */ true);
		const needle = label.toLowerCase();
		return (responses ?? []).some(r => (r.textContent ?? '').toLowerCase().includes(needle));
	}

	/**
	 * Click the session in the sidebar whose item text contains `label` to
	 * make it the active session view. This is needed for session types
	 * (notably Copilot CLI) where the workbench auto-creates a fresh untitled
	 * session after a request completes; without re-selecting the
	 * just-completed session, a follow-up prompt would land in the new
	 * untitled session and spawn a brand new agent session instead of
	 * continuing the existing conversation.
	 *
	 * `rowMatch` is one (or several) substrings used to locate the row; a row
	 * matches when its text contains ANY of them. We can't simply click the
	 * topmost row because the sessions list contains workspace folder group
	 * headers and historical sessions from prior runs.
	 *
	 * Pass BOTH the user's first prompt and the expected response here. The
	 * row's text is the session title, which is auto-generated asynchronously
	 * by a utility model after the first turn: until that lands the title is
	 * the synchronous fallback (the user's prompt), and once it lands the
	 * title becomes the generated value (which, in the smoke mock, echoes the
	 * scenario reply because the title prompt embeds the tagged user message).
	 * Matching on the prompt alone is racy because the generated title can
	 * replace it; matching on the response alone is racy because the generated
	 * title may not have landed yet. Accepting either makes activation
	 * deterministic regardless of when the title generation completes.
	 *
	 * `responseLabel` (defaulting to the first `rowMatch` entry) is the text
	 * the just-completed conversation's response bubble must contain; it is
	 * verified in the active session view after the row is clicked.
	 *
	 * Returns once the active session has loaded and is ready for input.
	 *
	 * We also wait for the row to drop the `Working...` status indicator
	 * before clicking. While the session is still `SessionStatus.InProgress`
	 * (i.e. the workbench-side commit/swap of the untitled session into its
	 * real SDK-backed session is still in flight) the chat widget remains
	 * bound to the untitled URI. Sending a follow-up prompt during that
	 * window routes the request through the still-in-flight `_sendFirstChat`
	 * path again, and the response stream ends up attached to the untitled
	 * chat model that is then disposed when the swap finally lands. The
	 * caller never sees msg2's response in the active session view.
	 *
	 * After clicking the row we additionally wait until the
	 * `.session-view.is-active` element contains a response bubble whose
	 * rendered markdown matches `label`. The workbench auto-creates a fresh
	 * untitled session as soon as one commits, and that fresh session becomes
	 * the active view. If the row click and the auto-create race, the active
	 * view ends up bound to the new untitled session and shows the empty
	 * homepage, not the just-completed conversation. The post-click wait
	 * guarantees the chat widget has actually re-bound to the session we
	 * intended to activate before the caller types a follow-up.
	 */
	async activateSessionByLabel(rowMatch: string | string[], responseLabel?: string, timeoutMs: number = 30_000): Promise<void> {
		const retryCount = Math.ceil(timeoutMs / 100);
		await this.code.waitForElement(SESSION_LIST_ROW, undefined, retryCount);
		const workingStatus = 'Working...';
		const deadline = Date.now() + timeoutMs;
		const rowMatches = Array.isArray(rowMatch) ? rowMatch : [rowMatch];
		const rowNeedles = rowMatches.map(s => s.toLowerCase());
		const responseNeedle = (responseLabel ?? rowMatches[0]).toLowerCase();
		const activeResponseSelector = `${ACTIVE_SESSION} .interactive-item-container.interactive-response .rendered-markdown`;
		let lastTexts: string[] = [];
		let lastActiveTexts: string[] = [];
		while (Date.now() < deadline) {
			const rows = await this.code.getElements(SESSION_LIST_ROW, /* recursive */ true);
			const renderedRows = rows ?? [];
			lastTexts = renderedRows.map(r => (r.textContent ?? '').trim());
			const renderedIndex = lastTexts.findIndex(t => !t.includes(workingStatus) && rowNeedles.some(n => t.toLowerCase().includes(n)));
			if (renderedIndex < 0) {
				await new Promise(r => setTimeout(r, 250));
				continue;
			}

			// The list is virtualized, so a row's position among rendered DOM
			// elements may differ from its absolute tree index.
			const dataIndex = renderedRows[renderedIndex].attributes['data-index'];
			if (dataIndex === undefined) {
				throw new Error(`Matched session list row at rendered index ${renderedIndex} has no data-index attribute.`);
			}
			const summary = lastTexts.map((t, i) => `[${i}] ${JSON.stringify(t.slice(0, 120))}`).join('\n');
			const rowSelector = `${SESSION_LIST_ROW}[data-index="${dataIndex}"]`;
			console.log(`[agentsWindow] activateSessionByLabel(${JSON.stringify(rowMatches)}) clicking data-index ${dataIndex} (rendered index ${renderedIndex}); all rows:\n${summary}`);
			try {
				// data-index is assigned by the virtualized list and can change as
				// sessions are inserted or retitled. Do not poll a stale selector:
				// if the row moves before this short click completes, re-read the
				// list and resolve its current index on the next outer iteration.
				const rowText = await this.code.waitForTextContent(rowSelector, undefined, text => rowNeedles.some(n => text.toLowerCase().includes(n)), 20);
				if (rowText.includes(workingStatus)) {
					continue;
				}
				await this.code.driver.robustClick(`${rowSelector} .session-main`);
				await this.code.waitForElement(ACTIVE_SESSION_INPUT_EDITOR, undefined, 20);
			} catch {
				await new Promise(r => setTimeout(r, 250));
				continue;
			}

			// Wait until the active session view's chat widget actually shows a
			// response matching `responseLabel`. A bare `is-active` check is not
			// enough because the workbench may auto-create a fresh untitled
			// session and route it into the active slot between row-render and click.
			const activationDeadline = Math.min(deadline, Date.now() + 2_000);
			while (Date.now() < activationDeadline) {
				const responses = await this.code.getElements(activeResponseSelector, /* recursive */ true);
				lastActiveTexts = (responses ?? []).map(el => (el.textContent ?? '').trim());
				if (lastActiveTexts.some(t => t.toLowerCase().includes(responseNeedle))) {
					return;
				}
				await new Promise(r => setTimeout(r, 250));
			}
			// The index may have been recycled for another row while the click was
			// dispatched. Re-resolve the desired row instead of failing immediately.
			await new Promise(r => setTimeout(r, 250));
		}
		const summary = lastTexts.map((t, i) => `  [${i}] ${JSON.stringify(t.slice(0, 120))}`).join('\n');
		const activeSummary = lastActiveTexts.length
			? lastActiveTexts.map((t, i) => `  [${i}] ${JSON.stringify(t.slice(0, 120))}`).join('\n')
			: '  (no response bubbles in active session view)';
		throw new Error(`Timed out activating a settled session list row containing any of ${JSON.stringify(rowMatches)} (without "${workingStatus}"). Last-seen rows:\n${summary}\nActive view responses:\n${activeSummary}`);
	}

	/**
	 * Wait until at least one assistant response bubble contains text
	 * matching the predicate. Returns the matched element's full text
	 * content.
	 *
	 * Matches any response bubble (loading or complete). The mock LLM
	 * server returns its full payload in one chunk, so the content is
	 * rendered as soon as the streaming starts — even if the session
	 * provider hasn't yet flipped the bubble out of `chat-response-loading`.
	 * For some providers (e.g. Copilot CLI) the "loading" class can linger
	 * well after the content is on screen, so requiring `:not(.chat-response-loading)`
	 * causes false-negative timeouts.
	 */
	async waitForAssistantText(predicate: RegExp | string, timeoutMs: number = 60_000, options?: { acceptToolConfirmations?: boolean }): Promise<string> {
		const retryCount = Math.ceil(timeoutMs / 100);
		await this.code.waitForElement(RESPONSE, undefined, retryCount);

		const activeResponseSelector = `${ACTIVE_SESSION} .interactive-item-container.interactive-response`;
		const markdownResponseSelector = `${RESPONSE} .rendered-markdown`;
		const deadline = Date.now() + timeoutMs;
		let lastTexts: string[] = [];
		while (Date.now() < deadline) {
			// When requested, accept any pending terminal tool confirmation so
			// the agentic loop can proceed. No-op for sessions that
			// auto-approve their shell commands.
			if (options?.acceptToolConfirmations) {
				await acceptToolConfirmationIfPresent(this.code);
			}
			// Look in BOTH the active session view and the broader workbench
			// scope. The Agents Window can auto-swap the active slot to a
			// fresh untitled session immediately after a follow-up commits,
			// which leaves the just-arrived assistant reply visible only in
			// the previous session's DOM (the rows haven't been recycled yet
			// or the session lives in another non-active slot). Scoping
			// strictly to `.session-view.is-active` would then miss the
			// match even though the response did render. The wider scope
			// also covers the case where the active slot is still bound to
			// the originating session but multiple slots are present.
			const activeResponseElements = await this.code.getElements(activeResponseSelector, /* recursive */ true);
			const activeTexts = (activeResponseElements ?? []).map(el => el.textContent || '');
			const markdownElements = await this.code.getElements(markdownResponseSelector, /* recursive */ true);
			const markdownTexts = (markdownElements ?? []).map(el => el.textContent || '');
			lastTexts = activeTexts.length ? activeTexts : markdownTexts;
			const candidates = [...activeTexts, ...markdownTexts];
			for (const text of candidates) {
				if (typeof predicate === 'string' ? text.includes(predicate) : predicate.test(text)) {
					// Give the chat session a grace period to transition out of the
					// in-progress state before returning. The chat-request lifecycle
					// in extensions (notably Copilot CLI) has post-response async
					// work (usage metrics, metadata persistence, session bookkeeping)
					// that runs after the markdown is rendered. Sending a follow-up
					// message while that work is in flight routes the second request
					// through the steering code path, which does not reliably
					// surface the response in the UI. We wait (with a generous cap)
					// for any response bubble to drop the `chat-response-loading`
					// class. Some providers leave the class set even after content
					// has rendered, so we additionally enforce a small minimum
					// quiet period before returning.
					await this.waitForResponseSettled(15_000, 4_000);
					// Synchronize with the workbench-side untitled → committed
					// URI swap: the {@link ChatView} sets `data-bound-chat-resource`
					// on its root element after binding its inner widget to the
					// loaded chat model, and clears it during rebind. Without this
					// wait, follow-up typing can land in the about-to-be-replaced
					// widget while the rebind is still in flight, losing the typed
					// prompt when the widget swaps to the committed session.
					await this.waitForActiveChatBoundToCommittedResource();
					return text;
				}
			}
			await new Promise(r => setTimeout(r, 500));
		}
		const seen = lastTexts.length
			? lastTexts.map((t, i) => `  [${i}] ${JSON.stringify(t.length > 500 ? t.slice(0, 500) + '…' : t)}`).join('\n')
			: '  (no assistant response elements found)';
		const rowsAtFailure = await this.code.getElements(SESSION_LIST_ROW, /* recursive */ true);
		const rowsSummary = (rowsAtFailure ?? []).map((r, i) => `  [${i}] ${JSON.stringify((r.textContent ?? '').trim().slice(0, 120))}`).join('\n');
		const activeViews = await this.code.getElements(ACTIVE_SESSION, /* recursive */ false);
		const activeSummary = (activeViews ?? []).map((v, i) => `  [${i}] class=${JSON.stringify(v.className)} text=${JSON.stringify((v.textContent ?? '').trim().slice(0, 200))}`).join('\n');
		throw new Error(`Timed out waiting for assistant text matching ${predicate}\nLast-seen response text(s):\n${seen}\nSession list rows at failure:\n${rowsSummary}\nActive session views:\n${activeSummary}`);
	}

	/**
	 * Wait until the active session view's {@link ChatView} root advertises
	 * a non-untitled chat resource via the `data-bound-chat-resource`
	 * attribute. The Agents Window's `ChatView.setChat` sets this attribute
	 * after binding its inner chat widget to the loaded chat model, and
	 * clears it during rebind — so this CSS selector matches precisely
	 * once the untitled → committed URI swap has landed and the widget is
	 * bound to the committed chat.
	 *
	 * Uses Playwright's `page.waitForSelector` (push-based via
	 * `MutationObserver` in the renderer) so we don't add any polling on
	 * the test-driver side. Soft no-op when the selector never matches
	 * within `timeoutMs` (e.g. for sessions that don't use {@link ChatView}
	 * such as the local AgentHost smoke tests).
	 */
	private async waitForActiveChatBoundToCommittedResource(timeoutMs: number = 15_000): Promise<void> {
		const selector = `${ACTIVE_SESSION} .chat-view-chat[data-bound-chat-resource]:not([data-bound-chat-resource*="/untitled-"])`;
		try {
			await this.code.driver.waitForElement(selector, { state: 'attached', timeout: timeoutMs });
		} catch {
			// Soft failure: callers have already verified the response text
			// is on screen, so proceed and let downstream assertions surface
			// any actual problem.
		}
	}

	private async waitForResponseSettled(timeoutMs: number, fallbackQuietMs: number): Promise<void> {
		const settledSelector = `${RESPONSE}:not(.chat-response-loading)`;
		const start = Date.now();
		const deadline = start + timeoutMs;
		while (Date.now() < deadline) {
			const settled = await this.code.getElements(settledSelector, /* recursive */ true);
			if ((settled ?? []).length > 0) {
				return;
			}
			await new Promise(r => setTimeout(r, 200));
		}
		// Loading class never cleared (e.g. Copilot CLI). Wait a bit longer
		// unconditionally so the underlying session has time to finish its
		// post-response bookkeeping before the next request is dispatched.
		const elapsed = Date.now() - start;
		if (elapsed < fallbackQuietMs) {
			await new Promise(r => setTimeout(r, fallbackQuietMs - elapsed));
		}
	}

	/**
	 * Open the model picker in the active session input and select the model
	 * whose displayed name contains `modelName`. Clicks the model-picker name
	 * button to open the popup, types the name to narrow the list (a model may
	 * otherwise be hidden in a collapsed "Other Models" section), clicks the
	 * matching row, then waits for the popup to dismiss.
	 *
	 * The model list is populated asynchronously after the session activates, so
	 * the row can be absent the first time the picker opens. A stale open picker
	 * never gains new rows, so we re-open it on each attempt (dismissing with
	 * Escape in between) and poll until the row appears or `timeoutMs` elapses —
	 * mirroring {@link selectSessionType}.
	 *
	 * Mirrors {@link Chat.selectModel} but scoped to the Agents Window's active
	 * session view rather than the panel chat.
	 */
	async selectModel(modelName: string, timeoutMs: number = 60_000): Promise<void> {
		const page = this.code.driver.currentPage;
		const row = page.locator(ACTION_WIDGET_ROW, { hasText: modelName }).first();
		const deadline = Date.now() + timeoutMs;
		let lastError: unknown;

		while (Date.now() < deadline) {
			try {
				await page.locator(`${ACTIVE_SESSION_MODEL_PICKER_NAME}:visible`).first().click();
				await this.code.waitForElement(ACTION_WIDGET);
				// The picker opens with a focused filter input. Type the model name
				// to narrow the list.
				await page.keyboard.type(modelName);
				await row.waitFor({ state: 'visible', timeout: 5_000 });
				await row.click();
				// Match the accessible name because narrow inputs collapse the picker to an icon-only button.
				await page.locator(`${ACTIVE_SESSION_MODEL_PICKER_NAME}[aria-label*="${modelName}"]:visible`)
					.first()
					.waitFor({ state: 'visible', timeout: 15_000 });
				return;
			} catch (error) {
				lastError = error;
				// Dismiss the (possibly empty) dropdown so the next attempt re-opens a
				// freshly-populated one.
				try {
					await page.keyboard.press('Escape');
				} catch { /* dropdown already gone */ }
				await new Promise(r => setTimeout(r, 500));
			}
		}
		throw new Error(`Timed out selecting model "${modelName}" in the active session model picker. Last error: ${lastError instanceof Error ? lastError.message : String(lastError)}`);
	}

	/**
	 * Open the selected model's details page, which holds its configuration
	 * (Effort Level / Context Size), by clicking the active session model
	 * picker's configuration readout. The readout is only visible when the
	 * selected model advertises configurable options, so this waits for it before
	 * clicking.
	 */
	async openModelConfig(timeoutMs: number = 30_000): Promise<void> {
		const page = this.code.driver.currentPage;

		// A context-usage details hover from a prior `readContextUsageTokenLabel`
		// can linger as a body-level overlay over the model-config readout; a forced
		// click would then land on the popup instead of opening the picker. Park the
		// pointer away and wait for the overlay to detach before clicking.
		await this.dismissContextUsageDetails();

		await openModelConfigDetails(page, page.locator(`${ACTIVE_SESSION_MODEL_PICKER_CONFIG}:visible`).first(), timeoutMs);
	}

	/**
	 * Select the option labelled `label` on the open model details page, then wait
	 * until the configuration readout shows it, which confirms the underlying async
	 * configuration write resolved.
	 */
	async selectModelConfigOption(label: string, timeoutMs: number = 30_000): Promise<void> {
		await selectModelConfigDetailsOption(this.code.driver.currentPage, ACTIVE_SESSION_MODEL_PICKER_CONFIG, label, remaining => this.openModelConfig(remaining), timeoutMs);
	}

	/**
	 * Dismiss the open model details page.
	 */
	async closeModelConfig(): Promise<void> {
		await closeModelConfigDetails(this.code.driver.currentPage, ACTIVE_SESSION_MODEL_PICKER_CONFIG);
	}

	/**
	 * Return the active session's model-configuration readout label (the combined
	 * "Effort · Context" summary, e.g. "High · 1M").
	 *
	 * The label is (re-)rendered when the selected model and its configuration
	 * resolve, so this polls until it carries text rather than returning an empty
	 * intermediate state.
	 *
	 * Mirrors {@link Chat.getModelConfigLabel} but scoped to the Agents Window's
	 * active session view rather than the panel chat.
	 */
	async getModelConfigLabel(timeoutMs: number = 15_000): Promise<string> {
		const page = this.code.driver.currentPage;
		const button = page.locator(`${ACTIVE_SESSION_MODEL_PICKER_CONFIG}:visible`).first();
		await button.waitFor({ state: 'visible', timeout: timeoutMs });
		const deadline = Date.now() + timeoutMs;
		let label = '';
		while (Date.now() < deadline) {
			label = ((await button.textContent()) ?? '').trim();
			if (label) {
				break;
			}
			await new Promise(r => setTimeout(r, 100));
		}
		return label;
	}

	/**
	 * Return each setting of the open model details page and its options. Call
	 * after {@link openModelConfig}.
	 */
	async getModelConfigSections(): Promise<IModelConfigSection[]> {
		return readModelConfigSections(this.code.driver.currentPage);
	}

	/**
	 * Open the context-usage details popup for the active session and return the
	 * full "{used} / {total} tokens" label text. The inline gauge only renders a
	 * percentage; the absolute context-window denominator lives in the details
	 * hover (a body-level overlay).
	 *
	 * Reads via a *hover* rather than a click on purpose: clicking the gauge opens
	 * a sticky, focus-trapping details hover that Escape cannot close and that
	 * then overlaps — and wedges — the model-config button on the next operation.
	 * The delayed (mouse) hover shows the same details and auto-hides once the
	 * pointer leaves the gauge. The gauge stays hidden until a response carrying
	 * token usage has rendered, so this waits for it first, then retries the
	 * hover + read since the delayed hover can occasionally need a second attempt.
	 * Moves the pointer off the gauge before returning so nothing lingers.
	 */
	async readContextUsageTokenLabel(timeoutMs: number = 30_000): Promise<string> {
		const page = this.code.driver.currentPage;
		const widget = page.locator(`${ACTIVE_SESSION_CONTEXT_USAGE}:visible`).first();
		await widget.waitFor({ state: 'visible', timeout: timeoutMs });
		const label = page.locator(CONTEXT_USAGE_TOKEN_LABEL).first();
		const deadline = Date.now() + timeoutMs;
		let lastError: unknown;
		while (Date.now() < deadline) {
			try {
				// Trigger the gauge's delayed (non-sticky) hover with a raw pointer
				// move to its center. A normal hover() waits on Playwright
				// actionability — the gauge expands on hover and its progress arc
				// animates, so the stability check can hang for the full timeout and
				// eat the whole deadline (defeating this retry loop). Moving the
				// pointer away first guarantees a fresh mouse-enter that (re-)opens
				// the hover on every attempt.
				const box = await widget.boundingBox();
				if (!box) {
					throw new Error('context-usage gauge has no bounding box');
				}
				await page.mouse.move(0, 0);
				await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
				await label.waitFor({ state: 'visible', timeout: 5_000 });
				const text = (await label.textContent()) ?? '';
				// Move the pointer off the gauge so the non-sticky hover auto-hides
				// and leaves no overlay to intercept later clicks.
				await this.dismissContextUsageDetails();
				return text.trim();
			} catch (error) {
				lastError = error;
				await this.dismissContextUsageDetails();
				await new Promise(r => setTimeout(r, 500));
			}
		}
		throw new Error(`Timed out reading the context-usage details token label. Last error: ${lastError instanceof Error ? lastError.message : String(lastError)}`);
	}

	/**
	 * Dismiss the context-usage details hover by moving the pointer off the gauge
	 * and waiting for the overlay to fully detach. The details popup is shown as a
	 * hover anchored to the context-usage gauge; the read path uses a non-sticky
	 * hover that hides once the pointer leaves, so parking the pointer away from
	 * every widget dismisses it (Escape does not close it). Best-effort: if it
	 * never detaches within the budget, the caller proceeds regardless.
	 */
	private async dismissContextUsageDetails(timeoutMs: number = 5_000): Promise<void> {
		const page = this.code.driver.currentPage;
		const details = page.locator(CONTEXT_USAGE_DETAILS);
		const deadline = Date.now() + timeoutMs;
		while (Date.now() < deadline) {
			// Park the pointer away from the gauge (and every other widget) so the
			// hover hides and cannot be re-triggered by a lingering cursor.
			try { await page.mouse.move(0, 0); } catch { /* no page */ }
			if (await details.count() === 0) {
				return;
			}
			await new Promise(r => setTimeout(r, 150));
		}
	}
}
