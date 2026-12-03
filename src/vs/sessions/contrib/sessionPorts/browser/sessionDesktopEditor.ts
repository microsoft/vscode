/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/sessionDesktopEditor.css';
import { $, addDisposableListener, append, clearNode, Dimension, EventHelper, EventType, isAncestorOfActiveElement } from '../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../base/browser/keyboardEvent.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { KeyCode, KeyMod } from '../../../../base/common/keyCodes.js';
import { DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { autorun } from '../../../../base/common/observable.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { IAccessibleViewService } from '../../../../platform/accessibility/browser/accessibleView.js';
import { IAccessibilityService } from '../../../../platform/accessibility/common/accessibility.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { IEditorOptions } from '../../../../platform/editor/common/editor.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { observableConfigValue } from '../../../../platform/observable/common/platformObservableUtils.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { EditorPane } from '../../../../workbench/browser/parts/editor/editorPane.js';
import { AccessibilityVerbositySettingId } from '../../../../workbench/contrib/accessibility/browser/accessibilityConfiguration.js';
import { EditorInputCapabilities, IEditorOpenContext, IEditorSerializer, IUntypedEditorInput, Verbosity } from '../../../../workbench/common/editor.js';
import { EditorInput } from '../../../../workbench/common/editor/editorInput.js';
import { ISessionPortItem, ISessionPorts, ISessionPortsService, SessionPortsState } from '../../../../workbench/contrib/sessions/common/sessionPorts.js';
import { ISessionsManagementService } from '../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { IEditorGroup } from '../../../../workbench/services/editor/common/editorGroupsService.js';
import { ISessionHostService } from '../../../../workbench/services/sessions/browser/sessionHost.js';
import { IChat, ISession, SessionStatus } from '../../../../workbench/services/sessions/common/session.js';
import { SESSION_DESKTOP_CONTROL_PORT, SESSION_DESKTOP_PORT, SessionDesktopViewer, SessionDesktopViewerState } from './sessionDesktopViewer.js';

/** Whether the Desktop tab can be opened, and connects to the desktop of the current session. Off by default. */
export const SESSION_DESKTOP_ENABLED_SETTING = 'sessions.sessionDesktop.enabled';

export const SessionDesktopEditorFocusedContext = new RawContextKey<boolean>('sessionDesktopEditorFocused', false, localize('sessionDesktopEditorFocused', "Whether focus is in the Desktop editor."));

/** The Desktop tab, which shows the desktop of the current session from its forwarded port 6080. One per editor group. */
export class SessionDesktopEditorInput extends EditorInput {

	static readonly ID = 'workbench.editors.agentSessions.desktop';
	static readonly EDITOR_ID = 'workbench.editor.agentSessions.desktop';
	static readonly ICON = Codicon.vm;

	override get resource(): undefined {
		return undefined;
	}

	override get typeId(): string {
		return SessionDesktopEditorInput.ID;
	}

	override get editorId(): string {
		return SessionDesktopEditorInput.EDITOR_ID;
	}

	override get capabilities(): EditorInputCapabilities {
		return super.capabilities | EditorInputCapabilities.Readonly | EditorInputCapabilities.Singleton;
	}

	override getName(): string {
		return localize('sessionDesktopEditor.name', "Desktop");
	}

	override getIcon(): ThemeIcon {
		return SessionDesktopEditorInput.ICON;
	}

	override getTitle(_verbosity?: Verbosity): string {
		return this.getName();
	}

	override canReopen(): boolean {
		return true;
	}

	override matches(otherInput: EditorInput | IUntypedEditorInput): boolean {
		return super.matches(otherInput) || otherInput instanceof SessionDesktopEditorInput;
	}
}

export class SessionDesktopEditorSerializer implements IEditorSerializer {

	canSerialize(editorInput: EditorInput): boolean {
		return editorInput instanceof SessionDesktopEditorInput;
	}

	serialize(editorInput: EditorInput): string | undefined {
		return editorInput instanceof SessionDesktopEditorInput ? '' : undefined;
	}

	deserialize(instantiationService: IInstantiationService): EditorInput {
		return instantiationService.createInstance(SessionDesktopEditorInput);
	}
}

type SessionDesktopAction = 'forward' | 'reconnect' | 'refresh';

/**
 * The agent's turn that Take Control stopped. `stopping` until the chat stops running, then `stopped`, or `superseded`
 * once a newer turn starts, such as when the user sends a message while in control.
 */
interface IStoppedTurn {
	readonly session: ISession;
	readonly chat: IChat;
	state: 'stopping' | 'stopped' | 'superseded';
}

/** What the agent is told when the user hands the desktop back to it. Sent to the model, so not localized. */
const RESUME_AGENT_QUERY = 'Continue';

/**
 * Shows the desktop of the current session's forwarded port 6080 without sending input to it, and follows the session:
 * it reconnects when the forwarded address changes and disconnects when the port is no longer forwarded.
 *
 * Take Control stops the agent's turn and connects to port 6081, which accepts keyboard and mouse input, in place of
 * port 6080 until control is released. Releasing control with Release Control or Shift+Escape lets the agent continue
 * the stopped turn, unless a newer turn started meanwhile. Control that ends any other way doesn't.
 */
export class SessionDesktopEditor extends EditorPane {

	static readonly ID = SessionDesktopEditorInput.EDITOR_ID;

	private readonly inputDisposables = this._register(new MutableDisposable<DisposableStore>());
	private readonly viewer = this._register(new MutableDisposable<SessionDesktopViewer>());
	private readonly controlViewer = this._register(new MutableDisposable<SessionDesktopViewer>());
	private readonly stoppedTurnWatcher = this._register(new MutableDisposable());
	private container: HTMLElement | undefined;
	private actionButton: Button | undefined;
	private controlButton: Button | undefined;
	private controlHint: HTMLElement | undefined;
	private statusElement: HTMLElement | undefined;
	private screen: HTMLElement | undefined;
	private controlScreen: HTMLElement | undefined;

	private ports: ISessionPorts | undefined;
	/** The forwarded port the viewer shows. */
	private shownItem: ISessionPortItem | undefined;
	private watchConnected = false;
	private watchStatus = '';
	private action: SessionDesktopAction | undefined;
	private forwarding = false;
	/** Whether control is being taken, or input goes to the desktop. */
	private control: 'starting' | 'active' | undefined;
	/** Identifies the current attempt to take control, so that one that was released stops. */
	private controlAttempt = 0;
	private stoppedTurn: IStoppedTurn | undefined;
	private _status = '';
	private accessibilityHelpHintAnnounced = false;

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
		@IContextKeyService private readonly contextKeyService: IContextKeyService,
		@ISessionPortsService private readonly portsService: ISessionPortsService,
		@ILogService private readonly logService: ILogService,
		@IAccessibilityService private readonly accessibilityService: IAccessibilityService,
		@IAccessibleViewService private readonly accessibleViewService: IAccessibleViewService,
		@ISessionHostService private readonly sessionHostService: ISessionHostService,
		@ISessionsManagementService private readonly sessionsManagementService: ISessionsManagementService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
	) {
		super(SessionDesktopEditor.ID, group, telemetryService, themeService, storageService);
	}

	/** The status shown above the desktop, such as whether it is connected. */
	get status(): string {
		return this._status;
	}

	protected override createEditor(parent: HTMLElement): void {
		const statusId = `session-desktop-editor-status-${generateUuid()}`;
		const container = this.container = append(parent, $('.session-desktop-editor', {
			tabIndex: -1,
			role: 'group',
			'aria-label': localize('sessionDesktopEditor.ariaLabel', "Desktop"),
			'aria-describedby': statusId,
		}));
		const scopedContextKeyService = this._register(this.contextKeyService.createScoped(container));
		SessionDesktopEditorFocusedContext.bindTo(scopedContextKeyService).set(true);
		this._register(addDisposableListener(container, EventType.FOCUS_IN, () => this.announceAccessibilityHelpHint()));

		// The desktop receives every other key while in control, including Tab and the workbench's shortcuts.
		this._register(addDisposableListener(container, EventType.KEY_DOWN, e => {
			if (this.control && new StandardKeyboardEvent(e).equals(KeyMod.Shift | KeyCode.Escape)) {
				EventHelper.stop(e, true);
				this.releaseControl(undefined, true);
			}
		}, true));

		const toolbar = append(container, $('.session-desktop-editor-toolbar'));
		const button = this.actionButton = this._register(new Button(toolbar, { ...defaultButtonStyles, secondary: true, small: true }));
		this._register(button.onDidClick(() => this.runAction()));
		const controlButton = this.controlButton = this._register(new Button(toolbar, { ...defaultButtonStyles, secondary: true, small: true }));
		controlButton.element.classList.add('session-desktop-editor-control');
		this._register(controlButton.onDidClick(() => this.control ? this.releaseControl(undefined, true) : this.takeControl()));
		this.statusElement = append(toolbar, $('span.session-desktop-editor-status', { id: statusId, role: 'status', 'aria-live': 'polite' }));
		this.controlHint = append(toolbar, $('span.session-desktop-editor-control-hint'));
		this.controlHint.textContent = localize('sessionDesktopEditor.controlHint', "Press Shift+Escape to release control.");

		this.screen = append(container, $('.session-desktop-editor-screen', {
			role: 'img',
			'aria-label': localize('sessionDesktopEditor.screen', "Read-only desktop of the current session"),
		}));
		this.screen.hidden = true;
		this.controlScreen = append(container, $('.session-desktop-editor-screen.control', {
			role: 'application',
			'aria-label': localize('sessionDesktopEditor.controlScreen', "Desktop of the current session. Keyboard and mouse input goes to it. Press Shift+Escape to release control."),
		}));
		this.controlScreen.hidden = true;
		this.setAction(undefined);
		this.updateControl();
	}

	override async setInput(input: SessionDesktopEditorInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		await super.setInput(input, options, context, token);
		if (token.isCancellationRequested) {
			return;
		}

		const store = new DisposableStore();
		this.inputDisposables.value = store;
		const enabled = observableConfigValue(SESSION_DESKTOP_ENABLED_SETTING, false, this.configurationService);
		store.add(autorun(reader => {
			// A Desktop tab restored, or left open, after the setting was turned off doesn't connect.
			if (!enabled.read(reader)) {
				this.disconnect();
				// Also stops a forward that is in progress from connecting when it completes.
				this.ports = undefined;
				this.forwarding = false;
				this.showMessage(localize('sessionDesktopEditor.disabled', "The Desktop tab is turned off. Turn on the {0} setting to show the desktop of the current session.", SESSION_DESKTOP_ENABLED_SETTING), undefined);
				return;
			}
			const ports = this.portsService.current.read(reader);
			this.update(ports, ports?.state.read(reader));
		}));
	}

	override clearInput(): void {
		this.inputDisposables.clear();
		this.disconnect();
		this.ports = undefined;
		super.clearInput();
	}

	private update(ports: ISessionPorts | undefined, state: SessionPortsState | undefined): void {
		if (this.ports !== ports) {
			this.forwarding = false;
		}
		this.ports = ports;
		if (this.shownItem && this.shownItem.portsId !== ports?.id) {
			this.disconnect();
		}
		if (!ports || !state) {
			this.disconnect();
			this.showMessage(localize('sessionDesktopEditor.noPorts', "The current session can't forward ports."), undefined);
			return;
		}

		switch (state.kind) {
			// While the ports are read again, or can't be, a desktop that is shown stays.
			case 'loading':
				if (!this.shownItem) {
					this.showMessage(localize('sessionDesktopEditor.loading', "Reading the forwarded ports..."), undefined);
				}
				return;
			case 'error':
				if (!this.shownItem) {
					this.showMessage(localize('sessionDesktopEditor.error', "Couldn't read the forwarded ports."), 'refresh');
				}
				return;
			case 'unavailable':
				this.disconnect();
				this.showMessage(unavailableMessage(), undefined);
				return;
			case 'loaded': {
				const item = state.ports.find(port => port.port === SESSION_DESKTOP_PORT);
				if (!item) {
					this.disconnect();
					this.showMessage(this.forwarding ? forwardingMessage() : localize('sessionDesktopEditor.forward', "Forward port {0} to show the desktop.", SESSION_DESKTOP_PORT), 'forward');
				} else if (this.shownItem?.url !== item.url) {
					this.forwarding = false;
					this.connect(item);
				}
				return;
			}
		}
	}

	private connect(item: ISessionPortItem): void {
		this.disconnect();
		if (!this.screen) {
			return;
		}
		this.shownItem = item;
		this.screen.hidden = false;
		this.setAction('reconnect');
		this.updateControl();
		const viewer: SessionDesktopViewer = this.viewer.value = this.createViewer(this.screen, item, state => {
			if (this.viewer.value === viewer) {
				this.onViewerState(state);
			}
		}, false);
		void viewer.connect();
	}

	/** Creates the viewer of the desktop at the forwarded port. Tests override it so that nothing connects. */
	protected createViewer(container: HTMLElement, item: ISessionPortItem, onDidChangeState: (state: SessionDesktopViewerState) => void, interactive: boolean): SessionDesktopViewer {
		return new SessionDesktopViewer(container, item, onDidChangeState, { ports: this.ports, interactive });
	}

	private disconnect(): void {
		this.releaseControl();
		this.viewer.clear();
		this.shownItem = undefined;
		this.watchConnected = false;
		this.watchStatus = '';
		if (this.screen) {
			clearNode(this.screen);
			this.screen.hidden = true;
		}
		this.updateControl();
	}

	private onViewerState(state: SessionDesktopViewerState): void {
		if (state.kind === 'error') {
			this.logService.warn(`[SessionDesktopEditor] Couldn't show the desktop: ${state.reason}${state.detail ? ` (${state.detail})` : ''}`);
		}
		this.watchConnected = state.kind === 'connected';
		this.watchStatus = getViewerStatus(state);
		// While in control, the status describes control, and the desktop shown stays until control is released.
		if (!this.control) {
			this.setStatus(this.watchStatus);
		}
		this.updateControl();
	}

	/** Stops the agent's turn, then connects to the desktop through port 6081, forwarding it first if needed. */
	private async takeControl(): Promise<void> {
		const ports = this.ports;
		const controlScreen = this.controlScreen;
		if (this.control || !ports || !controlScreen || !this.watchConnected) {
			return;
		}
		const attempt = ++this.controlAttempt;
		this.control = 'starting';
		this.setStatus(localize('sessionDesktopEditor.takingControl', "Taking control of the desktop..."));
		this.updateControl();

		await this.stopAgent();
		if (attempt !== this.controlAttempt) {
			return;
		}
		this.updateControl();

		const state = ports.state.get();
		let item = state.kind === 'loaded' ? state.ports.find(port => port.port === SESSION_DESKTOP_CONTROL_PORT) : undefined;
		if (!item) {
			const result = await ports.forwardPort(SESSION_DESKTOP_CONTROL_PORT);
			if (attempt !== this.controlAttempt) {
				return;
			}
			if (result.kind !== 'done') {
				this.logService.warn(`[SessionDesktopEditor] Couldn't forward port ${SESSION_DESKTOP_CONTROL_PORT} to take control of the desktop: ${result.kind}`);
				this.releaseControl(result.kind === 'cancelled' ? undefined
					: result.kind === 'unavailable' ? unavailableMessage()
						: localize('sessionDesktopEditor.controlForwardFailed', "Couldn't forward port {0} to take control of the desktop.", SESSION_DESKTOP_CONTROL_PORT));
				return;
			}
			item = result.value;
		}

		const viewer: SessionDesktopViewer = this.controlViewer.value = this.createViewer(controlScreen, item, viewerState => {
			if (this.controlViewer.value === viewer) {
				this.onControlState(viewerState);
			}
		}, true);
		void viewer.connect();
	}

	/**
	 * Stops the turn of the session whose ports these are, so that the agent doesn't act on the desktop at the same time,
	 * and remembers it so that releasing control can let the agent continue it.
	 */
	private async stopAgent(): Promise<void> {
		const session = this.sessionHostService.getHostOfWindow(mainWindow.vscodeWindowId)?.session.get();
		if (!session || !isRunning(session.status.get())) {
			return;
		}
		const stoppedTurn: IStoppedTurn = { session, chat: session.mainChat.get(), state: 'stopping' };
		this.stoppedTurn = stoppedTurn;
		this.stoppedTurnWatcher.value = autorun(reader => {
			const running = isRunning(stoppedTurn.chat.status.read(reader));
			if (!running && stoppedTurn.state === 'stopping') {
				stoppedTurn.state = 'stopped';
			} else if (running && stoppedTurn.state === 'stopped') {
				stoppedTurn.state = 'superseded';
			}
		});
		try {
			await this.sessionsManagementService.cancelCurrentRequest(session);
		} catch (error) {
			this.logService.warn(`[SessionDesktopEditor] Couldn't stop the agent before taking control of the desktop: ${error instanceof Error ? error.message : String(error)}`);
			if (this.stoppedTurn === stoppedTurn) {
				this.stoppedTurn = undefined;
				this.stoppedTurnWatcher.clear();
			}
		}
	}

	/** Lets the agent continue the turn that Take Control stopped, if it is still stopped, no newer turn started, and the window still shows its session. */
	private async resumeAgent(stoppedTurn: IStoppedTurn): Promise<void> {
		const session = this.sessionHostService.getHostOfWindow(mainWindow.vscodeWindowId)?.session.get();
		if (stoppedTurn.state !== 'stopped' || session?.sessionId !== stoppedTurn.session.sessionId || isRunning(stoppedTurn.chat.status.get())) {
			return;
		}
		try {
			await this.sessionsManagementService.sendRequestInBackground(stoppedTurn.session, stoppedTurn.chat, { query: RESUME_AGENT_QUERY });
		} catch (error) {
			this.logService.warn(`[SessionDesktopEditor] Couldn't let the agent continue after control of the desktop was released: ${error instanceof Error ? error.message : String(error)}`);
			if (!this.control) {
				this.setStatus(localize('sessionDesktopEditor.resumeFailed', "Couldn't let the agent continue. Continue the task from the chat."));
			}
		}
	}

	private onControlState(state: SessionDesktopViewerState): void {
		switch (state.kind) {
			case 'connecting':
				return;
			case 'connected': {
				const hadFocus = !!this.container && isAncestorOfActiveElement(this.container);
				this.control = 'active';
				if (this.screen) {
					this.screen.hidden = true;
				}
				if (this.controlScreen) {
					this.controlScreen.hidden = false;
				}
				this.setStatus(localize('sessionDesktopEditor.inControl', "You're controlling the desktop. Keyboard and mouse input goes to it."));
				this.updateControl();
				// Only move focus that is already in the editor, such as on Take Control.
				if (hadFocus) {
					this.controlViewer.value?.focus();
				}
				return;
			}
			case 'disconnected':
				this.releaseControl(localize('sessionDesktopEditor.controlEnded', "Control of the desktop ended."));
				return;
			case 'error':
				this.logService.warn(`[SessionDesktopEditor] Couldn't take control of the desktop: ${state.reason}${state.detail ? ` (${state.detail})` : ''}`);
				this.releaseControl(getControlErrorStatus(state));
				return;
		}
	}

	/**
	 * Stops sending input to the desktop and shows the desktop of port 6080 again, with the given status or its own.
	 * Only the user's explicit release resumes the agent; control that ends because the connection closed, the tab
	 * closed or the session changed leaves the stopped turn stopped.
	 */
	private releaseControl(status?: string, resume = false): void {
		if (!this.control) {
			return;
		}
		const hadFocus = !!this.controlScreen && isAncestorOfActiveElement(this.controlScreen);
		const stoppedTurn = this.stoppedTurn;
		this.stoppedTurn = undefined;
		this.stoppedTurnWatcher.clear();
		this.control = undefined;
		this.controlAttempt++;
		this.controlViewer.clear();
		if (this.controlScreen) {
			clearNode(this.controlScreen);
			this.controlScreen.hidden = true;
		}
		if (this.screen && this.shownItem) {
			this.screen.hidden = false;
		}
		this.setStatus(status ?? this.watchStatus);
		this.updateControl();
		if (resume && stoppedTurn) {
			this.resumeAgent(stoppedTurn);
		}
		// The desktop had focus, so keep it in the editor.
		if (hadFocus) {
			if (this.controlButton?.enabled && !this.controlButton.element.hidden) {
				this.controlButton.focus();
			} else {
				this.container?.focus();
			}
		}
	}

	private updateControl(): void {
		const button = this.controlButton;
		if (!button) {
			return;
		}
		const hadFocus = button.hasFocus();
		const label = this.control
			? localize('sessionDesktopEditor.releaseControl', "Release Control")
			: localize('sessionDesktopEditor.takeControl', "Take Control");
		button.label = label;
		const description = !this.control
			? localize('sessionDesktopEditor.takeControlDescription', "Stop the agent and send your keyboard and mouse input to the desktop")
			: this.stoppedTurn
				? localize('sessionDesktopEditor.releaseControlAndResume', "Return to watching the desktop and let the agent continue if its task is still stopped")
				: localize('sessionDesktopEditor.releaseControlDescription', "Return to watching the desktop");
		button.setTitle(description);
		// The accessible name starts with the visible label, so that voice control users can say it.
		button.setAriaLabel(this.control && this.stoppedTurn
			? localize('sessionDesktopEditor.releaseControlAndResumeLabel', "Release Control and Let the Agent Continue")
			: label);
		button.element.hidden = !this.shownItem;
		button.enabled = !!this.control || this.watchConnected;
		if (this.controlHint) {
			this.controlHint.hidden = this.control !== 'active';
		}
		// Keep focus in the editor when the button it was on goes away.
		if (hadFocus && (button.element.hidden || !button.enabled)) {
			this.container?.focus();
		}
	}

	private async runAction(): Promise<void> {
		const ports = this.ports;
		switch (this.action) {
			case 'reconnect':
				if (this.shownItem) {
					this.connect(this.shownItem);
				}
				return;
			case 'refresh':
				ports?.refresh();
				return;
			case 'forward': {
				if (!ports || this.forwarding) {
					return;
				}
				this.forwarding = true;
				this.showMessage(forwardingMessage(), 'forward');
				const result = await ports.forwardPort(SESSION_DESKTOP_PORT);
				// Showing the forwarded port already ended forwarding.
				if (this.ports !== ports || !this.forwarding) {
					return;
				}
				this.forwarding = false;
				if (result.kind === 'failed') {
					this.showMessage(localize('sessionDesktopEditor.forwardFailed', "Couldn't forward port {0}.", SESSION_DESKTOP_PORT), 'forward');
				} else if (result.kind === 'unavailable') {
					this.showMessage(unavailableMessage(), undefined);
				} else {
					this.update(ports, ports.state.get());
				}
				return;
			}
		}
	}

	private showMessage(status: string, action: SessionDesktopAction | undefined): void {
		this.setAction(action);
		this.setStatus(status);
	}

	private setAction(action: SessionDesktopAction | undefined): void {
		this.action = action;
		const button = this.actionButton;
		if (!button) {
			return;
		}
		const hadFocus = button.hasFocus();
		switch (action) {
			case 'forward':
				button.label = localize('sessionDesktopEditor.forwardButton', "Forward Port {0}", SESSION_DESKTOP_PORT);
				break;
			case 'reconnect':
				button.label = localize('sessionDesktopEditor.reconnect', "Reconnect");
				break;
			case 'refresh':
				button.label = localize('sessionDesktopEditor.refresh', "Refresh Ports");
				break;
		}
		button.enabled = !!action && !this.forwarding;
		button.element.hidden = !action;
		// Keep focus in the editor when the button it was on goes away.
		if (hadFocus && (!action || this.forwarding)) {
			this.container?.focus();
		}
	}

	private setStatus(status: string): void {
		this._status = status;
		if (this.statusElement) {
			this.statusElement.textContent = status;
		}
	}

	private announceAccessibilityHelpHint(): void {
		if (this.accessibilityHelpHintAnnounced || !this.accessibilityService.isScreenReaderOptimized()) {
			return;
		}
		const hint = this.accessibleViewService.getOpenAriaHint(AccessibilityVerbositySettingId.SessionDesktop);
		if (hint) {
			this.accessibilityHelpHintAnnounced = true;
			this.accessibilityService.status(hint);
		}
	}

	override focus(): void {
		super.focus();

		if (this.actionButton && !this.actionButton.element.hidden && this.actionButton.enabled) {
			this.actionButton.focus();
		} else {
			this.container?.focus();
		}
	}

	override layout(dimension: Dimension): void {
		if (this.container) {
			this.container.style.width = `${dimension.width}px`;
			this.container.style.height = `${dimension.height}px`;
		}
	}
}

