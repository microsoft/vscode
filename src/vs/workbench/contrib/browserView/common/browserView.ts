/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { isWindows } from '../../../../base/common/platform.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { structuralEquals } from '../../../../base/common/equals.js';
import { Disposable, DisposableStore, IDisposable, IReference } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { Schemas } from '../../../../base/common/network.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { CDPEvent, CDPRequest, CDPResponse } from '../../../../platform/browserView/common/cdp/types.js';
import { ITunnelProxyInfo } from '../../../../platform/tunnel/common/tunnelProxy.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { localize } from '../../../../nls.js';
import { ISandboxNetworkRestrictions } from '../../../../platform/sandbox/common/sandboxSettingsResolutionHelper.js';
import {
	BrowserHistoryStore,
	ISerializedBrowserFaviconsSnapshot,
	ISerializedBrowserHistoryEntriesSnapshot,
} from '../../../../platform/browserView/common/browserHistory.js';
import {
	BrowserPermissionStore,
	IPermissionCategoryState,
} from '../../../../platform/browserView/common/browserPermissions.js';
import type { BrowserEditorInput, IBrowserEditorInputData } from './browserEditorInput.js';
import type { PreferredGroup } from '../../../services/editor/common/editorService.js';
import {
	IBrowserViewBounds,
	IBrowserViewNavigationEvent,
	IBrowserViewLoadingEvent,
	IBrowserViewLoadError,
	IBrowserViewFocusEvent,
	IBrowserViewKeyDownEvent,
	IBrowserViewTitleChangeEvent,
	IBrowserViewFaviconChangeEvent,
	IBrowserViewDevToolsStateEvent,
	IBrowserViewService,
	BrowserViewEventData,
	BrowserViewStorageScope,
	isInMemoryStorageScope,
	IBrowserViewCaptureScreenshotOptions,
	IBrowserViewFindInPageOptions,
	IBrowserViewFindInPageResult,
	IBrowserViewVisibilityEvent,
	IBrowserViewCertificateError,
	IElementData,
	IBrowserElementCommentsUpdate,
	IBrowserElementSelectionOptions,
	IBrowserViewOwner,
	IBrowserViewEditorOpenOptions,
	BrowserViewSessionSelector,
	IBrowserViewAudience,
	IBrowserViewRect,
	browserZoomDefaultIndex,
	browserZoomFactors,
	IBrowserViewState,
	IBrowserDeviceProfile,
	BrowserViewColorScheme,
	IBrowserViewColorScheme,
	IBrowserViewPermissionRequestEvent,
	IBrowserElementSelectionState,
	isBrowserViewStorageScopeShareableWithAgent,
	IBrowserViewHost,
	IBrowserViewAccessibilitySnapshot,
	IBrowserViewNetwork,
	IBrowserViewNetworkFileSystem,
	IBrowserViewSessionOptions,
	getBrowserViewSessionNetwork,
	BROWSER_REMOTE_FILE_SCHEMES,
	IBrowserViewDialog,
	IBrowserViewDialogResponse,
} from '../../../../platform/browserView/common/browserView.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { isLocalhostAuthority } from '../../../../platform/url/common/trustedDomains.js';
import { IAgentNetworkFilterService } from '../../../../platform/networkFilter/common/networkFilterService.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IBrowserZoomService } from './browserZoomService.js';
import type { IntegratedBrowserOpenSource } from '../../../../platform/browserView/common/browserViewTelemetry.js';

export function displayOrigin(origin: string): string {
	try {
		return new URL(origin).host || origin;
	} catch {
		return origin;
	}
}

export const enum BrowserViewSharingState {
	/** Tools are available and the page is shared with the agent. */
	Shared = 'shared',
	/** Tools are available but the page is not shared. */
	Available = 'available',
	/** The current page cannot be shared because its URL is blocked by network policy. */
	BlockedByNetworkPolicy = 'blockedByNetworkPolicy',
	/** Browser tools are disabled — sharing is not possible. */
	Unavailable = 'unavailable',
}

/**
 * Normalizes a URL for browser navigation: adds the default scheme when missing, and for `file:` URLs
 * decodes a percent-encoded Windows drive-letter colon (`file:///c%3A/x.html` becomes `file:///c:/x.html`)
 * because external shells cannot resolve the encoded form. All other escapes are preserved. The drive-letter
 * rewrite only applies on Windows, where `/c:/` is a drive; elsewhere it is an ordinary directory name.
 */
export function normalizeBrowserViewUrl(url: string, windows = isWindows): string {
	// Prepend http:// for bare localhost authorities (e.g. "localhost:3000").
	if (/^localhost(:|\/|$)/i.test(url)) {
		url = 'http://' + url;
	} else if (!URL.parse(url)?.protocol) {
		// No scheme — default to http://; sites typically upgrade to https://.
		url = 'http://' + url;
	}

	if (windows && /^file:/i.test(url)) {
		url = url.replace(/^(file:\/\/[^/]*\/[a-zA-Z])%3A/i, '$1:');
	}

	return url;
}

/** Whether a browser URL belongs to the same destination host as the target URL. */
export function browserViewUrlMatches(candidateUrl: string | undefined, targetUrl: string, includeBlank = false): boolean {
	const target = URL.parse(targetUrl);
	if (!target || (target.protocol !== 'file:' && !target.host)) {
		return false;
	}
	if (includeBlank && (!candidateUrl || candidateUrl === 'about:blank')) {
		return true;
	}

	const candidate = URL.parse(candidateUrl ?? '');
	return candidate?.host === target.host ||
		(target.protocol === 'file:' && candidate?.protocol === 'file:') ||
		!!(candidate?.host && target.host && (
			candidate.host.endsWith('.' + target.host) ||
			target.host.endsWith('.' + candidate.host)
		));
}

/**
 * The browser views owned by any of `ownerIds`, most recently opened first —
 * the order the chat pills list them in.
 */
export function getAgentBrowserViewsNewestFirst(
	browserViewService: Pick<IBrowserViewWorkbenchService, 'getKnownBrowserViews'>,
	ownerIds: ReadonlySet<string>,
): BrowserEditorInput[] {
	const views: BrowserEditorInput[] = [];
	for (const input of browserViewService.getKnownBrowserViews().values()) {
		const ownerId = input.model?.owner.type === 'agent' ? input.model.owner.sessionId : undefined;
		if (ownerId && ownerIds.has(ownerId)) {
			views.push(input);
		}
	}
	return views.reverse();
}

/** Extracts the host from a URL string for zoom tracking purposes. */
function parseZoomHost(url: string): string | undefined {
	const parsed = URL.parse(url);
	if (!parsed?.host || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
		return undefined;
	}
	return parsed.host;
}

function parseHistorySnapshot<T>(raw: string | undefined): T | undefined {
	if (!raw) {
		return undefined;
	}
	try {
		const parsed = JSON.parse(raw) as T;
		if (!parsed || typeof parsed !== 'object') {
			return undefined;
		}
		return parsed;
	} catch {
		return undefined;
	}
}

