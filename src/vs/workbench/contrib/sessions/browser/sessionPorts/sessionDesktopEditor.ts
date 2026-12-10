/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/sessionDesktopEditor.css';
import '../../../../browser/parts/sessions/media/sessionsEmptyState.css';
import { $, addDisposableListener, append, clearNode, Dimension, EventHelper, EventType, isAncestorOfActiveElement } from '../../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../../base/browser/keyboardEvent.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { KeyCode, KeyMod } from '../../../../../base/common/keyCodes.js';
import { DisposableStore, MutableDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun, derived } from '../../../../../base/common/observable.js';
import { isEqual } from '../../../../../base/common/resources.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { localize } from '../../../../../nls.js';
import { IAccessibleViewService } from '../../../../../platform/accessibility/browser/accessibleView.js';
import { IAccessibilityService } from '../../../../../platform/accessibility/common/accessibility.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IContextKeyService, RawContextKey } from '../../../../../platform/contextkey/common/contextkey.js';
import { IEditorOptions, IResourceEditorInput } from '../../../../../platform/editor/common/editor.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { observableConfigValue } from '../../../../../platform/observable/common/platformObservableUtils.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { defaultButtonStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { EditorPane } from '../../../../browser/parts/editor/editorPane.js';
import { EditorInputCapabilities, IEditorOpenContext, IEditorSerializer, IUntypedEditorInput, Verbosity } from '../../../../common/editor.js';
import { EditorInput } from '../../../../common/editor/editorInput.js';
import { IChatEntitlementService } from '../../../../services/chat/common/chatEntitlementService.js';
import { IEditorGroup } from '../../../../services/editor/common/editorGroupsService.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { AccessibilityVerbositySettingId } from '../../../accessibility/browser/accessibilityConfiguration.js';
import { ISessionPortItem, ISessionPorts, ISessionPortsService, SESSION_DESKTOP_ENABLED_SETTING, SessionDesktopSupport, SessionPortsState } from '../../../../services/sessions/common/sessionPorts.js';
import { SESSION_DESKTOP_CONTROL_PORT, SESSION_DESKTOP_PORT, SessionDesktopViewer, SessionDesktopViewerState } from './sessionDesktopViewer.js';

export const SessionDesktopEditorFocusedContext = new RawContextKey<boolean>('sessionDesktopEditorFocused', false, localize('sessionDesktopEditorFocused', "Whether focus is in the Desktop editor."));

/** In the Agents window an unbound tab follows the session. A tab opened from editor chat stays with its sandbox. */
export class SessionDesktopEditorInput extends EditorInput {

	static readonly ID = 'workbench.editors.agentSessions.desktop';
	static readonly EDITOR_ID = 'workbench.editor.agentSessions.desktop';
	static readonly ICON = Codicon.vm;
	static readonly RESOURCE = URI.from({ scheme: 'vscode-session-desktop', path: '/desktop' });

	constructor(readonly target?: { readonly session: URI; readonly portsId: string }) {
		super();
	}

	override get resource(): URI {
		return this.target ? SessionDesktopEditorInput.RESOURCE.with({ query: this.target.session.toString(), fragment: this.target.portsId }) : SessionDesktopEditorInput.RESOURCE;
	}

	static fromResource(resource: URI, isSessionsWindow: boolean): SessionDesktopEditorInput | undefined {
		if (!isEqual(resource.with({ query: '', fragment: '' }), SessionDesktopEditorInput.RESOURCE)) {
			return undefined;
		}
		if (isSessionsWindow) {
			return !resource.query && !resource.fragment ? new SessionDesktopEditorInput() : undefined;
		}
		return resource.query && resource.fragment ? new SessionDesktopEditorInput({ session: URI.parse(resource.query, true), portsId: resource.fragment }) : undefined;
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

	override toUntyped(): IResourceEditorInput {
		return { resource: this.resource, options: { override: this.editorId } };
	}

	override matches(otherInput: EditorInput | IUntypedEditorInput): boolean {
		return super.matches(otherInput) || (otherInput instanceof SessionDesktopEditorInput && isEqual(this.resource, otherInput.resource));
	}
}

export class SessionDesktopEditorSerializer implements IEditorSerializer {

	constructor(@IWorkbenchEnvironmentService private readonly environmentService: IWorkbenchEnvironmentService) { }

	canSerialize(editorInput: EditorInput): boolean {
		return editorInput instanceof SessionDesktopEditorInput;
	}

	serialize(editorInput: EditorInput): string | undefined {
		if (!(editorInput instanceof SessionDesktopEditorInput)) {
			return undefined;
		}
		return editorInput.resource.toString();
	}

	deserialize(_instantiationService: IInstantiationService, serialized: string): EditorInput | undefined {
		const resource = serialized ? URI.parse(serialized, true) : SessionDesktopEditorInput.RESOURCE;
		return SessionDesktopEditorInput.fromResource(resource, this.environmentService.isSessionsWindow);
	}
}

type SessionDesktopAction = 'forward' | 'reconnect' | 'refresh';

/** Follows the current session's desktop. Interactive mode sends local input without changing the agent's turn. */
export class SessionDesktopEditor extends EditorPane {

	static readonly ID = SessionDesktopEditorInput.EDITOR_ID;

	private readonly inputDisposables = this._register(new MutableDisposable<DisposableStore>());
	private readonly viewer = this._register(new MutableDisposable<SessionDesktopViewer>());
	private readonly controlViewer = this._register(new MutableDisposable<SessionDesktopViewer>());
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
	private controlItem: ISessionPortItem | undefined;
	private watchConnected = false;
	private watchStatus = '';
	private action: SessionDesktopAction | undefined;
	private forwarding = false;
	private connectWhenReady = false;
	/** Whether control is being taken, or input goes to the desktop. */
	private control: 'starting' | 'active' | undefined;
	/** Identifies the current attempt to take control, so that one that was released stops. */
	private controlAttempt = 0;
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
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IChatEntitlementService private readonly chatEntitlementService: IChatEntitlementService,
	) {
		super(SessionDesktopEditor.ID, group, telemetryService, themeService, storageService);
	}

	/** The connection or control status, also exposed in Accessible View. */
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
				this.releaseControl();
			}
		}, true));

		const toolbar = append(container, $('.session-desktop-editor-toolbar'));
		const message = append(toolbar, $('.session-desktop-editor-message'));
		const heading = append(message, $('h2.sessions-empty-state-title.session-desktop-editor-heading'));
		append(heading, $('span', { 'aria-hidden': 'true' })).classList.add(...ThemeIcon.asClassNameArray(SessionDesktopEditorInput.ICON));
		append(heading, $('span')).textContent = localize('sessionDesktopEditor.previewTitle', "Desktop preview");
		this.statusElement = append(message, $('span.sessions-empty-state-description.session-desktop-editor-status', { id: statusId, role: 'status' }));
		this.controlHint = append(message, $('span.session-desktop-editor-control-hint'));
		this.controlHint.textContent = localize('sessionDesktopEditor.inputHint', "Press Shift+Escape to return to view only.");

		const actions = append(toolbar, $('.session-desktop-editor-actions'));
		const button = this.actionButton = this._register(new Button(actions, { ...defaultButtonStyles }));
		this._register(button.onDidClick(() => this.runAction()));
		const controlButton = this.controlButton = this._register(new Button(actions, { ...defaultButtonStyles, secondary: true }));
		controlButton.element.classList.add('session-desktop-editor-control');
		this._register(controlButton.onDidClick(() => this.control ? this.releaseControl() : this.startInteraction()));

		this.screen = append(container, $('.session-desktop-editor-screen', {
			role: 'img',
			'aria-label': localize('sessionDesktopEditor.screen', "Read-only desktop of the current session"),
		}));
		this.controlScreen = append(container, $('.session-desktop-editor-screen.control', {
			role: 'application',
			'aria-label': localize('sessionDesktopEditor.interactiveScreen', "Interactive desktop of the current session. Press Shift+Escape to return to view only."),
		}));
		this.setAction(undefined);
		this.updatePresentation();
	}

	override async setInput(input: SessionDesktopEditorInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		await super.setInput(input, options, context, token);
		if (token.isCancellationRequested) {
			return;
		}

		const store = new DisposableStore();
		this.inputDisposables.value = store;
		this.connectWhenReady = false;
		const configured = observableConfigValue(SESSION_DESKTOP_ENABLED_SETTING, false, this.configurationService);
		const enabled = derived(reader => configured.read(reader) && !this.chatEntitlementService.sentimentObs.read(reader).hidden);
		const target = input.target;
		const sessionPorts = target ? derived(reader => {
			const ports = enabled.read(reader) ? this.portsService.getPorts(target.session, reader) : undefined;
			return ports?.id === target.portsId ? ports : undefined;
		}) : this.portsService.current;
		if (target) {
			store.add(autorun(reader => {
				const ports = sessionPorts.read(reader);
				// A restored tab may be the first consumer, before its chat has ever taken focus.
				if (ports?.state.read(undefined).kind === 'loading' && !ports.busy.read(undefined)) {
					ports.refresh();
				}
			}));
		}
		store.add(autorun(reader => {
			// A Desktop tab restored, or left open, after the setting was turned off doesn't connect.
			if (!enabled.read(reader)) {
				this.disconnect();
				// Also stops a forward that is in progress from connecting when it completes.
				this.ports = undefined;
				this.forwarding = false;
				this.connectWhenReady = false;
				this.showMessage(localize('sessionDesktopEditor.disabled', "The Desktop tab is turned off. Turn on the {0} setting to show the desktop of the current session.", SESSION_DESKTOP_ENABLED_SETTING), undefined);
				return;
			}
			const ports = sessionPorts.read(reader);
			this.update(ports, ports?.state.read(reader), ports?.desktopSupport?.read(reader));
		}));
	}

	override clearInput(): void {
		this.connectWhenReady = false;
		this.inputDisposables.clear();
		this.disconnect();
		this.ports = undefined;
		super.clearInput();
	}

	/** A click in chat requests one connection; merely restoring a tab never creates a forwarding. */
	connectFromChat(): void {
		if (this.action === 'forward') {
			void this.runAction();
		} else if (this.ports?.desktopSupport?.get() && !this.shownItem && !this.action) {
			this.connectWhenReady = true;
		}
	}

	private update(ports: ISessionPorts | undefined, state: SessionPortsState | undefined, desktopSupport: SessionDesktopSupport | undefined): void {
		if (this.ports !== ports) {
			this.forwarding = false;
			this.disconnect();
		}
		this.ports = ports;
		const preview = state?.kind === 'loaded' ? state.ports.find(port => port.port === SESSION_DESKTOP_PORT) : undefined;
		if (this.shownItem && state?.kind === 'loaded' && this.shownItem.url !== preview?.url) {
			this.disconnect();
		}
		if (this.controlViewer.value && this.controlItem && state?.kind === 'loaded' && !state.ports.some(port => port.port === SESSION_DESKTOP_CONTROL_PORT && port.url === this.controlItem?.url)) {
			this.releaseControl();
		}
		if (!ports || !state || state.kind === 'unavailable' || !desktopSupport) {
			this.connectWhenReady = false;
			this.forwarding = false;
			this.disconnect();
			this.showMessage(unavailableMessage(), undefined);
			return;
		}
		if (desktopSupport === 'loading') {
			// A refresh can keep the same live stream, but can't start a new one on the old capability.
			if (this.shownItem) {
				if (this.action === 'refresh') {
					this.setStatus();
				}
				this.setAction(undefined);
			} else {
				this.showMessage(preparingDesktopMessage(), undefined);
			}
			this.updatePresentation();
			return;
		}
		if (desktopSupport !== 'control') {
			this.releaseControl();
		}
		this.updatePresentation();
		if (desktopSupport === 'error') {
			this.connectWhenReady = false;
			this.forwarding = false;
			this.showMessage(localize('sessionDesktopEditor.checkPreviewFailed', "Couldn't check desktop support for the current session."), 'refresh');
			return;
		}
		if (this.shownItem && this.action !== 'reconnect') {
			if (this.action === 'refresh') {
				this.setStatus();
			}
			this.setAction('reconnect');
		}
		this.connectInputIfReady();

		switch (state.kind) {
			// While the ports are read again, or can't be, a desktop that is shown stays.
			case 'loading':
				if (!this.shownItem) {
					this.showMessage(preparingDesktopMessage(), undefined);
				}
				return;
			case 'error':
				this.connectWhenReady = false;
				if (!this.shownItem) {
					this.showMessage(desktopPreparationFailedMessage(), 'refresh');
				}
				return;
			case 'loaded': {
				const connect = this.connectWhenReady;
				this.connectWhenReady = false;
				if (!preview) {
					this.disconnect();
					this.showMessage(this.forwarding ? preparingDesktopMessage() : '', 'forward');
					if (connect) {
						void this.runAction();
					}
				} else if (!this.shownItem) {
					this.forwarding = false;
					this.connect(preview);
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
		this.setAction('reconnect');
		this.updatePresentation();
		const viewer: SessionDesktopViewer = this.viewer.value = this.createViewer(this.screen, item, state => {
			if (this.viewer.value === viewer) {
				this.onViewerState(state);
			}
		}, false);
		void viewer.connect();
	}

	/** Creates the viewer of the desktop at the forwarded port. Tests override it so that nothing connects. */
	protected createViewer(container: HTMLElement, item: ISessionPortItem, onDidChangeState: (state: SessionDesktopViewerState) => void, interactive: boolean): SessionDesktopViewer {
		return new SessionDesktopViewer(container, item, onDidChangeState, { ports: this.ports, interactive, sameMachineAs: interactive ? this.shownItem : undefined });
	}

	private disconnect(): void {
		this.releaseControl();
		this.viewer.clear();
		this.shownItem = undefined;
		this.watchConnected = false;
		this.watchStatus = '';
		if (this.screen) {
			clearNode(this.screen);
		}
		this.updatePresentation();
	}

	private onViewerState(state: SessionDesktopViewerState): void {
		if (state.kind === 'error') {
			this.logService.warn(`[SessionDesktopEditor] Couldn't show the desktop: ${state.reason}${state.detail ? ` (${state.detail})` : ''}`);
		}
		this.watchConnected = state.kind === 'connected';
		this.watchStatus = getViewerStatus(state);
		if (!this.watchConnected && this.control === 'starting') {
			this.releaseControl();
		}
		if (state.kind === 'error' && state.reason === 'notForwarded') {
			this.setAction('refresh');
		}
		// While in control, the status describes control, and the desktop shown stays until control is released.
		if (!this.control) {
			this.setStatus();
		}
		this.updatePresentation();
	}

	private async startInteraction(): Promise<void> {
		const ports = this.ports;
		if (this.control || ports?.desktopSupport?.get() !== 'control' || !this.controlScreen || !this.watchConnected) {
			return;
		}
		const attempt = ++this.controlAttempt;
		this.control = 'starting';
		this.setStatus(localize('sessionDesktopEditor.enablingInput', "Connecting desktop input..."));
		this.updatePresentation();

		const state = ports.state.get();
		let item = state.kind === 'loaded' ? state.ports.find(port => port.port === SESSION_DESKTOP_CONTROL_PORT) : undefined;
		if (!item) {
			const result = await ports.forwardPort(SESSION_DESKTOP_CONTROL_PORT);
			if (attempt !== this.controlAttempt) {
				return;
			}
			if (result.kind !== 'done') {
				this.logService.warn(`[SessionDesktopEditor] Couldn't enable desktop input: ${result.kind}`);
				this.releaseControl(result.kind === 'cancelled' ? undefined
					: result.kind === 'unavailable' ? localize('sessionDesktopEditor.inputUnavailable', "Desktop input isn't available for this session.")
						: localize('sessionDesktopEditor.enableInputFailed', "Couldn't enable desktop input. Try again."));
				return;
			}
			item = result.value;
		}

		this.controlItem = item;
		this.connectInputIfReady();
	}

	private connectInputIfReady(): void {
		const item = this.controlItem;
		const controlScreen = this.controlScreen;
		if (this.control !== 'starting' || !item || !controlScreen || this.controlViewer.value || this.ports?.desktopSupport?.get() !== 'control') {
			return;
		}
		const viewer: SessionDesktopViewer = this.controlViewer.value = this.createViewer(controlScreen, item, viewerState => {
			if (this.controlViewer.value === viewer) {
				this.onControlState(viewerState);
			}
		}, true);
		void viewer.connect();
	}

	private onControlState(state: SessionDesktopViewerState): void {
		switch (state.kind) {
			case 'connecting':
				return;
			case 'connected': {
				const hadFocus = !!this.container && isAncestorOfActiveElement(this.container);
				this.control = 'active';
				this.setStatus();
				this.updatePresentation();
				// Don't steal focus if the user left the editor while connecting.
				if (hadFocus) {
					this.controlViewer.value?.focus();
				}
				return;
			}
			case 'disconnected':
				this.releaseControl(localize('sessionDesktopEditor.inputEnded', "Desktop input disconnected."));
				return;
			case 'error':
				this.logService.warn(`[SessionDesktopEditor] Couldn't enable desktop input: ${state.reason}${state.detail ? ` (${state.detail})` : ''}`);
				this.releaseControl(getControlErrorStatus(state));
				if (state.reason === 'notForwarded') {
					this.ports?.refresh();
				}
				return;
		}
	}

	private releaseControl(status?: string): void {
		if (!this.control) {
			return;
		}
		const hadFocus = !!this.controlScreen && isAncestorOfActiveElement(this.controlScreen);
		this.control = undefined;
		this.controlItem = undefined;
		this.controlAttempt++;
		this.controlViewer.clear();
		if (this.controlScreen) {
			clearNode(this.controlScreen);
		}
		this.setStatus(status);
		this.updatePresentation();
		// The desktop had focus, so keep it in the editor.
		if (hadFocus) {
			if (this.controlButton?.enabled && !this.controlButton.element.hidden) {
				this.controlButton.focus();
			} else {
				this.container?.focus();
			}
		}
	}

	private updatePresentation(): void {
		const controlling = this.control === 'active';
		const hasDesktop = this.watchConnected || controlling;
		if (this.container && this.container.classList.contains('has-desktop') !== hasDesktop) {
			this.container.classList.toggle('has-desktop', hasDesktop);
			if (this.actionButton) {
				this.actionButton.secondary = hasDesktop;
			}
		}
		if (this.screen) {
			this.screen.hidden = !this.watchConnected || controlling;
		}
		if (this.controlScreen) {
			this.controlScreen.hidden = !controlling;
		}
		const button = this.controlButton;
		if (!button) {
			return;
		}
		const hadFocus = button.hasFocus();
		const label = this.control
			? localize('sessionDesktopEditor.viewOnlyButton', "Return to View Only")
			: localize('sessionDesktopEditor.interact', "Interact with Desktop");
		button.label = label;
		button.setTitle(this.control
			? localize('sessionDesktopEditor.disableInputDescription', "Stop sending your keyboard and mouse input to the desktop")
			: localize('sessionDesktopEditor.enableInputDescription', "Send your keyboard and mouse input to the desktop. The agent can still use it."));
		button.setAriaLabel(label);
		button.element.hidden = !this.control && (!this.watchConnected || this.ports?.desktopSupport?.get() !== 'control');
		this.container?.classList.toggle('has-control-action', !button.element.hidden);
		button.enabled = !button.element.hidden && (!!this.control || this.watchConnected);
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
				this.showMessage(preparingDesktopMessage(), 'forward');
				const result = await ports.forwardPort(SESSION_DESKTOP_PORT);
				// Showing the forwarded port already ended forwarding.
				if (this.ports !== ports || !this.forwarding) {
					return;
				}
				this.forwarding = false;
				if (result.kind === 'failed') {
					this.showMessage(desktopPreparationFailedMessage(), 'forward');
				} else if (result.kind === 'unavailable') {
					this.showMessage(unavailableMessage(), undefined);
				} else {
					this.update(ports, ports.state.get(), ports.desktopSupport?.get());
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
				button.label = localize('sessionDesktopEditor.connectButton', "Connect to Desktop");
				break;
			case 'reconnect':
				button.label = localize('sessionDesktopEditor.reconnect', "Reconnect");
				break;
			case 'refresh':
				button.label = localize('sessionDesktopEditor.tryAgain', "Try Again");
				break;
		}
		button.enabled = !!action && !this.forwarding;
		button.element.hidden = !action;
		// Keep focus in the editor when the button it was on goes away.
		if (hadFocus && (!action || this.forwarding)) {
			this.container?.focus();
		}
	}

	private setStatus(message?: string): void {
		const controlling = this.control === 'active';
		const status = message ?? (controlling ? localize('sessionDesktopEditor.inputOn', "Your input is on. The agent can still use the desktop.") : this.watchStatus);
		this.statusElement?.classList.toggle('mode-status', message === undefined && (controlling || this.watchConnected));
		if (this._status === status) {
			return;
		}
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

		if (this.control === 'active') {
			this.controlViewer.value?.focus();
		} else if (this.actionButton && !this.actionButton.element.hidden && this.actionButton.enabled) {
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

function preparingDesktopMessage(): string {
	return localize('sessionDesktopEditor.preparing', "Getting the desktop ready...");
}

function desktopPreparationFailedMessage(): string {
	return localize('sessionDesktopEditor.prepareFailed', "Couldn't get the desktop ready.");
}

function unavailableMessage(): string {
	return localize('sessionDesktopEditor.noPreview', "Desktop preview isn't available for the current session.");
}

function getViewerStatus(state: SessionDesktopViewerState): string {
	switch (state.kind) {
		case 'connecting':
			return preparingDesktopMessage();
		case 'connected':
			return localize('sessionDesktopEditor.viewOnly', "View only");
		case 'disconnected':
			return localize('sessionDesktopEditor.disconnected', "The desktop disconnected.");
		case 'error':
			switch (state.reason) {
				case 'invalidAddress':
					return localize('sessionDesktopEditor.invalidAddress', "The session's desktop address isn't valid.");
				case 'viewerUnavailable':
					return localize('sessionDesktopEditor.viewerUnavailable', "Couldn't load the desktop viewer. See the log for details.");
				case 'connectionFailed':
					return localize('sessionDesktopEditor.connectionFailed', "Couldn't connect to the desktop.");
				case 'signInRequired':
					return localize('sessionDesktopEditor.signInRequired', "Sign in again to show the desktop.");
				case 'unauthorized':
					return localize('sessionDesktopEditor.unauthorized', "Access to the desktop was denied.");
				case 'notForwarded':
					return localize('sessionDesktopEditor.notForwarded', "The desktop connection is no longer available.");
				case 'notListening':
					return localize('sessionDesktopEditor.notListening', "The session's desktop isn't responding.");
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
		case 'connectionFailed':
		case 'notForwarded':
		case 'notListening':
			return localize('sessionDesktopEditor.enableInputFailed', "Couldn't enable desktop input. Try again.");
		case 'signInRequired':
			return localize('sessionDesktopEditor.input.signInRequired', "Sign in again to interact with the desktop.");
		case 'unauthorized':
			return localize('sessionDesktopEditor.input.unauthorized', "Access to desktop input was denied.");
		case 'unsupported':
			return localize('sessionDesktopEditor.input.unsupported', "Desktop input isn't available in this window.");
		case 'viewerUnavailable':
		case 'credentialsRequired':
		case 'serverVerification':
		case 'securityFailure':
			return getViewerStatus(state);
	}
}
