/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../base/common/event.js';
import { Disposable, DisposableMap, DisposableStore, IDisposable } from '../../../base/common/lifecycle.js';
import { VSBuffer } from '../../../base/common/buffer.js';
import { BrowserViewPresentation, BrowserViewSessionSelector, BrowserViewStorageScope, isBrowserViewStorageScopeShareableWithAgent, IBrowserElementCommentsUpdate, IBrowserElementSelectionOptions, IBrowserViewAudience, IBrowserViewBounds, IBrowserViewState, IBrowserViewDialogResponse, IBrowserViewService, IBrowserViewCaptureScreenshotOptions, IBrowserViewFindInPageOptions, BrowserViewCommandId, IBrowserViewOwner, IBrowserViewInfo, IBrowserViewCreatedEvent, IBrowserViewEditorOpenOptions, IBrowserViewCreateOptions, IBrowserViewCreationContext, IBrowserViewWindowConfiguration, IBrowserDeviceProfile, BrowserViewChangeEvent, BrowserViewEvent, BrowserViewEventMap, serializeBrowserViewInfo, IBrowserViewAccessibilitySnapshot, getBrowserViewSessionNetwork } from '../common/browserView.js';
import { ITunnelProxyInfo } from '../../tunnel/common/tunnelProxy.js';
import { clipboard, Menu, MenuItem } from 'electron';
import { IEnvironmentMainService } from '../../environment/electron-main/environmentMainService.js';
import { createDecorator, IInstantiationService } from '../../instantiation/common/instantiation.js';
import { BrowserView } from './browserView.js';
import { generateUuid } from '../../../base/common/uuid.js';
import { IWindowsMainService } from '../../windows/electron-main/windows.js';
import { BrowserSession } from './browserSession.js';
import { computeRemoteFileAccess } from './browserSessionFiles.js';
import { IApplicationStorageMainService } from '../../storage/electron-main/storageMainService.js';
import { IPermissionCategoryState } from '../common/browserPermissions.js';
import { IntegratedBrowserOpenSource, logBrowserOpen } from '../common/browserViewTelemetry.js';
import { ITelemetryService } from '../../telemetry/common/telemetry.js';
import { localize } from '../../../nls.js';
import { INativeHostMainService } from '../../native/electron-main/nativeHostMainService.js';
import { htmlAttributeEncodeValue } from '../../../base/common/strings.js';
import { BrowserViewInspectElementId } from './browserViewInspector.js';
import { equals } from '../../../base/common/objects.js';
import { URI } from '../../../base/common/uri.js';
import { ILogService } from '../../log/common/log.js';
import { IAgentNetworkFilterService } from '../../networkFilter/common/networkFilterService.js';
import { formatBrowserViewAccessibility } from './browserViewAccessibility.js';
import { ISandboxNetworkRestrictions } from '../../sandbox/common/sandboxSettingsResolutionHelper.js';
import { IConfigurationService } from '../../configuration/common/configuration.js';
import { isMacintosh, isWindows } from '../../../base/common/platform.js';
import { BrowserOsSingleSignOnSettingId, isBrowserViewSsoEligible } from '../common/browserWebSso.js';
import { BrowserWebSso } from './browserWebSso.js';

export const IBrowserViewMainService = createDecorator<IBrowserViewMainService>('browserViewMainService');

export interface IBrowserViewMainService extends IBrowserViewService {
	readonly _serviceBrand: undefined;

	readonly onDidCreateBrowserView: Event<IBrowserViewCreatedEvent>;

	tryGetBrowserView(id: string): BrowserView | undefined;

	/** Create a new target and return it. */
	createTarget(url: string, context: IBrowserViewCreationContext): Promise<BrowserView>;

	/** Validate that a view can be exposed to an agent audience. */
	validateAgentAccess(view: BrowserView): void;

	/** Validate that a storage scope can be exposed to an agent. */
	validateAgentStorageScope(storageScope: BrowserViewStorageScope): void;
}

export class BrowserViewMainService extends Disposable implements IBrowserViewMainService {
	declare readonly _serviceBrand: undefined;

	/**
	 * Check if a webContents belongs to an integrated browser view.
	 * Delegates to {@link BrowserSession.isBrowserViewWebContents}.
	 */
	static isBrowserViewWebContents(contents: Electron.WebContents): boolean {
		return BrowserSession.isBrowserViewWebContents(contents);
	}