type IntegratedBrowserNavigationEvent = {
	navigationType: 'urlInput' | 'searchInput' | 'goBack' | 'goForward' | 'reload';
	isLocalhost: boolean;
};

/**
 * To be used in telemetry. This is the  source for an address-bar-initiated navigation:
 * whether the user typed a URL or ran a web search. Defaults to `'urlInput'` when omitted.
 */
export type BrowserNavigationSource = 'urlInput' | 'searchInput';

/**
 * Options for a navigation initiated via {@link IBrowserViewModel.loadURL}
 * (and {@link BrowserEditorInput.navigate}).
 */
export interface INavigateOptions {
	/**
	 * Source of the navigation, for telemetry purposes. Defaults to `'urlInput'` when omitted.
	 */
	readonly source?: BrowserNavigationSource;
}

type IntegratedBrowserNavigationClassification = {
	navigationType: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'How the navigation was triggered' };
	isLocalhost: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the URL is a localhost address' };
	owner: 'kycutler';
	comment: 'Tracks navigation patterns in integrated browser';
};


type IntegratedBrowserShareWithAgentEvent = {
	shared: boolean;
	dontAskAgain: boolean;
};

type IntegratedBrowserShareWithAgentClassification = {
	shared: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the content was shared with the agent' };
	dontAskAgain: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the user chose to not be asked again' };
	owner: 'kycutler';
	comment: 'Tracks user choices around sharing browser content with agents';
};

type IntegratedBrowserAddElementToChatStartEvent = {};

type IntegratedBrowserAddElementToChatStartClassification = {
	owner: 'jruales';
	comment: 'The user initiated an Add Element to Chat action in Integrated Browser.';
};

/**
 * The requested session; an omitted scope uses configured storage, and an omitted network means local.
 * Saved tabs retain this request even when current restrictions require a different session.
 */
export type IBrowserViewSessionRequest = IBrowserViewSessionOptions | {
	readonly scope?: undefined;
	readonly affinity?: string;
	readonly network?: IBrowserViewNetwork;
};

/** Local file resources in a remote context need an isolated session on the local network. */
export function getLocalFileBrowserViewSession(resource: URI | undefined, network: IBrowserViewNetwork | undefined): IBrowserViewSessionOptions | undefined {
	return resource?.scheme === Schemas.file && network ? { scope: BrowserViewStorageScope.Ephemeral } : undefined;
}

/** View state carried in editor options and saved with browser tabs. */
export interface IBrowserEditorViewState {
	readonly url?: string;
	readonly title?: string;
	readonly favicon?: string;
	/** The session the view was opened for. When absent, it is resolved when the view is created. */
	readonly session?: IBrowserViewSessionRequest;
	/** Set when the default localhost link opener opens a tab. Never saved. */
	readonly isDefaultLinkOpen?: boolean;
}

export const IBrowserViewWorkbenchService = createDecorator<IBrowserViewWorkbenchService>('browserViewWorkbenchService');

/** The editor that renders a page in the Integrated Browser. */
export const BrowserViewEditorId = 'workbench.editor.browser';

/**
 * A filter that contextually restricts the browser views returned by
 * {@link IBrowserViewWorkbenchService.getContextualBrowserViews}.
 */
export interface IBrowserViewContextualFilter {
	/**
	 * Returns `true` if the given browser view should be part of the
	 * contextual set.
	 */
	include(input: BrowserEditorInput, context: IBrowserViewFilterContext): boolean;

	/**
	 * Optional event that fires when the result of {@link include} may have
	 * changed for one or more views (e.g. the active session changed).
	 */
	readonly onDidChange?: Event<void>;
}

export interface IBrowserViewFilterContext {
	/** Restrict visibility to browser storage isolated for this agent session. */
	sandboxSessionId?: string;
	/**
	 * The session *resource* URI string (`session.resource.toString()`) of the
	 * relevant session, if any. This is the same value stored in
	 * an agent {@link IBrowserViewOwner} — not the composite
	 * `ISession.sessionId` (`providerId:resource`).
	 */
	activeSessionId?: string;
}

/**
 * A handler that decides whether an editor should be opened for a newly
 * created browser view. Registered via
 * {@link IBrowserViewWorkbenchService.registerOpenHandler}.
 */
export interface IBrowserViewOpenHandler {
	/**
	 * Called before an editor is opened for a newly created browser view.
	 * Return `false` to prevent the editor from being opened. A view is opened
	 * only when every registered handler allows it.
	 */
	shouldOpenEditor(input: BrowserEditorInput, owner: IBrowserViewOwner, editorOptions: IBrowserViewEditorOpenOptions): boolean;
}

/** Resource schemes of HTML files that can be opened in the integrated browser. */
export const BROWSER_FILE_SCHEMES: readonly string[] = [Schemas.file, ...BROWSER_REMOTE_FILE_SCHEMES];

/** Whether browser views may use remote networks (see {@link IBrowserViewNetworkResolver}). */
export const BrowserRemoteProxyEnabledSettingId = 'workbench.browser.enableRemoteProxy';

/** Whether the page is dimmed while something overlaps it (the screenshot swap happens regardless). */
export const BrowserDimOverlaySettingId = 'workbench.browser.dimOnOverlay';

/**
 * Resolves the opening network and optional workspace storage partition,
 * for windows whose views can belong to different networks (the Agents
 * window, whose sessions can run on remote agent hosts).
 * Without a resolver, views use the window's network and storage.
 */
export interface IBrowserViewNetworkResolver {
	/**
	 * Called synchronously when a browser view is created, before any
	 * asynchronous work, so the network reflects the context the view was
	 * opened from. Returns `undefined` for the local network, or `null` when
	 * the owner is unknown (e.g. its session is gone): tabs then use the local
	 * network, while embedded views, which require their owner's network, fail.
	 */
	resolveNetwork(owner: IBrowserViewOwner): IBrowserViewNetwork | null | undefined;
	/**
	 * Selects shared workspace storage on another network (e.g. by agent host
	 * and folder roots), or in-memory storage when absent.
	 * Called synchronously alongside {@link resolveNetwork}.
	 */
	resolveStorageAffinity?(owner: IBrowserViewOwner): string | undefined;
	/** Trusted folders on the file systems of the networks this resolver resolves views to, which tabs of any session may load files from. */
	getTrustedFileRoots?(): readonly URI[];
	/**
	 * Whether the file system of a network distinguishes paths by case, or `undefined` if unknown.
	 * Only asked for networks that are not the window's own remote.
	 */
	isPathCaseSensitive?(network: IBrowserViewNetwork): boolean | undefined;
	/** Fires when what tabs may read from the networks' file systems may have changed: {@link getTrustedFileRoots} or {@link isPathCaseSensitive}. */
	readonly onDidChangeFileAccess?: Event<void>;
	/** The status of a network this resolver resolves views to. */
	getNetworkStatus(network: IBrowserViewNetwork): IBrowserViewNetworkStatus;
	/** Fires when the status of any network may have changed. */
	readonly onDidChangeNetworkStatus: Event<void>;
}