function isRunning(status: SessionStatus): boolean {
	return status === SessionStatus.InProgress || status === SessionStatus.NeedsInput;
}

function forwardingMessage(): string {
	return localize('sessionDesktopEditor.forwarding', "Forwarding port {0}...", SESSION_DESKTOP_PORT);
}

function unavailableMessage(): string {
	return localize('sessionDesktopEditor.unavailable', "Port forwarding isn't available for the current session.");
}

function getViewerStatus(state: SessionDesktopViewerState): string {
	switch (state.kind) {
		case 'connecting':
			return localize('sessionDesktopEditor.connecting', "Connecting to the desktop...");
		case 'connected':
			return localize('sessionDesktopEditor.connected', "Showing the desktop. Input is not sent to it.");
		case 'disconnected':
			return localize('sessionDesktopEditor.disconnected', "The desktop disconnected.");
		case 'error':
			switch (state.reason) {
				case 'invalidAddress':
					return localize('sessionDesktopEditor.invalidAddress', "Couldn't show the desktop: port {0} isn't forwarded to an HTTPS address.", SESSION_DESKTOP_PORT);
				case 'viewerUnavailable':
					return localize('sessionDesktopEditor.viewerUnavailable', "Couldn't load the desktop viewer. See the log for details.");
				case 'connectionFailed':
					return localize('sessionDesktopEditor.connectionFailed', "Couldn't connect to the desktop. Confirm that port {0} serves a VNC WebSocket.", SESSION_DESKTOP_PORT);
				case 'signInRequired':
					return localize('sessionDesktopEditor.signInRequired', "Sign in again to show the desktop.");
				case 'unauthorized':
					return localize('sessionDesktopEditor.unauthorized', "Couldn't show the desktop: forwarded port {0} rejected your credentials.", SESSION_DESKTOP_PORT);
				case 'notForwarded':
					return localize('sessionDesktopEditor.notForwarded', "Couldn't show the desktop: port {0} is no longer forwarded.", SESSION_DESKTOP_PORT);
				case 'notListening':
					return localize('sessionDesktopEditor.notListening', "Couldn't show the desktop: nothing accepted the connection on port {0}. The session may not run a desktop.", SESSION_DESKTOP_PORT);
				case 'unsupported':
					return localize('sessionDesktopEditor.unsupported', "This window can't connect to the desktop of the current session.");
				case 'credentialsRequired':
					return localize('sessionDesktopEditor.credentialsRequired', "The desktop asked for a password, which isn't supported yet.");
				case 'serverVerification':
					return localize('sessionDesktopEditor.serverVerification', "The desktop asked to verify its identity, which isn't supported yet.");
				case 'securityFailure':
					return localize('sessionDesktopEditor.securityFailure', "The desktop rejected the connection.");
			}
	}
}