	private readonly browserViews = this._register(new DisposableMap<string, BrowserView>());
	private readonly viewEventListeners = this._register(new DisposableMap<string, DisposableStore>());

	/**
	 * Per-window configuration applied to the browser views that window owns.
	 * Entries are dropped when the window is destroyed.
	 */
	private readonly _windowConfigurations = new Map<number, IBrowserViewWindowConfiguration>();
	private readonly _windowCloseSubscriptions = this._register(new DisposableMap<number>());

	private readonly _onDidCreateBrowserView = this._register(new Emitter<IBrowserViewCreatedEvent>());
	readonly onDidCreateBrowserView: Event<IBrowserViewCreatedEvent> = this._onDidCreateBrowserView.event;

	private readonly windowEvents = this._register(new DisposableMap<number, Emitter<BrowserViewEvent>>());

	/** Operating system web sign-in, when the setting enables it at startup on a supported platform. */
	private readonly _webSso: BrowserWebSso | undefined;

	constructor(
		@IEnvironmentMainService private readonly environmentMainService: IEnvironmentMainService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IWindowsMainService private readonly windowsMainService: IWindowsMainService,
		@ITelemetryService private readonly telemetryService: ITelemetryService,
		@INativeHostMainService private readonly nativeHostMainService: INativeHostMainService,
		@IApplicationStorageMainService private readonly applicationStorageMainService: IApplicationStorageMainService,
		@ILogService private readonly logService: ILogService,
		@IAgentNetworkFilterService private readonly agentNetworkFilterService: IAgentNetworkFilterService,
		@IConfigurationService configurationService: IConfigurationService,
	) {
		super();
		this._register(this.agentNetworkFilterService.onDidChange(() => {
			BrowserSession.updateNetworkFiltering();
			this._updateAgentAccess();
		}));
		if ((isWindows || isMacintosh) && configurationService.getValue<boolean>(BrowserOsSingleSignOnSettingId) === true) {
			this._webSso = this._register(this.instantiationService.createInstance(BrowserWebSso));
			this.logService.info(`[BrowserWebSso] Enabled by ${BrowserOsSingleSignOnSettingId}.`);
		}
	}

	async getOrCreateBrowserView(id: string, options: IBrowserViewCreateOptions): Promise<IBrowserViewInfo> {
		if (this.browserViews.has(id)) {
			const view = this.browserViews.get(id)!;
			return this._getViewInfo(view);
		}

		const view = this._createBrowserView(id, options);
		return this._getViewInfo(view);
	}

	tryGetBrowserView(id: string): BrowserView | undefined {
		return this.browserViews.get(id);
	}

	async createTarget(url: string, context: IBrowserViewCreationContext): Promise<BrowserView> {
		return this.openNew(url, context, { preserveFocus: true }, 'cdpCreated');
	}

	private _resolveBrowserSession(id: string, hostWindowId: number, selector: BrowserViewSessionSelector): BrowserSession {
		if (typeof selector === 'string') {
			const browserSession = BrowserSession.get(selector);
			if (browserSession) {
				return browserSession;
			}
			throw new Error(`Browser session ${selector} not found`);
		}

		const hostWindow = this.windowsMainService.getWindowById(hostWindowId);
		if (!hostWindow) {
			throw new Error(`Host window with ID ${hostWindowId} not found`);
		}
		// The window's own workspace storage belongs to the window's own network; other networks use a partition of it.
		if (selector.scope === BrowserViewStorageScope.Workspace && selector.network && selector.affinity === undefined && selector.network.authority !== hostWindow.remoteAuthority) {
			throw new Error(`Workspace storage for network '${selector.network.authority}' requires an affinity`);
		}

		const browserSession = BrowserSession.getOrCreate(
			this.instantiationService,
			id,
			selector,
			this.environmentMainService.workspaceStorageHome,
			hostWindow.openedWorkspace?.id,
			hostWindowId
		);
		// A window's workspace storage can be used with or without its remote's network
		// (e.g. when proxying is toggled), but never by both at once.
		const network = getBrowserViewSessionNetwork(selector);
		if (browserSession.network?.authority !== network?.authority) {
			if ([...this.browserViews.values()].some(view => view.session === browserSession)) {
				throw new Error(localize('browser.closeBeforeNetworkChange', "Close this workspace's open browser tabs, then open the page again to use the new network setting."));
			}
			browserSession.setNetwork(network);
		}
		return browserSession;
	}