/** The status of a remote network, as reported by its {@link IBrowserViewNetworkResolver}. */
export interface IBrowserViewNetworkStatus {
	/** The display name of the network's host. */
	readonly label: string;
	/** Whether the network's host is connected. Pages on it wait for it to reconnect. */
	readonly connected: boolean;
	/**
	 * Whether the network's host can proxy browsers, or `undefined` while
	 * unknown (e.g. still connecting). Views opened for a network whose host
	 * cannot proxy browsers use the local network instead.
	 */
	readonly proxySupported: boolean | undefined;
}

/**
 * Starts the proxies browser views use for their remote networks. Provided by
 * the window's local extension host, which runs the proxy servers.
 */
export interface IBrowserViewNetworkProxyProvider {
	acquire(authority: string): Promise<ITunnelProxyInfo>;
	release(authority: string): void;
}

export interface IBrowserViewWorkbenchCreateOptions {
	readonly sandboxNetworkRestrictions?: ISandboxNetworkRestrictions;
	readonly owner: IBrowserViewOwner;
	readonly session: BrowserViewSessionSelector;
	readonly initialAudiences?: readonly IBrowserViewAudience[];
	readonly initialUrl?: string;
	readonly associatedResource?: URI;
	readonly openSource?: IntegratedBrowserOpenSource;
	/** Overrides the window's default color scheme for the new view. */
	readonly colorScheme?: BrowserViewColorScheme;
}

/**
 * Workbench-level service for browser views that provides model-based access to browser views.
 * This service manages browser view models that proxy to the main process browser view service.
 */
export interface IBrowserViewWorkbenchService {
	readonly _serviceBrand: undefined;

	/**
	 * The remote network a new view opened by `owner` would load pages
	 * through, assuming default storage, or `undefined` for the local network.
	 * An existing view's network is its model's {@link IBrowserViewModel.network}.
	 */
	resolveNetwork(owner: IBrowserViewOwner): IBrowserViewNetwork | undefined;

	/**
	 * The file system behind a remote network: the scheme of the URIs that read it (`vscode-remote` for the window's own remote,
	 * otherwise the agent host scheme), and whether it distinguishes paths by case (strict if unknown).
	 */
	getNetworkFileSystem(network: IBrowserViewNetwork): IBrowserViewNetworkFileSystem;

	/**
	 * Hold a network's proxy until the returned reference is disposed, so
	 * pages created on that network outside the workbench (e.g. by automation)
	 * always have one. The reference's object is the network those pages
	 * should use: `undefined` when the network's host cannot proxy browsers,
	 * so they use the local network. Throws for a network the window cannot
	 * reach at all. A proxy that fails to start is logged, not thrown: those
	 * pages then fail to load rather than use the local network, and the hold
	 * still restarts it when a new proxy provider is registered.
	 */
	acquireNetwork(network: IBrowserViewNetwork): Promise<IReference<IBrowserViewNetwork | undefined>>;

	/** The status of a remote network: the window's own remote, or one reported by the network resolver. */
	getNetworkStatus(network: IBrowserViewNetwork): IBrowserViewNetworkStatus;

	/** Fires when the status of any network may have changed. */
	readonly onDidChangeNetworkStatus: Event<void>;

	/**
	 * Register the resolver that picks the network of new browser views.
	 * At most one resolver can be registered.
	 */
	registerNetworkResolver(resolver: IBrowserViewNetworkResolver): IDisposable;

	/**
	 * Register the provider of network proxies. The latest registration wins;
	 * proxies in use are re-acquired from a newly registered provider.
	 */
	registerNetworkProxyProvider(provider: IBrowserViewNetworkProxyProvider): IDisposable;

	/**
	 * Fires when the set of known browser views changes, or a model is created for an existing input.
	 */
	readonly onDidChangeBrowserViews: Event<void>;

	/**
	 * Whether sharing browser pages with the agent is currently available
	 * (chat enabled, agent mode enabled, browser tools setting enabled, etc.).
	 */
	readonly isSharingAvailable: boolean;

	/**
	 * Fires when {@link isSharingAvailable} changes.
	 */
	readonly onDidChangeSharingAvailable: Event<boolean>;

	/**
	 * Get all known browser views, keyed by id and iterated in the order they
	 * were opened. A view is registered when its open is requested, so this
	 * order is independent of how quickly each page then loads.
	 */
	getKnownBrowserViews(): Map<string, BrowserEditorInput>;

	/**
	 * Register a contextual filter that restricts which browser views are
	 * returned by {@link getContextualBrowserViews}. A view is part of the
	 * contextual set only when every registered filter includes it.
	 */
	registerContextualFilter(filter: IBrowserViewContextualFilter): IDisposable;

	/**
	 * Get the browser views that pass all registered contextual filters. When
	 * no filters are registered this is equivalent to {@link getKnownBrowserViews}.
	 *
	 * @param context The filter context to use (or inferred if not provided)
	 */
	getContextualBrowserViews(context?: IBrowserViewFilterContext): Map<string, BrowserEditorInput>;

	/**
	 * Resolve the preferred editor group for opening an integrated browser
	 * editor. Honors the `workbench.browser.newTabPlacement` setting, routing new
	 * tabs into a dedicated (locked) side group or auxiliary window when
	 * configured. When the workbench forces editors into a modal part
	 * (`workbench.editor.useModal: 'all'`), browser opens that target the active
	 * group (or leave it unspecified) are
	 * redirected to the main editor area so the browser docks instead of opening
	 * as a modal overlay. Explicit placements (side group, auxiliary window, a
	 * specific group) are left untouched.
	 *
	 * @param sourceWindowId The window the open was requested from, such as a link
	 * in a page of that window: without an explicit or configured placement, the
	 * browser opens in that window's active group rather than in the one of the
	 * window that appears to have focus.
	 */
	getPreferredGroup(preferredGroup?: PreferredGroup, sourceWindowId?: number): Promise<PreferredGroup | undefined>;

	/**
	 * Register a handler that decides whether an editor should be opened for a
	 * newly created browser view. The editor is opened only when every
	 * registered handler allows it.
	 */
	registerOpenHandler(handler: IBrowserViewOpenHandler): IDisposable;

	/** Creates and resolves a browser view, optionally requesting editor presentation. */
	createBrowserView(options: IBrowserViewWorkbenchCreateOptions, editorOpenOptions?: IBrowserViewEditorOpenOptions): Promise<BrowserEditorInput>;

	/**
	 * Creates an unlisted user-owned ephemeral view for embedding outside the browser editor.
	 * When `networkOwner` is given, the view uses the network resolved for that owner, and
	 * fails rather than load from the local network when it cannot use that network.
	 * `onCreated` attaches its host before navigation, so load-time dialogs can be presented.
	 */
	createExternalBrowserView(initialUrl: string, openSource?: IntegratedBrowserOpenSource, networkOwner?: IBrowserViewOwner, onCreated?: (model: IBrowserViewModel) => void, colorScheme?: BrowserViewColorScheme): Promise<IBrowserViewModel>;

	/**
	 * Get an existing browser view for the given ID, or create a new one if it doesn't exist.
	 * The underlying browser view is not created until the editor is opened or the model is resolved.
	 */
	getOrCreateLazy(data: IBrowserEditorInputData): BrowserEditorInput;