function getControlErrorStatus(state: SessionDesktopViewerState & { readonly kind: 'error' }): string {
	switch (state.reason) {
		case 'invalidAddress':
			return localize('sessionDesktopEditor.control.invalidAddress', "Couldn't take control of the desktop: port {0} isn't forwarded to an HTTPS address.", SESSION_DESKTOP_CONTROL_PORT);
		case 'connectionFailed':
			return localize('sessionDesktopEditor.control.connectionFailed', "Couldn't take control of the desktop. Confirm that port {0} serves a VNC WebSocket.", SESSION_DESKTOP_CONTROL_PORT);
		case 'signInRequired':
			return localize('sessionDesktopEditor.control.signInRequired', "Sign in again to take control of the desktop.");
		case 'unauthorized':
			return localize('sessionDesktopEditor.control.unauthorized', "Couldn't take control of the desktop: forwarded port {0} rejected your credentials.", SESSION_DESKTOP_CONTROL_PORT);
		case 'notForwarded':
			return localize('sessionDesktopEditor.control.notForwarded', "Couldn't take control of the desktop: port {0} is no longer forwarded.", SESSION_DESKTOP_CONTROL_PORT);
		case 'notListening':
			return localize('sessionDesktopEditor.control.notListening', "Couldn't take control of the desktop: nothing accepted the connection on port {0}. The desktop may not allow control.", SESSION_DESKTOP_CONTROL_PORT);
		case 'unsupported':
			return localize('sessionDesktopEditor.control.unsupported', "This window can't take control of the desktop of the current session.");
		case 'viewerUnavailable':
		case 'credentialsRequired':
		case 'serverVerification':
		case 'securityFailure':
			return getViewerStatus(state);
	}
}