	/**
	 * Get a browser view or throw if not found
	 */
	private _getBrowserView(id: string): BrowserView {
		const view = this.browserViews.get(id);
		if (!view) {
			throw new Error(`Browser view ${id} not found`);
		}
		return view;
	}

	private _getViewInfo(view: BrowserView): IBrowserViewInfo {
		return {
			id: view.id,
			host: view.host,
			owner: view.owner,
			presentation: view.presentation,
			associatedResource: view.associatedResource,
			state: view.getState()
		};
	}

	async getBrowserViews(windowId?: number): Promise<IBrowserViewInfo[]> {
		return this.getBrowserViewInfos(windowId);
	}

	private getBrowserViewInfos(windowId?: number): IBrowserViewInfo[] {
		const result: IBrowserViewInfo[] = [];
		for (const [, view] of this.browserViews) {
			if (windowId !== undefined && view.host.windowId !== windowId) {
				continue;
			}
			result.push(this._getViewInfo(view));
		}
		return result;
	}

	onDynamicBrowserViewEvent(windowId: number): Event<BrowserViewEvent> {
		let emitter = this.windowEvents.get(windowId);
		if (!emitter) {
			emitter = new Emitter<BrowserViewEvent>();
			this.windowEvents.set(windowId, emitter);
			this._ensureWindowCloseSubscription(windowId);
		}
		const event = emitter.event;
		return (listener, thisArgs, disposables) => {
			const views = this.getBrowserViewInfos(windowId).map(serializeBrowserViewInfo);
			const subscription = event(listener, thisArgs, disposables);
			listener.call(thisArgs, [{ type: 'snapshot', windowId, views: views.map(([info]) => info) }, views.map(([, screenshot]) => screenshot)]);
			return subscription;
		};
	}

	async getState(id: string): Promise<IBrowserViewState> {
		return this._getBrowserView(id).getState();
	}

	async setAudience(id: string, audience: IBrowserViewAudience, enabled: boolean): Promise<void> {
		const view = this._getBrowserView(id);
		if (enabled && audience.type === 'agent') {
			this.validateAgentAccess(view);
		}
		view.setAudience(audience, enabled);
	}

	validateAgentAccess(view: BrowserView): void {
		this.validateAgentStorageScope(view.session.storageScope);
	}

	validateAgentStorageScope(storageScope: BrowserViewStorageScope): void {
		if (!isBrowserViewStorageScopeShareableWithAgent(storageScope, this.agentNetworkFilterService.isEnabled())) {
			throw new Error('Browser session cannot be exposed to an agent because it does not enforce the current network policy.');
		}
	}

	async destroyBrowserView(id: string): Promise<void> {
		return this.browserViews.deleteAndDispose(id);
	}

	async setOwner(id: string, owner: IBrowserViewOwner): Promise<void> {
		this._getBrowserView(id).setOwner(owner);
	}

	async getAccessibilitySnapshot(id: string, expectedHostWindowId: number): Promise<IBrowserViewAccessibilitySnapshot> {
		const view = this._getBrowserView(id);
		if (view.host.windowId !== expectedHostWindowId) {
			throw new Error('The accessibility snapshot belongs to another workbench window.');
		}
		const tree = await view.debugger.getAccessibilityTree();
		return formatBrowserViewAccessibility(tree.nodes, tree.truncated);
	}

	async layout(id: string, bounds: IBrowserViewBounds): Promise<void> {
		return this._getBrowserView(id).layout(bounds);
	}

	async setVisible(id: string, visible: boolean): Promise<void> {
		return this._getBrowserView(id).setVisible(visible);
	}

	async loadURL(id: string, url: string): Promise<void> {
		return this._getBrowserView(id).loadURL(url);
	}

	async getURL(id: string): Promise<string> {
		return this._getBrowserView(id).getURL();
	}

	async goBack(id: string): Promise<void> {
		return this._getBrowserView(id).goBack();
	}

	async goForward(id: string): Promise<void> {
		return this._getBrowserView(id).goForward();
	}

	async reload(id: string, hard?: boolean): Promise<void> {
		return this._getBrowserView(id).reload(hard);
	}

	async toggleDevTools(id: string): Promise<void> {
		return this._getBrowserView(id).toggleDevTools();
	}

	async canGoBack(id: string): Promise<boolean> {
		return this._getBrowserView(id).canGoBack();
	}