	/**
	 * Clear all storage data for the global browser session
	 */
	clearGlobalStorage(): Promise<void>;

	/**
	 * Clear all storage data for the current workspace browser session
	 */
	clearWorkspaceStorage(): Promise<void>;
}

export const IBrowserViewCDPService = createDecorator<IBrowserViewCDPService>('browserViewCDPService');

/**
 * Workbench-level service for managing CDP (Chrome DevTools Protocol) sessions
 * against browser views. Handles group lifecycle and window ID resolution.
 */
export interface IBrowserViewCDPService {
	readonly _serviceBrand: undefined;

	/**
	 * Create a new CDP group for a browser view.
	 * The window ID is resolved from the editor group containing the browser.
	 * @param browserId The browser view identifier.
	 * @param network The browser's remote network; targets created through the group use it.
	 * @returns The ID of the newly created group.
	 */
	createSessionGroup(browserId: string, network: IBrowserViewNetwork | undefined): Promise<string>;

	/** Destroy a CDP group. */
	destroySessionGroup(groupId: string): Promise<void>;

	/** Send a CDP message to a group. */
	sendCDPMessage(groupId: string, message: CDPRequest): Promise<void>;

	/** Fires when a CDP message is received. */
	onCDPMessage(groupId: string): Event<CDPResponse | CDPEvent>;

	/** Fires when a CDP group is destroyed. */
	onDidDestroy(groupId: string): Event<void>;
}


/**
 * A browser view model that represents a single browser view instance in the workbench.
 * This model proxies calls to the main process browser view service using its unique ID.
 */
export interface IBrowserViewModel extends IDisposable {
	readonly sandboxSessionId: string | undefined;
	readonly id: string;
	readonly host: IBrowserViewHost;
	readonly owner: IBrowserViewOwner;
	readonly associatedResource: URI | undefined;
	readonly url: string;
	readonly title: string;
	readonly favicon: string | undefined;
	readonly screenshot: VSBuffer | undefined;
	readonly loading: boolean;
	readonly focused: boolean;
	readonly visible: boolean;
	readonly canGoBack: boolean;
	readonly isDevToolsOpen: boolean;
	readonly canGoForward: boolean;
	readonly error: IBrowserViewLoadError | undefined;
	readonly certificateError: IBrowserViewCertificateError | undefined;
	readonly storageScope: BrowserViewStorageScope;
	readonly history: BrowserHistoryStore;
	readonly permissions: BrowserPermissionStore;
	readonly pendingDialog: IBrowserViewDialog | undefined;
	readonly sharingState: BrowserViewSharingState;
	readonly isDirectlyShareable: boolean;
	/** The remote network the view's storage is bound to, or `undefined` for the local network. */
	readonly network: IBrowserViewNetwork | undefined;
	readonly zoomFactor: number;
	readonly canZoomIn: boolean;
	readonly canZoomOut: boolean;
	readonly elementSelectionState: IBrowserElementSelectionState;
	readonly isAreaSelectionActive: boolean;
	readonly device: IBrowserDeviceProfile | undefined;
	readonly colorScheme: IBrowserViewColorScheme;

	readonly onDidChangeSharingState: Event<BrowserViewSharingState>;
	readonly onDidChangeZoom: Event<void>;
	readonly onWillNavigate: Event<string>;
	readonly onDidNavigate: Event<IBrowserViewNavigationEvent>;
	readonly onDidChangeLoadingState: Event<IBrowserViewLoadingEvent>;
	readonly onDidChangeFocus: Event<IBrowserViewFocusEvent>;
	readonly onDidChangeDevToolsState: Event<IBrowserViewDevToolsStateEvent>;
	readonly onDidKeyCommand: Event<IBrowserViewKeyDownEvent>;
	readonly onDidChangeTitle: Event<IBrowserViewTitleChangeEvent>;
	readonly onDidChangeFavicon: Event<IBrowserViewFaviconChangeEvent>;
	readonly onDidChangeOwner: Event<IBrowserViewOwner>;
	readonly onDidFindInPage: Event<IBrowserViewFindInPageResult>;
	readonly onDidChangeVisibility: Event<IBrowserViewVisibilityEvent>;
	readonly onDidClose: Event<void>;
	readonly onWillDispose: Event<void>;
	readonly onDidSelectElement: Event<IElementData>;
	readonly onDidRemoveElementComment: Event<string>;
	readonly onDidChangeElementSelectionState: Event<IBrowserElementSelectionState>;
	readonly onDidPickArea: Event<IBrowserViewRect | undefined>;
	readonly onDidChangeAreaSelectionActive: Event<boolean>;
	readonly onDidChangeDevice: Event<IBrowserDeviceProfile | undefined>;
	readonly onDidChangeColorScheme: Event<IBrowserViewColorScheme>;
	readonly onDidRequestPermission: Event<IBrowserViewPermissionRequestEvent>;
	readonly onDidChangeDialog: Event<IBrowserViewDialog | undefined>;
	readonly onDidRequestOpenExternal: Event<string>;

	layout(bounds: IBrowserViewBounds): Promise<void>;
	setVisible(visible: boolean): Promise<void>;
	loadURL(url: string, options?: INavigateOptions): Promise<void>;
	goBack(): Promise<void>;
	goForward(): Promise<void>;
	reload(hard?: boolean): Promise<void>;
	toggleDevTools(): Promise<void>;
	captureScreenshot(options?: IBrowserViewCaptureScreenshotOptions): Promise<VSBuffer>;
	getAccessibilitySnapshot(): Promise<IBrowserViewAccessibilitySnapshot>;
	focus(force?: boolean): Promise<void>;
	findInPage(text: string, options?: IBrowserViewFindInPageOptions): Promise<void>;
	stopFindInPage(keepSelection?: boolean): Promise<void>;
	getSelectedText(): Promise<string>;
	clearStorage(): Promise<void>;
	setOwner(owner: IBrowserViewOwner): Promise<void>;
	setSharedWithAgent(shared: boolean): Promise<IBrowserViewModel | undefined>;
	trustCertificate(host: string, fingerprint: string): Promise<void>;
	untrustCertificate(host: string, fingerprint: string): Promise<void>;
	deleteHistory(entryIds?: readonly number[]): Promise<void>;
	setPermissions(origin: string, grants: readonly IPermissionCategoryState[]): Promise<void>;
	selectDevice(requestId: string, deviceId: string | null): Promise<void>;
	respondToDialog(requestId: string, response: IBrowserViewDialogResponse): Promise<void>;
	zoomIn(): Promise<void>;
	zoomOut(): Promise<void>;
	resetZoom(): Promise<void>;
	getConsoleLogs(): Promise<string>;
	toggleElementSelection(enabled?: boolean, options?: IBrowserElementSelectionOptions): Promise<void>;
	setElementComments(update: IBrowserElementCommentsUpdate): Promise<void>;
	toggleAreaSelection(enabled?: boolean): Promise<void>;
	setDevice(device: IBrowserDeviceProfile | undefined): Promise<void>;
	setColorScheme(scheme: BrowserViewColorScheme | undefined): Promise<void>;
}

