/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/sessionDesktopEditor.css';
import { $, addDisposableListener, append, clearNode, Dimension, EventType } from '../../../../base/browser/dom.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { autorun } from '../../../../base/common/observable.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { IAccessibleViewService } from '../../../../platform/accessibility/browser/accessibleView.js';
import { IAccessibilityService } from '../../../../platform/accessibility/common/accessibility.js';
import { IContextKeyService, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { IEditorOptions } from '../../../../platform/editor/common/editor.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { EditorPane } from '../../../../workbench/browser/parts/editor/editorPane.js';
import { AccessibilityVerbositySettingId } from '../../../../workbench/contrib/accessibility/browser/accessibilityConfiguration.js';
import { EditorInputCapabilities, IEditorOpenContext, IEditorSerializer, IUntypedEditorInput, Verbosity } from '../../../../workbench/common/editor.js';
import { EditorInput } from '../../../../workbench/common/editor/editorInput.js';
import { ISessionPortItem, ISessionPorts, ISessionPortsService, SessionPortsState } from '../../../../workbench/contrib/sessions/common/sessionPorts.js';
import { IEditorGroup } from '../../../../workbench/services/editor/common/editorGroupsService.js';
import { SESSION_DESKTOP_PORT, SessionDesktopViewer, SessionDesktopViewerState } from './sessionDesktopViewer.js';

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
 * Shows the desktop of the current session's forwarded port 6080 without sending input to it, and follows the session:
 * it reconnects when the forwarded address changes and disconnects when the port is no longer forwarded.
 */
export class SessionDesktopEditor extends EditorPane {

	static readonly ID = SessionDesktopEditorInput.EDITOR_ID;

	private readonly inputDisposables = this._register(new MutableDisposable<DisposableStore>());
	private readonly viewer = this._register(new MutableDisposable<SessionDesktopViewer>());
	private container: HTMLElement | undefined;
	private actionButton: Button | undefined;
	private statusElement: HTMLElement | undefined;
	private screen: HTMLElement | undefined;

	private ports: ISessionPorts | undefined;
	/** The forwarded port the viewer shows. */
	private shownItem: ISessionPortItem | undefined;
	private action: SessionDesktopAction | undefined;
	private forwarding = false;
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

		const toolbar = append(container, $('.session-desktop-editor-toolbar'));
		const button = this.actionButton = this._register(new Button(toolbar, { ...defaultButtonStyles, secondary: true, small: true }));
		this._register(button.onDidClick(() => this.runAction()));
		this.statusElement = append(toolbar, $('span.session-desktop-editor-status', { id: statusId, role: 'status', 'aria-live': 'polite' }));

		this.screen = append(container, $('.session-desktop-editor-screen', {
			role: 'img',
			'aria-label': localize('sessionDesktopEditor.screen', "Read-only desktop of the current session"),
		}));
		this.screen.hidden = true;
		this.setAction(undefined);
	}

	override async setInput(input: SessionDesktopEditorInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		await super.setInput(input, options, context, token);
		if (token.isCancellationRequested) {
			return;
		}

		const store = new DisposableStore();
		this.inputDisposables.value = store;
		store.add(autorun(reader => {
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
		const viewer: SessionDesktopViewer = this.viewer.value = this.createViewer(this.screen, item, state => {
			if (this.viewer.value === viewer) {
				this.onViewerState(state);
			}
		});
		void viewer.connect();
	}

	/** Creates the viewer of the desktop at the forwarded port. Tests override it so that nothing connects. */
	protected createViewer(container: HTMLElement, item: ISessionPortItem, onDidChangeState: (state: SessionDesktopViewerState) => void): SessionDesktopViewer {
		return new SessionDesktopViewer(container, item, onDidChangeState, { ports: this.ports });
	}

	private disconnect(): void {
		this.viewer.clear();
		this.shownItem = undefined;
		if (this.screen) {
			clearNode(this.screen);
			this.screen.hidden = true;
		}
	}

	private onViewerState(state: SessionDesktopViewerState): void {
		if (state.kind === 'error') {
			this.logService.warn(`[SessionDesktopEditor] Couldn't show the desktop: ${state.reason}${state.detail ? ` (${state.detail})` : ''}`);
		}
		this.setStatus(getViewerStatus(state));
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