	async canGoForward(id: string): Promise<boolean> {
		return this._getBrowserView(id).canGoForward();
	}

	async captureScreenshot(id: string, options?: IBrowserViewCaptureScreenshotOptions): Promise<VSBuffer> {
		return this._getBrowserView(id).captureScreenshot(options);
	}

	async focus(id: string, force?: boolean): Promise<void> {
		return this._getBrowserView(id).focus(force);
	}

	async findInPage(id: string, text: string, options?: IBrowserViewFindInPageOptions): Promise<void> {
		return this._getBrowserView(id).findInPage(text, options);
	}

	async stopFindInPage(id: string, keepSelection?: boolean): Promise<void> {
		return this._getBrowserView(id).stopFindInPage(keepSelection);
	}

	async getSelectedText(id: string): Promise<string> {
		return this._getBrowserView(id).getSelectedText();
	}

	async clearStorage(id: string): Promise<void> {
		return this._getBrowserView(id).clearStorage();
	}

	async setBrowserZoomIndex(id: string, zoomIndex: number): Promise<void> {
		return this._getBrowserView(id).setBrowserZoomIndex(zoomIndex);
	}

	async setDeviceEmulation(id: string, device: IBrowserDeviceProfile | undefined): Promise<void> {
		return this._getBrowserView(id).emulator.setDevice(device);
	}

	async trustCertificate(id: string, host: string, fingerprint: string): Promise<void> {
		return this._getBrowserView(id).trustCertificate(host, fingerprint);
	}

	async untrustCertificate(id: string, host: string, fingerprint: string): Promise<void> {
		return this._getBrowserView(id).untrustCertificate(host, fingerprint);
	}

	async deleteBrowserHistory(id: string, entryIds?: readonly number[]): Promise<void> {
		this._getBrowserView(id).session.history.delete(entryIds);
	}

	async setPermissions(id: string, origin: string, grants: readonly IPermissionCategoryState[]): Promise<void> {
		this._getBrowserView(id).session.permissions.set(origin, grants);
	}

	async selectDevice(id: string, requestId: string, deviceId: string | null): Promise<void> {
		this._getBrowserView(id).selectDevice(requestId, deviceId);
	}

	async respondToDialog(id: string, requestId: string, response: IBrowserViewDialogResponse): Promise<void> {
		if (!this._getBrowserView(id).dialogs.respond(requestId, response)) {
			throw new Error('The dialog is no longer pending');
		}
	}

	async clearGlobalStorage(): Promise<void> {
		const browserSession = BrowserSession.getOrCreateGlobal(this.instantiationService);
		browserSession.connectStorage(this.applicationStorageMainService);
		await browserSession.clearData();
	}

	async clearWorkspaceStorage(workspaceId: string): Promise<void> {
		await BrowserSession.clearWorkspace(this.instantiationService, workspaceId, this.environmentMainService.workspaceStorageHome, this.applicationStorageMainService);
	}

	async getConsoleLogs(id: string): Promise<string> {
		return this._getBrowserView(id).getConsoleLogs();
	}

	async toggleElementSelection(id: string, enabled?: boolean, options?: IBrowserElementSelectionOptions): Promise<void> {
		return this._getBrowserView(id).inspector.toggleElementSelection(enabled, options);
	}

	async setElementComments(id: string, update: IBrowserElementCommentsUpdate): Promise<void> {
		this._getBrowserView(id).inspector.setElementComments(update);
	}

	async toggleAreaSelection(id: string, enabled?: boolean): Promise<void> {
		return this._getBrowserView(id).inspector.toggleAreaSelection(enabled);
	}

	async updateWindowConfiguration(windowId: number, config: IBrowserViewWindowConfiguration): Promise<void> {
		const oldConfig = this._windowConfigurations.get(windowId);
		const didThemeChange = !equals(oldConfig?.theme, config.theme);
		const didProxyChange = !equals(getProxies(oldConfig), getProxies(config));
		const didUserAgentChange = oldConfig?.userAgent !== config.userAgent;

		this._windowConfigurations.set(windowId, config);
		this._ensureWindowCloseSubscription(windowId);

		for (const [, view] of this.browserViews) {
			if (view.host.windowId === windowId) {
				if (didThemeChange) {
					view.inspector.setTheme(config.theme);
				}
				if (didUserAgentChange) {
					view.emulator.setBaseUserAgent(config.userAgent);
				}
				// A network without a proxy keeps its previous one rather than use the local network.
				const proxyInfo = didProxyChange ? getSessionProxyInfo(view.session, config) : undefined;
				if (proxyInfo) {
					view.session.remote.acquire(view.id, proxyInfo, windowId);
				}
				if (typeof config.maxHistoryEntries === 'number') {
					view.session.history.setMaxEntries(config.maxHistoryEntries);
				}
			}
		}

		this._recomputeFileAccess();
	}