export type BrowserViewEventEmitters = { [K in keyof BrowserViewEventData]: Emitter<BrowserViewEventData[K]> };

export function createBrowserViewEventEmitters(store: DisposableStore): BrowserViewEventEmitters {
	return {
		onDidChangeAreaSelectionActive: store.add(new Emitter<BrowserViewEventData['onDidChangeAreaSelectionActive']>()),
		onDidChangeAudiences: store.add(new Emitter<BrowserViewEventData['onDidChangeAudiences']>()),
		onDidChangeColorScheme: store.add(new Emitter<BrowserViewEventData['onDidChangeColorScheme']>()),
		onDidChangeDeviceEmulation: store.add(new Emitter<BrowserViewEventData['onDidChangeDeviceEmulation']>()),
		onDidChangeDevToolsState: store.add(new Emitter<BrowserViewEventData['onDidChangeDevToolsState']>()),
		onDidChangeElementSelectionState: store.add(new Emitter<BrowserViewEventData['onDidChangeElementSelectionState']>()),
		onDidChangeFavicon: store.add(new Emitter<BrowserViewEventData['onDidChangeFavicon']>()),
		onDidChangeFocus: store.add(new Emitter<BrowserViewEventData['onDidChangeFocus']>()),
		onDidChangeLoadingState: store.add(new Emitter<BrowserViewEventData['onDidChangeLoadingState']>()),
		onDidChangeOwner: store.add(new Emitter<BrowserViewEventData['onDidChangeOwner']>()),
		onDidChangePermissions: store.add(new Emitter<BrowserViewEventData['onDidChangePermissions']>()),
		onDidChangeTitle: store.add(new Emitter<BrowserViewEventData['onDidChangeTitle']>()),
		onDidChangeVisibility: store.add(new Emitter<BrowserViewEventData['onDidChangeVisibility']>()),
		onDidClose: store.add(new Emitter<BrowserViewEventData['onDidClose']>()),
		onDidFindInPage: store.add(new Emitter<BrowserViewEventData['onDidFindInPage']>()),
		onDidKeyCommand: store.add(new Emitter<BrowserViewEventData['onDidKeyCommand']>()),
		onDidNavigate: store.add(new Emitter<BrowserViewEventData['onDidNavigate']>()),
		onDidPickArea: store.add(new Emitter<BrowserViewEventData['onDidPickArea']>()),
		onDidRemoveElementComment: store.add(new Emitter<BrowserViewEventData['onDidRemoveElementComment']>()),
		onDidRequestPermission: store.add(new Emitter<BrowserViewEventData['onDidRequestPermission']>()),
		onDidChangeDialog: store.add(new Emitter<IBrowserViewDialog | undefined>()),
		onDidRequestOpenExternal: store.add(new Emitter<BrowserViewEventData['onDidRequestOpenExternal']>()),
		onDidSelectElement: store.add(new Emitter<BrowserViewEventData['onDidSelectElement']>()),
	};
}

export class BrowserViewModel extends Disposable implements IBrowserViewModel {
	readonly sandboxSessionId: string | undefined;
	private _url: string = '';
	private _owner: IBrowserViewOwner;
	private _title: string = '';
	private _favicon: string | undefined = undefined;
	private _screenshot: VSBuffer | undefined = undefined;
	private _loading: boolean = false;
	private _focused: boolean = false;
	private _visible: boolean = false;
	private _isDevToolsOpen: boolean = false;
	private _canGoBack: boolean = false;
	private _canGoForward: boolean = false;
	private _error: IBrowserViewLoadError | undefined = undefined;
	private _certificateError: IBrowserViewCertificateError | undefined = undefined;
	private _pendingDialog: IBrowserViewDialog | undefined;
	private readonly _session: IBrowserViewSessionOptions;
	private _isInMemory: boolean = false;
	private _zoomHost: string | undefined = undefined;
	private _audiences: readonly IBrowserViewAudience[] = [];
	private _lastSharingState: BrowserViewSharingState;
	private _browserZoomIndex: number = browserZoomDefaultIndex;
	private _elementSelectionState: IBrowserElementSelectionState = { active: false, options: {} };
	private _isAreaSelectionActive: boolean = false;
	private _device: IBrowserDeviceProfile | undefined;
	private _colorScheme: IBrowserViewColorScheme;

	readonly history = this._register(new BrowserHistoryStore());
	readonly permissions = this._register(new BrowserPermissionStore());

	get onDidNavigate() { return this._remoteEvents.onDidNavigate.event; }
	get onDidChangeLoadingState() { return this._remoteEvents.onDidChangeLoadingState.event; }
	get onDidChangeFocus() { return this._remoteEvents.onDidChangeFocus.event; }
	get onDidChangeDevToolsState() { return this._remoteEvents.onDidChangeDevToolsState.event; }
	get onDidKeyCommand() { return this._remoteEvents.onDidKeyCommand.event; }
	get onDidChangeTitle() { return this._remoteEvents.onDidChangeTitle.event; }
	get onDidChangeFavicon() { return this._remoteEvents.onDidChangeFavicon.event; }
	get onDidChangeOwner() { return this._remoteEvents.onDidChangeOwner.event; }
	get onDidFindInPage() { return this._remoteEvents.onDidFindInPage.event; }
	get onDidChangeVisibility() { return this._remoteEvents.onDidChangeVisibility.event; }
	get onDidClose() { return this._remoteEvents.onDidClose.event; }
	get onDidSelectElement() { return this._remoteEvents.onDidSelectElement.event; }
	get onDidRemoveElementComment() { return this._remoteEvents.onDidRemoveElementComment.event; }
	get onDidChangeElementSelectionState() { return this._remoteEvents.onDidChangeElementSelectionState.event; }
	get onDidPickArea() { return this._remoteEvents.onDidPickArea.event; }
	get onDidChangeAreaSelectionActive() { return this._remoteEvents.onDidChangeAreaSelectionActive.event; }
	get onDidChangeColorScheme() { return this._remoteEvents.onDidChangeColorScheme.event; }
	get onDidRequestPermission() { return this._remoteEvents.onDidRequestPermission.event; }
	get onDidChangeDialog() { return this._remoteEvents.onDidChangeDialog.event; }
	get onDidRequestOpenExternal() { return this._remoteEvents.onDidRequestOpenExternal.event; }

	private readonly _onDidChangeDevice = this._register(new Emitter<IBrowserDeviceProfile | undefined>());
	readonly onDidChangeDevice: Event<IBrowserDeviceProfile | undefined> = this._onDidChangeDevice.event;

	private readonly _onDidChangeSharingState = this._register(new Emitter<BrowserViewSharingState>());
	readonly onDidChangeSharingState: Event<BrowserViewSharingState> = this._onDidChangeSharingState.event;

	private readonly _onDidChangeZoom = this._register(new Emitter<void>());
	readonly onDidChangeZoom: Event<void> = this._onDidChangeZoom.event;

	private readonly _onWillDispose = this._register(new Emitter<void>());
	readonly onWillDispose: Event<void> = this._onWillDispose.event;