	private _ensureWindowCloseSubscription(windowId: number): void {
		if (this._windowCloseSubscriptions.has(windowId)) {
			return;
		}
		const window = this.windowsMainService.getWindowById(windowId);
		if (!window) {
			return;
		}
		const onWindowGone = Event.any(window.onDidClose, window.onDidDestroy);
		this._windowCloseSubscriptions.set(windowId, Event.once(onWindowGone)(() => {
			this._windowCloseSubscriptions.deleteAndDispose(windowId);
			this.windowEvents.deleteAndDispose(windowId);
			if (this._windowConfigurations.delete(windowId)) {
				this._recomputeFileAccess();
			}
		}));
	}

	private _recomputeFileAccess(): void {
		const configurations = [...this._windowConfigurations.values()];
		const localRoots = new Set(configurations.flatMap(configuration => configuration.trustedLocalFileRoots));
		BrowserSession.setTrustedLocalFileRoots([...localRoots], configurations.some(configuration => configuration.trustAllLocalFiles));
		BrowserSession.setRemoteFileAccess(computeRemoteFileAccess(configurations.map(configuration => configuration.remoteNetworks)));
	}

	/**
	 * Create a browser view backed by the given {@link BrowserSession}.
	 */
	private _createNativeBrowserView(id: string, host: IBrowserViewCreationContext['host'], owner: IBrowserViewOwner, presentation: BrowserViewPresentation, browserSession: BrowserSession, associatedResource?: URI, options?: Electron.WebContentsViewConstructorOptions): BrowserView {
		if (this.browserViews.has(id)) {
			throw new Error(`Browser view with id ${id} already exists`);
		}

		browserSession.connectStorage(this.applicationStorageMainService);
		const windowConfiguration = this._windowConfigurations.get(host.windowId);
		if (typeof windowConfiguration?.maxHistoryEntries === 'number') {
			browserSession.history.setMaxEntries(windowConfiguration.maxHistoryEntries);
		}

		// Hold a ref to the tunnel proxy for as long as this view is alive.
		if (browserSession.network) {
			const proxyInfo = getSessionProxyInfo(browserSession, windowConfiguration);
			if (!proxyInfo) {
				throw new Error(`No proxy is available for browser network '${browserSession.network.authority}'`);
			}
			browserSession.remote.acquire(id, proxyInfo, host.windowId);
		}

		const view = this.instantiationService.createInstance(
			BrowserView,
			id,
			host,
			owner,
			associatedResource,
			browserSession,
			// Child views share their host, owner, and storage, but do not implicitly inherit agent access.
			(childOwner, url, electronOptions, editorOptions) => {
				return this._createBrowserView(generateUuid(), {
					host,
					owner: childOwner,
					session: browserSession.id,
					presentation,
					// Chromium owns navigation for an existing popup; loading again replaces its initial document.
					initialUrl: electronOptions?.webContents ? undefined : url || undefined
				}, editorOptions, electronOptions);
			},
			(v, params) => this.showContextMenu(v, params),
			options
		);
		this.browserViews.set(id, view);
		view.presentation = presentation;
		if (windowConfiguration?.theme) {
			view.inspector.setTheme(windowConfiguration.theme);
		}
		if (windowConfiguration?.userAgent) {
			view.emulator.setBaseUserAgent(windowConfiguration.userAgent);
		}
		let webSsoRegistration: IDisposable | undefined;
		if (this._webSso && !browserSession.network
			&& (browserSession.storageScope === BrowserViewStorageScope.Global || browserSession.storageScope === BrowserViewStorageScope.Workspace)) {
			browserSession.enableOsWebSso(this._webSso);
			webSsoRegistration = this._webSso.registerView(view.webContents.id, () => isBrowserViewSsoEligible(view.owner, browserSession.storageScope));
		}

		Event.once(view.onDidClose)(() => {
			webSsoRegistration?.dispose();
			browserSession.remote.release(id);
			this.browserViews.deleteAndDispose(id);
		});

		return view;
	}

	private _createBrowserView(id: string, options: IBrowserViewCreateOptions, editorOpenRequest?: IBrowserViewEditorOpenOptions, electronOptions?: Electron.WebContentsViewConstructorOptions): BrowserView {
		const hasAgentAccess = options.owner.type === 'agent' || options.initialAudiences?.some(audience => audience.type === 'agent') === true;
		if (options.sandboxNetworkRestrictions && (options.owner.type !== 'agent'
			|| typeof options.session === 'string' || options.session.scope !== BrowserViewStorageScope.Agent
			|| options.session.affinity !== options.owner.sessionId)) {
			throw new Error('Sandboxed browser views must use their owning agent session storage affinity');
		}
		const browserSession = this._resolveBrowserSession(id, options.host.windowId, options.session);
		if (options.sandboxNetworkRestrictions && options.owner.type === 'agent') {
			browserSession.setSandboxNetworkRestrictions(options.owner.sessionId, options.sandboxNetworkRestrictions);
		}
		if (hasAgentAccess) {
			this.validateAgentStorageScope(browserSession.storageScope);
		}
		const view = this._createNativeBrowserView(id, options.host, options.owner, options.presentation ?? BrowserViewPresentation.Listed, browserSession, URI.revive(options.associatedResource), electronOptions);
		if (options.initialAudiences) {
			view.setAudiences(options.initialAudiences);
		}
		this.forwardViewEvents(view);
		const created: IBrowserViewCreatedEvent = {
			info: this._getViewInfo(view),
			initialUrl: options.initialUrl,
			editorOpenRequest
		};
		const [info, screenshot] = serializeBrowserViewInfo(created.info);
		this.windowEvents.get(view.host.windowId)?.fire([{ type: 'created', windowId: view.host.windowId, data: { ...created, info } }, [screenshot]]);
		this._onDidCreateBrowserView.fire(created);
		if (options.initialUrl) {
			void view.loadURL(options.initialUrl).catch(error => {
				this.logService.error(`[BrowserViewMainService] Failed to load initial URL for browser view ${id}`, error);
			});
		}
		if (options.openSource) {
			logBrowserOpen(this.telemetryService, options.openSource);
		}
		return view;
	}

	private forwardViewEvents(view: BrowserView): void {
		const listeners = new DisposableStore();
		this.viewEventListeners.set(view.id, listeners);
		const events: BrowserViewEventMap = {
			onDidNavigate: view.onDidNavigate,
			onDidChangeLoadingState: view.onDidChangeLoadingState,
			onDidChangeFocus: view.onDidChangeFocus,
			onDidChangeVisibility: view.onDidChangeVisibility,
			onDidChangeDevToolsState: view.onDidChangeDevToolsState,
			onDidKeyCommand: view.onDidKeyCommand,
			onDidChangeTitle: view.onDidChangeTitle,
			onDidChangeFavicon: view.onDidChangeFavicon,
			onDidChangeOwner: view.onDidChangeOwner,
			onDidFindInPage: view.onDidFindInPage,
			onDidClose: view.onDidClose,
			onDidSelectElement: view.inspector.onDidSelectElement,
			onDidRemoveElementComment: view.inspector.onDidRemoveElementComment,
			onDidChangeElementSelectionState: view.inspector.onDidChangeElementSelectionState,
			onDidPickArea: view.inspector.onDidPickArea,
			onDidChangeAreaSelectionActive: view.inspector.onDidChangeAreaSelectionActive,
			onDidChangeDeviceEmulation: view.emulator.onDidChange,
			onDidChangeAudiences: view.onDidChangeAudiences,
			onDidRequestPermission: view.onDidRequestPermission,
			onDidChangeDialog: view.onDidChangeDialog,
			onDidChangePermissions: view.onDidChangePermissions,
			onDidRequestOpenExternal: view.onDidRequestOpenExternal,
		};
		const forward = <K extends keyof BrowserViewEventMap>(event: K) => {
			listeners.add(events[event](data => {
				const change: BrowserViewChangeEvent<K> = { type: 'changed', windowId: view.host.windowId, id: view.id, event, data };
				this.windowEvents.get(view.host.windowId)?.fire([change as BrowserViewChangeEvent, []]);
			}));
		};
		for (const event of Object.keys(events) as (keyof BrowserViewEventMap)[]) {
			forward(event);
		}
		listeners.add(Event.once(view.onDidClose)(() => this.viewEventListeners.deleteAndDispose(view.id)));
	}