	private readonly _onWillNavigate = this._register(new Emitter<string>());
	readonly onWillNavigate: Event<string> = this._onWillNavigate.event;

	constructor(
		readonly id: string,
		readonly host: IBrowserViewHost,
		owner: IBrowserViewOwner,
		readonly associatedResource: URI | undefined,
		initialState: IBrowserViewState,
		private readonly browserViewService: IBrowserViewService,
		private readonly _remoteEvents: BrowserViewEventEmitters,
		@IBrowserViewWorkbenchService private readonly browserViewWorkbenchService: IBrowserViewWorkbenchService,
		@ITelemetryService private readonly telemetryService: ITelemetryService,
		@IDialogService private readonly dialogService: IDialogService,
		@IStorageService private readonly storageService: IStorageService,
		@IBrowserZoomService private readonly zoomService: IBrowserZoomService,
		@IAgentNetworkFilterService private readonly agentNetworkFilterService: IAgentNetworkFilterService,
		@ILogService private readonly logService: ILogService,
	) {
		super();
		this._owner = owner;
		this.sandboxSessionId = initialState.sandboxSessionId;

		// Initialize state
		this._url = initialState.url;
		this._title = initialState.title;
		this._loading = initialState.loading;
		this._focused = initialState.focused;
		this._visible = initialState.visible;
		this._isDevToolsOpen = initialState.isDevToolsOpen;
		this._canGoBack = initialState.canGoBack;
		this._canGoForward = initialState.canGoForward;
		this._screenshot = initialState.lastScreenshot;
		this._favicon = initialState.lastFavicon;
		this._error = initialState.lastError;
		this._certificateError = initialState.certificateError;
		this._pendingDialog = initialState.pendingDialog;
		this._session = initialState.session;
		this._browserZoomIndex = initialState.browserZoomIndex;
		this._elementSelectionState = initialState.elementSelectionState;
		this._isAreaSelectionActive = initialState.isAreaSelectionActive;
		this._device = initialState.device;
		this._colorScheme = initialState.colorScheme;
		this._audiences = initialState.audiences;
		this._isInMemory = isInMemoryStorageScope(this._session.scope);
		this._zoomHost = parseZoomHost(this._url);
		this._lastSharingState = this.sharingState;

		const { history: entriesKey, favicons: faviconsKey } = initialState.storageKeys;
		if (entriesKey) {
			this._reloadHistoryEntries(entriesKey);
			this._register(this.storageService.onDidChangeValue(
				StorageScope.APPLICATION, entriesKey, this._store,
			)(() => this._reloadHistoryEntries(entriesKey)));
		}
		if (faviconsKey) {
			this._reloadHistoryFavicons(faviconsKey);
			this._register(this.storageService.onDidChangeValue(
				StorageScope.APPLICATION, faviconsKey, this._store,
			)(() => this._reloadHistoryFavicons(faviconsKey)));
		}

		// Permissions are synced via browser-view state + a dynamic event rather
		// than storage, so they work for ephemeral sessions (which never persist).
		this.permissions.hydrate(initialState.permissions);
		this._register(this._remoteEvents.onDidChangePermissions.event(
			snapshot => this.permissions.hydrate(snapshot)));
		this._register(this.onDidChangeDialog(dialog => this._pendingDialog = dialog));

		// Sync initial zoom
		const effectiveZoomIndex = this.zoomService.getEffectiveZoomIndex(this._zoomHost, this._isInMemory);
		if (effectiveZoomIndex !== this._browserZoomIndex) {
			void this.setBrowserZoomIndex(effectiveZoomIndex).catch(e => {
				this.logService.warn(`[BrowserViewModel] Failed to set initial zoom:`, e);
			});
		}
		// Set up state synchronization

		this._register(this.zoomService.onDidChangeZoom(({ host, isInMemoryChange }) => {
			if (isInMemoryChange && !this._isInMemory) {
				return;
			}
			if (host === undefined || host === this._zoomHost) {
				void this.setBrowserZoomIndex(
					this.zoomService.getEffectiveZoomIndex(this._zoomHost, this._isInMemory)
				).catch(() => { });
			}
		}));

		this._register(this.onDidNavigate(e => {
			this._zoomHost = parseZoomHost(e.url);
			this._url = e.url;
			this._title = e.title;
			this._canGoBack = e.canGoBack;
			this._canGoForward = e.canGoForward;
			this._certificateError = e.certificateError;
			this._updateSharingState();

			// Always forceApply because Chromium resets zoom on cross-origin navigation,
			// and an origin change may not correspond to a host change (e.g. http→https).
			void this.setBrowserZoomIndex(
				this.zoomService.getEffectiveZoomIndex(this._zoomHost, this._isInMemory),
				true
			);
		}));

		this._register(this.onDidChangeLoadingState(e => {
			this._loading = e.loading;
			this._error = e.error;
		}));

		this._register(this.onDidChangeDevToolsState(e => {
			this._isDevToolsOpen = e.isDevToolsOpen;
		}));

		this._register(this.onDidChangeTitle(e => {
			this._title = e.title;
		}));

		this._register(this.onDidChangeFavicon(e => {
			this._favicon = e.favicon;
		}));

		this._register(this.onDidChangeOwner(owner => {
			this._owner = owner;
		}));

		this._register(this.onDidChangeFocus(({ focused }) => {
			this._focused = focused;
		}));

		this._register(this.onDidChangeVisibility(({ visible }) => {
			this._visible = visible;
		}));

		this._register(this._remoteEvents.onDidChangeDeviceEmulation.event(device => {
			if (!structuralEquals(this._device, device)) {
				this._device = device;
				this._onDidChangeDevice.fire(device);
			}
		}));
		this._register(this.onDidChangeColorScheme(scheme => {
			this._colorScheme = scheme;
		}));

		this._register(this.onDidChangeElementSelectionState(state => {
			if (state.active && !this._elementSelectionState.active) {
				this.telemetryService.publicLog2<IntegratedBrowserAddElementToChatStartEvent, IntegratedBrowserAddElementToChatStartClassification>('integratedBrowser.addElementToChat.start', {});
			}
			this._elementSelectionState = state;
		}));

		this._register(this.onDidChangeAreaSelectionActive(active => {
			this._isAreaSelectionActive = active;
		}));

		this._register(this._remoteEvents.onDidChangeAudiences.event(audiences => {
			this._audiences = audiences;
			this._updateSharingState();
		}));

		this._register(this.browserViewWorkbenchService.onDidChangeSharingAvailable(() => {
			this._updateSharingState();
		}));

		this._register(this.agentNetworkFilterService.onDidChange(() => this._updateSharingState()));
	}

	get url(): string { return this._url; }
	get owner(): IBrowserViewOwner { return this._owner; }
	get title(): string { return this._title; }
	get favicon(): string | undefined { return this._favicon; }
	get loading(): boolean { return this._loading; }
	get focused(): boolean { return this._focused; }
	get visible(): boolean { return this._visible; }
	get isDevToolsOpen(): boolean { return this._isDevToolsOpen; }
	get canGoBack(): boolean { return this._canGoBack; }
	get canGoForward(): boolean { return this._canGoForward; }
	get screenshot(): VSBuffer | undefined { return this._screenshot; }
	get error(): IBrowserViewLoadError | undefined { return this._error; }
	get certificateError(): IBrowserViewCertificateError | undefined { return this._certificateError; }
	get pendingDialog(): IBrowserViewDialog | undefined { return this._pendingDialog; }
	get storageScope(): BrowserViewStorageScope { return this._session.scope; }
	get network(): IBrowserViewNetwork | undefined { return getBrowserViewSessionNetwork(this._session); }
	get sharingState(): BrowserViewSharingState {
		if (!this.browserViewWorkbenchService.isSharingAvailable) {
			return BrowserViewSharingState.Unavailable;
		}
		if (this._audiences.some(audience => audience.type === 'agent')) {
			return BrowserViewSharingState.Shared;
		}
		if (!this.isDirectlyShareable && this._url && !this.agentNetworkFilterService.isUriAllowed(URI.parse(this._url))) {
			return BrowserViewSharingState.BlockedByNetworkPolicy;
		}
		return BrowserViewSharingState.Available;
	}
	get isDirectlyShareable(): boolean {
		return isBrowserViewStorageScopeShareableWithAgent(this.storageScope, this.agentNetworkFilterService.isEnabled());
	}
	get zoomFactor(): number { return browserZoomFactors[this._browserZoomIndex]; }
	get canZoomIn(): boolean { return this._browserZoomIndex < browserZoomFactors.length - 1; }
	get canZoomOut(): boolean { return this._browserZoomIndex > 0; }
	get elementSelectionState(): IBrowserElementSelectionState { return this._elementSelectionState; }
	get isAreaSelectionActive(): boolean { return this._isAreaSelectionActive; }
	get device(): IBrowserDeviceProfile | undefined { return this._device; }
	get colorScheme(): IBrowserViewColorScheme { return this._colorScheme; }

	async layout(bounds: IBrowserViewBounds): Promise<void> {
		return this.browserViewService.layout(this.id, bounds);
	}

	async setVisible(visible: boolean): Promise<void> {
		this._visible = visible; // Set optimistically so model is in sync immediately
		return this.browserViewService.setVisible(this.id, visible);
	}

	async loadURL(url: string, options?: INavigateOptions): Promise<void> {
		this.logNavigationTelemetry(options?.source ?? 'urlInput', url);
		this._onWillNavigate.fire(url);

		return this.browserViewService.loadURL(this.id, normalizeBrowserViewUrl(url));
	}

	async goBack(): Promise<void> {
		this.logNavigationTelemetry('goBack', this._url);
		return this.browserViewService.goBack(this.id);
	}

	async goForward(): Promise<void> {
		this.logNavigationTelemetry('goForward', this._url);
		return this.browserViewService.goForward(this.id);
	}

	async reload(hard?: boolean): Promise<void> {
		this.logNavigationTelemetry('reload', this._url);
		return this.browserViewService.reload(this.id, hard);
	}

	async toggleDevTools(): Promise<void> {
		return this.browserViewService.toggleDevTools(this.id);
	}

	async captureScreenshot(options?: IBrowserViewCaptureScreenshotOptions): Promise<VSBuffer> {
		const result = await this.browserViewService.captureScreenshot(this.id, options);
		// Store full-page screenshots for display in UI as placeholders
		if (!options?.screenRect && !options?.pageRect && !options?.fullPage) {
			this._screenshot = result;
		}
		return result;
	}

	async getAccessibilitySnapshot(): Promise<IBrowserViewAccessibilitySnapshot> {
		return this.browserViewService.getAccessibilitySnapshot(this.id, this.host.windowId);
	}

	async focus(force?: boolean): Promise<void> {
		return this.browserViewService.focus(this.id, force);
	}

	async findInPage(text: string, options?: IBrowserViewFindInPageOptions): Promise<void> {
		return this.browserViewService.findInPage(this.id, text, options);
	}

	async stopFindInPage(keepSelection?: boolean): Promise<void> {
		return this.browserViewService.stopFindInPage(this.id, keepSelection);
	}

	async getSelectedText(): Promise<string> {
		return this.browserViewService.getSelectedText(this.id);
	}

	async clearStorage(): Promise<void> {
		return this.browserViewService.clearStorage(this.id);
	}

	async setOwner(owner: IBrowserViewOwner): Promise<void> {
		return this.browserViewService.setOwner(this.id, owner);
	}

	async trustCertificate(host: string, fingerprint: string): Promise<void> {
		return this.browserViewService.trustCertificate(this.id, host, fingerprint);
	}

	async untrustCertificate(host: string, fingerprint: string): Promise<void> {
		return this.browserViewService.untrustCertificate(this.id, host, fingerprint);
	}

	async deleteHistory(entryIds?: readonly number[]): Promise<void> {
		// Mirror locally so the workbench updates immediately; the eventual
		// storage change event from the main-process flush will re-hydrate to
		// the same content.
		if (entryIds === undefined) {
			this.history.clear();
		} else {
			for (const id of entryIds) {
				this.history.entries.delete(id);
			}
		}
		return this.browserViewService.deleteBrowserHistory(this.id, entryIds);
	}

	async setPermissions(origin: string, grants: readonly IPermissionCategoryState[]): Promise<void> {
		// Mirror locally so the workbench reflects the decision immediately
		this.permissions.setMany(origin, grants);
		return this.browserViewService.setPermissions(this.id, origin, grants);
	}

	async selectDevice(requestId: string, deviceId: string | null): Promise<void> {
		return this.browserViewService.selectDevice(this.id, requestId, deviceId);
	}

	async respondToDialog(requestId: string, response: IBrowserViewDialogResponse): Promise<void> {
		return this.browserViewService.respondToDialog(this.id, requestId, response);
	}

	/**
	 * @param forceApply When true, the IPC call is made even if the local cached zoom index
	 * already matches the requested value. Pass true after cross-document navigation because
	 * Chromium resets the zoom to its per-origin default, making the cache stale.
	 */
	private async setBrowserZoomIndex(zoomIndex: number, forceApply = false): Promise<void> {
		const clamped = Math.max(0, Math.min(zoomIndex, browserZoomFactors.length - 1));
		if (!forceApply && clamped === this._browserZoomIndex) {
			return;
		}
		this._browserZoomIndex = clamped;
		await this.browserViewService.setBrowserZoomIndex(this.id, this._browserZoomIndex);
		this._onDidChangeZoom.fire();
	}

	async zoomIn(): Promise<void> {
		if (!this.canZoomIn) {
			return;
		}
		await this.setBrowserZoomIndex(this._browserZoomIndex + 1);
		if (this._zoomHost) {
			this.zoomService.setHostZoomIndex(this._zoomHost, this._browserZoomIndex, this._isInMemory);
		}
	}

	async zoomOut(): Promise<void> {
		if (!this.canZoomOut) {
			return;
		}
		await this.setBrowserZoomIndex(this._browserZoomIndex - 1);
		if (this._zoomHost) {
			this.zoomService.setHostZoomIndex(this._zoomHost, this._browserZoomIndex, this._isInMemory);
		}
	}