	private _updateAgentAccess(): void {
		if (!this.agentNetworkFilterService.isEnabled()) {
			return;
		}

		const staleAgentViewIds: string[] = [];
		for (const [, view] of this.browserViews) {
			if (isBrowserViewStorageScopeShareableWithAgent(view.session.storageScope, true)) {
				continue;
			}
			view.setAudience({ type: 'agent' }, false);
			if (view.owner.type === 'agent') {
				staleAgentViewIds.push(view.id);
			}
		}
		for (const viewId of staleAgentViewIds) {
			this.browserViews.deleteAndDispose(viewId);
		}
	}

	async setSessionNetworkRestrictions(sessionId: string, restrictions: ISandboxNetworkRestrictions): Promise<void> {
		for (const [, view] of this.browserViews) {
			if (view.owner.type === 'agent' && view.owner.sessionId === sessionId && view.session.sandboxSessionId === sessionId) {
				view.session.setSandboxNetworkRestrictions(sessionId, restrictions);
			}
		}
	}

	private async openNew(
		url: string,
		context: IBrowserViewCreationContext,
		editorOpenRequest: IBrowserViewEditorOpenOptions | undefined,
		source: IntegratedBrowserOpenSource,
	): Promise<BrowserView> {
		const targetId = generateUuid();
		const view = this._createBrowserView(targetId, { ...context, initialUrl: url || undefined, openSource: source }, editorOpenRequest);
		return view;
	}