	async resetZoom(): Promise<void> {
		const defaultIndex = this.zoomService.getEffectiveZoomIndex(undefined, false);
		await this.setBrowserZoomIndex(defaultIndex);
		if (this._zoomHost) {
			this.zoomService.setHostZoomIndex(this._zoomHost, defaultIndex, this._isInMemory);
		}
	}

	async getConsoleLogs(): Promise<string> {
		return this.browserViewService.getConsoleLogs(this.id);
	}

	async toggleElementSelection(enabled?: boolean, options?: IBrowserElementSelectionOptions): Promise<void> {
		return this.browserViewService.toggleElementSelection(this.id, enabled, options);
	}

	async setElementComments(update: IBrowserElementCommentsUpdate): Promise<void> {
		return this.browserViewService.setElementComments(this.id, update);
	}

	async toggleAreaSelection(enabled?: boolean): Promise<void> {
		return this.browserViewService.toggleAreaSelection(this.id, enabled);
	}

	async setDevice(device: IBrowserDeviceProfile | undefined): Promise<void> {
		// Update model state optimistically so dependent UI reacts immediately;
		// the echo from the main process is filtered by deep comparison.
		if (!structuralEquals(this._device, device)) {
			this._device = device;
			this._onDidChangeDevice.fire(device);
		}
		return this.browserViewService.setDeviceEmulation(this.id, device);
	}

	async setColorScheme(scheme: BrowserViewColorScheme | undefined): Promise<void> {
		return this.browserViewService.setColorScheme(this.id, scheme);
	}

	private static readonly SHARE_DONT_ASK_KEY = 'browserView.shareWithAgent.dontAskAgain';

	async setSharedWithAgent(shared: boolean): Promise<IBrowserViewModel | undefined> {
		if (!shared) {
			await this.browserViewService.setAudience(this.id, { type: 'agent' }, false);
			return this;
		}
		if (this.sharingState === BrowserViewSharingState.Shared) {
			return this;
		}
		if (this.sharingState === BrowserViewSharingState.BlockedByNetworkPolicy) {
			const uri = URI.parse(this._url);
			await this.dialogService.info(
				localize('browserView.shareBlocked.title', "Cannot Share with Agent"),
				this.agentNetworkFilterService.formatError(uri),
			);
			return undefined;
		}
		if (!this.isDirectlyShareable) {
			const result = await this.dialogService.confirm({
				type: 'question',
				message: localize('browserView.openShareableCopy.message', "Open a New Tab for Sharing?"),
				detail: localize('browserView.openShareableCopy.detail', "This tab does not enforce the configured policy restrictions required for agent sharing.\n\nOpen the page in a new tab to share it with agents."),
				primaryButton: localize('browserView.openShareableCopy.confirm', "&&Open and Share"),
				cancelButton: localize('browserView.openShareableCopy.cancel', "Cancel"),
			});
			this.telemetryService.publicLog2<IntegratedBrowserShareWithAgentEvent, IntegratedBrowserShareWithAgentClassification>(
				'integratedBrowser.shareWithAgent',
				{ shared: result.confirmed, dontAskAgain: false }
			);
			if (!result.confirmed) {
				return undefined;
			}

			const input = await this.browserViewWorkbenchService.createBrowserView({
				owner: { type: 'user' },
				// The isolated copy keeps the page's network.
				session: {
					scope: BrowserViewStorageScope.Agent,
					network: this.network,
				},
				initialAudiences: [{ type: 'agent' }],
				initialUrl: this.url,
			}, { preserveFocus: false, parentViewId: this.id });
			return input.resolve();
		}

		const storedChoice = this.storageService.getBoolean(BrowserViewModel.SHARE_DONT_ASK_KEY, StorageScope.PROFILE);

		if (!storedChoice) {
			// First time (or no stored preference) -- ask.
			const result = await this.dialogService.confirm({
				type: 'question',
				title: localize('browserView.shareWithAgent.title', 'Share with Agent?'),
				message: localize('browserView.shareWithAgent.message', 'Share this browser page with the agent?'),
				detail: localize(
					'browserView.shareWithAgent.detail',
					'The agent will be able to read and modify browser content and saved data, including cookies.'
				),
				primaryButton: localize('browserView.shareWithAgent.allow', '&&Allow'),
				cancelButton: localize('browserView.shareWithAgent.deny', 'Deny'),
				checkbox: { label: localize('browserView.shareWithAgent.dontAskAgain', "Don't ask again"), checked: false },
			});

			// Only persist "don't ask again" if user accepted sharing, so the button doesn't just do nothing.
			if (result.confirmed && result.checkboxChecked) {
				this.storageService.store(BrowserViewModel.SHARE_DONT_ASK_KEY, result.confirmed, StorageScope.PROFILE, StorageTarget.USER);
			}

			this.telemetryService.publicLog2<IntegratedBrowserShareWithAgentEvent, IntegratedBrowserShareWithAgentClassification>(
				'integratedBrowser.shareWithAgent',
				{
					shared: result.confirmed,
					dontAskAgain: result.checkboxChecked ?? false
				}
			);

			if (!result.confirmed) {
				return undefined;
			}
		} else {
			this.telemetryService.publicLog2<IntegratedBrowserShareWithAgentEvent, IntegratedBrowserShareWithAgentClassification>(
				'integratedBrowser.shareWithAgent',
				{
					shared: true,
					dontAskAgain: true
				}
			);
		}

		await this.browserViewService.setAudience(this.id, { type: 'agent' }, true);
		return this;
	}

	private _updateSharingState(): void {
		const sharingState = this.sharingState;
		if (sharingState !== this._lastSharingState) {
			this._lastSharingState = sharingState;
			this._onDidChangeSharingState.fire(sharingState);
		}
	}

	private _reloadHistoryEntries(key: string): void {
		const raw = this.storageService.get(key, StorageScope.APPLICATION);
		this.history.entries.hydrate(parseHistorySnapshot<ISerializedBrowserHistoryEntriesSnapshot>(raw));
	}

	private _reloadHistoryFavicons(key: string): void {
		const raw = this.storageService.get(key, StorageScope.APPLICATION);
		this.history.favicons.hydrate(parseHistorySnapshot<ISerializedBrowserFaviconsSnapshot>(raw));
	}

	/**
	 * Log navigation telemetry event
	 */
	private logNavigationTelemetry(navigationType: IntegratedBrowserNavigationEvent['navigationType'], url: string): void {
		let localhost: boolean;
		try {
			localhost = isLocalhostAuthority(new URL(url).host);
		} catch {
			localhost = false;
		}

		this.telemetryService.publicLog2<IntegratedBrowserNavigationEvent, IntegratedBrowserNavigationClassification>(
			'integratedBrowser.navigation',
			{
				navigationType,
				isLocalhost: localhost
			}
		);
	}

	override dispose(): void {
		this._onWillDispose.fire();

		// Clean up the browser view when the model is disposed
		void this.browserViewService.destroyBrowserView(this.id);

		super.dispose();
	}
}