	private async showContextMenu(view: BrowserView, params: Electron.ContextMenuParams): Promise<void> {
		const win = view.getElectronWindow();
		if (!win) {
			return;
		}
		const webContents = view.webContents;
		if (webContents.isDestroyed()) {
			return;
		}

		const windowConfiguration = this._windowConfigurations.get(view.host.windowId);
		const inspectTarget = windowConfiguration?.aiFeaturesDisabled
			? undefined
			: params.frame && await view.inspector.getElementHandle(BrowserViewInspectElementId.ContextMenuTarget, params.frame);
		// The lookup may attach the debugger first, so the tab can be closed or hidden by now.
		if (webContents.isDestroyed() || !view.isVisible() || win.isDestroyed() || view.getElectronWindow() !== win) {
			inspectTarget?.dispose();
			return;
		}
		const menu = new Menu();

		if (params.linkURL) {
			menu.append(new MenuItem({
				label: localize('browser.contextMenu.openLinkInNewTab', 'Open Link in New Tab'),
				click: () => {
					void this.openNew(params.linkURL, {
						host: view.host,
						owner: view.owner,
						session: view.session.id,
					}, { preserveFocus: true, background: true }, 'browserLinkBackground');
				}
			}));
			menu.append(new MenuItem({
				label: localize('browser.contextMenu.openLinkInExternalBrowser', 'Open Link in External Browser'),
				click: () => { void this.nativeHostMainService.openExternal(undefined, params.linkURL); }
			}));
			menu.append(new MenuItem({ type: 'separator' }));
			menu.append(new MenuItem({
				label: localize('browser.contextMenu.copyLink', 'Copy Link'),
				click: () => {
					clipboard.write({
						text: params.linkURL,
						html: `<a href="${encodeURI(params.linkURL)}">${htmlAttributeEncodeValue(params.linkText || params.linkURL)}</a>`
					});
				}
			}));
		}

		if (params.hasImageContents && params.srcURL) {
			if (menu.items.length > 0) {
				menu.append(new MenuItem({ type: 'separator' }));
			}
			menu.append(new MenuItem({
				label: localize('browser.contextMenu.openImageInNewTab', 'Open Image in New Tab'),
				click: () => {
					void this.openNew(params.srcURL!, {
						host: view.host,
						owner: view.owner,
						session: view.session.id,
					}, { preserveFocus: true, background: true }, 'browserLinkBackground');
				}
			}));
			menu.append(new MenuItem({
				label: localize('browser.contextMenu.copyImage', 'Copy Image'),
				click: () => { view.webContents.copyImageAt(params.x, params.y); }
			}));
			menu.append(new MenuItem({
				label: localize('browser.contextMenu.copyImageUrl', 'Copy Image URL'),
				click: () => { clipboard.writeText(params.srcURL!); }
			}));
		}

		const spellingSuggestions = params.dictionarySuggestions ?? [];
		const canAddToDictionary = !!params.misspelledWord && webContents.session.isPersistent();
		if (params.misspelledWord && (spellingSuggestions.length > 0 || canAddToDictionary)) {
			if (menu.items.length > 0) {
				menu.append(new MenuItem({ type: 'separator' }));
			}
			for (const suggestion of spellingSuggestions) {
				menu.append(new MenuItem({
					label: suggestion,
					click: () => webContents.replaceMisspelling(suggestion)
				}));
			}
			if (canAddToDictionary) {
				if (spellingSuggestions.length > 0) {
					menu.append(new MenuItem({ type: 'separator' }));
				}
				menu.append(new MenuItem({
					label: localize('browser.contextMenu.addToDictionary', 'Add to Dictionary'),
					click: () => webContents.session.addWordToSpellCheckerDictionary(params.misspelledWord)
				}));
			}
			menu.append(new MenuItem({ type: 'separator' }));
		}

		if (params.isEditable) {
			menu.append(new MenuItem({ role: 'cut', enabled: params.editFlags.canCut }));
			menu.append(new MenuItem({ role: 'copy', enabled: params.editFlags.canCopy }));
			menu.append(new MenuItem({ role: 'paste', enabled: params.editFlags.canPaste }));
			menu.append(new MenuItem({ role: 'pasteAndMatchStyle', enabled: params.editFlags.canPaste }));
			menu.append(new MenuItem({ role: 'selectAll', enabled: params.editFlags.canSelectAll }));
		} else if (params.selectionText) {
			menu.append(new MenuItem({ role: 'copy' }));
		}

		// Add navigation items as defaults
		if (menu.items.length === 0) {
			if (webContents.navigationHistory.canGoBack()) {
				menu.append(new MenuItem({
					label: localize('browser.contextMenu.back', 'Back'),
					accelerator: windowConfiguration?.keybindings[BrowserViewCommandId.GoBack],
					click: () => webContents.navigationHistory.goBack()
				}));
			}
			if (webContents.navigationHistory.canGoForward()) {
				menu.append(new MenuItem({
					label: localize('browser.contextMenu.forward', 'Forward'),
					accelerator: windowConfiguration?.keybindings[BrowserViewCommandId.GoForward],
					click: () => webContents.navigationHistory.goForward()
				}));
			}
			menu.append(new MenuItem({
				label: localize('browser.contextMenu.reload', 'Reload'),
				accelerator: windowConfiguration?.keybindings[BrowserViewCommandId.Reload],
				click: () => webContents.reload()
			}));
		}

		if (inspectTarget) {
			menu.append(new MenuItem({ type: 'separator' }));
			menu.append(new MenuItem({
				label: localize('browser.contextMenu.addElementToChat', 'Add Element to Chat'),
				click: () => inspectTarget.addToChat()
			}));
			menu.append(new MenuItem({
				label: localize('browser.contextMenu.addComment', 'Add Comment...'),
				click: () => inspectTarget.addComment()
			}));
			void inspectTarget.highlight().catch(() => { });
			menu.on('menu-will-close', () => inspectTarget.dispose());
		}

		menu.append(new MenuItem({ type: 'separator' }));
		menu.append(new MenuItem({
			label: localize('browser.contextMenu.inspect', 'Inspect'),
			click: () => webContents.inspectElement(params.x, params.y)
		}));

		const viewBounds = view.getWebContentsView().getBounds();
		menu.popup({
			window: win,
			x: viewBounds.x + params.x,
			y: viewBounds.y + params.y,
			sourceType: params.menuSourceType
		});
	}
}

/** The proxy of a session's remote network, if it has one. */
function getSessionProxyInfo(browserSession: BrowserSession, config: IBrowserViewWindowConfiguration | undefined): ITunnelProxyInfo | undefined {
	return browserSession.network ? config?.remoteNetworks?.[browserSession.network.authority]?.proxy : undefined;
}

function getProxies(config: IBrowserViewWindowConfiguration | undefined): { [authority: string]: ITunnelProxyInfo } {
	return Object.fromEntries(Object.entries(config?.remoteNetworks ?? {}).map(([authority, network]) => [authority, network.proxy]));
}
