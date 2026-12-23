/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../base/common/event.js';
import { VSBuffer } from '../../../base/common/buffer.js';
import { matchesSomeScheme, Schemas } from '../../../base/common/network.js';
import { extUri, extUriBiasedIgnorePathCase, extUriIgnorePathCase, IExtUri } from '../../../base/common/resources.js';
import { URI, UriComponents } from '../../../base/common/uri.js';
import { localize } from '../../../nls.js';
import { AGENT_HOST_SCHEME, fromAgentHostUri, toAgentHostUri } from '../../agentHost/common/agentHostUri.js';
import { AGENT_HOST_SESSION_LINK_SCHEME } from '../../agentHost/common/openSessionLink.js';
import { ISandboxNetworkRestrictions } from '../../sandbox/common/sandboxSettingsResolutionHelper.js';
import { ITunnelProxyInfo } from '../../tunnel/common/tunnelProxy.js';
import { IPermissionCategoryState, ISerializedBrowserPermissionsSnapshot, IBrowserDeviceCandidate, BrowserDeviceType, PermissionCategory } from './browserPermissions.js';
import type { IntegratedBrowserOpenSource } from './browserViewTelemetry.js';

const commandPrefix = 'workbench.action.browser';
export enum BrowserViewCommandId {
	// Tab management
	Open = `${commandPrefix}.open`,
	OpenFile = `${commandPrefix}.openFile`,
	NewTab = `${commandPrefix}.newTab`,
	DuplicateTab = `${commandPrefix}.duplicateTab`,
	QuickOpen = `${commandPrefix}.quickOpen`,
	OpenOrList = `${commandPrefix}.openOrList`,
	CloseAll = `${commandPrefix}.closeAll`,
	CloseAllInGroup = `${commandPrefix}.closeAllInGroup`,

	// Navigation
	GoBack = `${commandPrefix}.goBack`,
	GoForward = `${commandPrefix}.goForward`,
	Reload = `${commandPrefix}.reload`,
	HardReload = `${commandPrefix}.hardReload`,

	// Editor actions
	FocusUrlInput = `${commandPrefix}.focusUrlInput`,
	OpenExternal = `${commandPrefix}.openExternal`,
	OpenSettings = `${commandPrefix}.openSettings`,

	// Favorites
	ToggleFavorite = `${commandPrefix}.toggleFavorite`,

	// History
	ShowHistory = `${commandPrefix}.showHistory`,

	// Permissions
	ManagePermissions = `${commandPrefix}.managePermissions`,

	// Chat actions
	AddElementToChat = `${commandPrefix}.addElementToChat`,
	AddElementCommentToChat = `${commandPrefix}.addElementCommentToChat`,
	AddConsoleLogsToChat = `${commandPrefix}.addConsoleLogsToChat`,
	AddScreenshotToChat = `${commandPrefix}.addScreenshotToChat`,
	AddAreaScreenshotToChat = `${commandPrefix}.addAreaScreenshotToChat`,
	AddFullPageScreenshotToChat = `${commandPrefix}.addFullPageScreenshotToChat`,

	// Dev Tools
	ToggleDevTools = `${commandPrefix}.toggleDevTools`,

	// Storage
	ClearGlobalStorage = `${commandPrefix}.clearGlobalStorage`,
	ClearWorkspaceStorage = `${commandPrefix}.clearWorkspaceStorage`,
	ClearEphemeralStorage = `${commandPrefix}.clearEphemeralStorage`,
	ClearAgentStorage = `${commandPrefix}.clearAgentStorage`,

	// Find in page
	ShowFind = `${commandPrefix}.showFind`,
	HideFind = `${commandPrefix}.hideFind`,
	FindNext = `${commandPrefix}.findNext`,
	FindPrevious = `${commandPrefix}.findPrevious`,
}

export interface IElementAncestor {
	readonly tagName: string;
	readonly id?: string;
	readonly classNames?: string[];
}

export enum BrowserElementSelectionMode {
	Select = 'select',
	Comment = 'comment'
}

export interface IBrowserElementSelectionOptions {
	readonly highlightFocusedElement?: boolean;
	readonly continuous?: boolean;
	readonly mode?: BrowserElementSelectionMode;
}

export interface IBrowserElementSelectionState {
	readonly active: boolean;
	readonly options: IBrowserElementSelectionOptions;
}

export interface IElementData {
	readonly url?: string;
	readonly elementId?: string;
	readonly comment?: string;
	readonly outerHTML: string;
	readonly computedStyle: string;
	readonly bounds: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
	readonly ancestors?: IElementAncestor[];
	readonly attributes?: Record<string, string>;
	readonly computedStyles?: Record<string, string>;
	readonly dimensions?: { readonly top: number; readonly left: number; readonly width: number; readonly height: number };
	readonly innerText?: string;
}

export interface IBrowserElementComment {
	readonly elementId: string;
	readonly body: string;
}

export interface IBrowserElementCommentsUpdate {
	readonly comments?: readonly IBrowserElementComment[];
	readonly pendingCommentIdsToDiscard?: readonly string[];
}

export interface IBrowserViewRect {
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
}

export interface IBrowserViewPreloadLocalizedStrings {
	readonly addComment: string;
	readonly addCommentPlaceholder: string;
	readonly commentOnSelectedElement: string;
	readonly elementComment: string;
	readonly elementCommentWithBody: string;
	readonly emptyElementComment: string;
	readonly removeComment: string;
	readonly removeElementComment: string;
}

export interface IBrowserViewTheme {
	readonly focusBorder?: string;
	readonly buttonBackground?: string;
	readonly buttonForeground?: string;
	readonly widgetBackground?: string;
	readonly widgetForeground?: string;
	readonly widgetBorder?: string;
	readonly widgetShadow?: string;
	readonly contrastBorder?: string;
	readonly descriptionForeground?: string;
	readonly inputPlaceholderForeground?: string;
	readonly toolbarHoverBackground?: string;
	readonly font?: string;
	readonly reducedMotion?: boolean;
}

/**
 * The full set of configuration a window contributes for the browser views it
 * owns. Sent as a single unit by the owning window.
 */
export interface IBrowserViewWindowConfiguration {
	/** Theme variables for injected UI. */
	readonly theme: IBrowserViewTheme;
	/** Map of command ID to accelerator label for context menus. */
	readonly keybindings: { [commandId: string]: string };

	/** Whether AI features are disabled for this window. */
	readonly aiFeaturesDisabled?: boolean;
	/**
	 * User agent for the window's browser views. When unset, the default
	 * Electron user agent is used. Device emulation still takes precedence.
	 */
	readonly userAgent?: string;
	/** Default color scheme for the window's browser views. Unset means `system`. */
	readonly colorScheme?: BrowserViewColorScheme;
	/** Whether the window's color theme is dark, which the `theme` color scheme follows. */
	readonly isDarkColorTheme?: boolean;
	/** Maximum number of entries to retain per browser session history. */
	readonly maxHistoryEntries?: number;
	/**
	 * The remote networks the window's views use, keyed by {@link IBrowserViewNetwork.authority}.
	 * Applied to the Electron sessions of views whose storage is bound to that network;
	 * other views always use the local network. Sessions on a network read `file:` requests
	 * from the remote's file system, within the trusted roots of the network.
	 */
	readonly remoteNetworks?: { readonly [authority: string]: IBrowserViewRemoteNetwork };
	/**
	 * The window's contribution to the allowlist of `file:` requests of sessions on the local network,
	 * as file system paths. Main unions every window's contribution. Entries are dropped when the window is destroyed.
	 * Usually `getTrustedUris()` plus, when the workspace itself is trusted, its workspace folders.
	 */
	readonly trustedLocalFileRoots: readonly string[];
	/**
	 * Whether Workspace Trust is disabled entirely (`security.workspace.trust.enabled: false`).
	 * When `true`, every `file://` request of sessions on the local network is allowed,
	 * since there is no meaningful notion of an untrusted folder to enforce.
	 */
	readonly trustAllLocalFiles: boolean;
}

/** What is behind a remote network's files. */
export interface IBrowserViewNetworkFileSystem {
	/** The scheme the remote's files are read with: `vscode-remote` or `vscode-agent-host`. */
	readonly scheme: string;
	/** Whether the remote's file system distinguishes paths by case, which depends on its operating system. */
	readonly caseSensitive: boolean;
}

/** A remote network a window's views use, with what is needed to serve the remote's files. */
export interface IBrowserViewRemoteNetwork extends IBrowserViewNetworkFileSystem {
	/** Tunnel-proxy credentials, produced by the window's local extension host, which hosts the proxy servers. */
	readonly proxy: ITunnelProxyInfo;
	/** Trusted folders, as paths on the remote's file system. */
	readonly trustedRoots: readonly string[];
	/** Whether every file on the remote is allowed, because Workspace Trust is disabled. */
	readonly trustAllFiles: boolean;
}

/** Resource schemes that address files on a remote's own file system: the window's remote, or a remote agent host. */
export const BROWSER_REMOTE_FILE_SCHEMES: readonly string[] = [Schemas.vscodeRemote, AGENT_HOST_SCHEME];

/**
 * The remote a `vscode-remote:` or `vscode-agent-host:` URI points into, and the `file:` URI of the same
 * location on that remote's own file system, or `undefined` for anything else. The inverse of {@link fileUrlToRemoteUri}.
 */
export function getBrowserViewRemoteFile(uri: URI): { readonly scheme: string; readonly authority: string; readonly fileUri: URI } | undefined {
	// A remote URI can have a path starting with `//` (such as a trusted folder `vscode-remote://ssh-remote+host//home/x`),
	// but a `file:` URI without an authority cannot, so collapse them to the single root they mean on the remote.
	const path = uri.path.replace(/^\/{2,}/, '/');
	if (uri.scheme === Schemas.vscodeRemote) {
		return { scheme: uri.scheme, authority: uri.authority, fileUri: uri.with({ scheme: Schemas.file, authority: '', path }) };
	}
	if (uri.scheme === AGENT_HOST_SCHEME) {
		const fileUri = fromAgentHostUri(uri.with({ path }));
		// A file with an authority (`file://server/share`) is not on the host's own file system.
		if (fileUri.scheme === Schemas.file && !fileUri.authority) {
			return { scheme: uri.scheme, authority: uri.authority, fileUri };
		}
	}
	return undefined;
}

export interface IBrowserViewBounds {
	windowId: number;
	x: number;
	y: number;
	width: number;
	height: number;
	zoomFactor: number;
	cornerRadius: number;
	emulation?: {
		scale: number;
	};
}

export interface IBrowserViewCaptureScreenshotOptions {
	/**
	 * JPEG quality from 0-100. Only applies when `format` is `'jpeg'`.
	 */
	quality?: number;
	/**
	 * Encoding for the captured image. Defaults to `'jpeg'`.
	 * `'png'` is lossless (no compression artifacts) at the cost of a larger buffer.
	 */
	format?: 'jpeg' | 'png';
	screenRect?: IBrowserViewRect;
	pageRect?: IBrowserViewRect;
	/**
	 * When true, a docked DevTools panel is included in the capture of the whole view.
	 * Only meant for UI placeholders: DevTools content must not reach agents or other consumers.
	 */
	includeDevTools?: boolean;
	/**
	 * When true, capture the full scrollable document, not just the visible viewport.
	 * Ignored when `screenRect` or `pageRect` is set.
	 */
	fullPage?: boolean;
	/**
	 * When true, wait for the next compositor frame to be presented before capturing.
	 * Use this when the caller has just torn down an in-page overlay (e.g. the area
	 * picker's dashed selection rectangle) that would otherwise still be present in
	 * the GPU surface that `capturePage` reads.
	 *
	 * Adds ~1 frame of latency (bounded by a short timeout fallback), so leave off
	 * for captures that don't follow a DOM teardown.
	 */
	awaitNextPaint?: boolean;
}

/** Bounded semantic text from Chromium for user accessibility. */
export interface IBrowserViewAccessibilitySnapshot {
	readonly text: string;
	readonly truncated: boolean;
	readonly scope: 'main-frame';
}

/** Identifies who controls a browser view. */
export type IBrowserViewOwner =
	| { readonly type: 'user' }
	| { readonly type: 'agent'; readonly sessionId: string };

/**
 * Grants matching agents access to a browser view. Omitted identifiers match all values.
 */
export interface IBrowserViewAgentAudience {
	readonly type: 'agent';
	readonly sessionId?: string;
}

export type IBrowserViewAudience = IBrowserViewAgentAudience;

export function equalsBrowserViewAudience(first: IBrowserViewAudience, second: IBrowserViewAudience): boolean {
	return first.type === second.type
		&& first.sessionId === second.sessionId;
}

/**
 * Returns whether an audience satisfies a pattern whose omitted identifiers are wildcards.
 */
export function matchesBrowserViewAudience(candidate: IBrowserViewAudience, pattern: IBrowserViewAudience): boolean {
	return candidate.type === pattern.type
		&& (pattern.sessionId === undefined || pattern.sessionId === candidate.sessionId);
}

/** Identifies the workbench window and optional Agents Window session that host a browser view. */
export interface IBrowserViewHost {
	readonly windowId: number;
	readonly sessionId?: string;
}

export const enum BrowserViewPresentation {
	Listed = 'listed',
	Unlisted = 'unlisted',
}

/**
 * @param allowAgentSessionLinks Whether the window hosting the view has an opener for `agent-host-session://` links,
 * which makes them open externally as web links do. Otherwise they are denied.
 */
export function getBrowserViewPopupAction(presentation: BrowserViewPresentation, url: string, hasRecentUserGesture: boolean, remoteNetwork = false, allowAgentSessionLinks = false): { action: 'integrated' | 'external' | 'deny'; consumeUserGesture: boolean } {
	if (presentation === BrowserViewPresentation.Listed) {
		return { action: 'integrated', consumeUserGesture: false };
	}
	if (remoteNetwork) {
		return { action: 'deny', consumeUserGesture: hasRecentUserGesture };
	}
	if (hasRecentUserGesture && (matchesSomeScheme(url, Schemas.http, Schemas.https) || (allowAgentSessionLinks && matchesSomeScheme(url, AGENT_HOST_SESSION_LINK_SCHEME)))) {
		return { action: 'external', consumeUserGesture: true };
	}
	return { action: 'deny', consumeUserGesture: false };
}

/**
 * Summary information about a browser view, including its current state and
 * ownership. Returned by the main service when listing or creating views.
 */
export interface IBrowserViewInfo {
	readonly id: string;
	readonly host: IBrowserViewHost;
	readonly owner: IBrowserViewOwner;
	readonly presentation: BrowserViewPresentation;
	readonly associatedResource?: UriComponents;
	readonly state: IBrowserViewState;
}

/** Controls how the workbench presents a newly created browser view as an editor. */
export interface IBrowserViewEditorOpenOptions {
	readonly preserveFocus?: boolean;
	readonly background?: boolean;
	readonly pinned?: boolean;
	/** The parent view ID. Used by the workbench to place the new tab in the same editor group. */
	readonly parentViewId?: string;
	/** When set, open in an auxiliary (new) window with these bounds. */
	readonly auxiliaryWindow?: { x?: number; y?: number; width?: number; height?: number };
}

export interface IBrowserViewCreatedEvent {
	readonly info: IBrowserViewInfo;
	readonly initialUrl?: string;
	/** Omitted when the creator does not request an editor. */
	readonly editorOpenRequest?: IBrowserViewEditorOpenOptions;
}

/** Host, ownership, storage, and initial access for a newly created browser view. */
export interface IBrowserViewCreationContext {
	readonly sandboxNetworkRestrictions?: ISandboxNetworkRestrictions;
	readonly host: IBrowserViewHost;
	readonly owner: IBrowserViewOwner;
	readonly session: BrowserViewSessionSelector;
	/** Controls whether the workbench registers this view as a normal integrated-browser page. */
	readonly presentation?: BrowserViewPresentation;
	/** Grants automation clients access before the view is announced to other processes. */
	readonly initialAudiences?: readonly IBrowserViewAudience[];
	/** Replaces the window's default color scheme for this view and its popups. */
	readonly colorScheme?: BrowserViewColorScheme;
}

/** Complete main-process creation contract for a browser view. */
export interface IBrowserViewCreateOptions extends IBrowserViewCreationContext {
	readonly associatedResource?: UriComponents;
	readonly initialUrl?: string;
	readonly openSource?: IntegratedBrowserOpenSource;
}

/** Splits a URL into what precedes its query, its raw query including `?` and its raw fragment including `#`. */
export function splitUrlSuffix(url: string): { readonly base: string; readonly query: string; readonly fragment: string } {
	const hashIndex = url.indexOf('#');
	const fragment = hashIndex === -1 ? '' : url.slice(hashIndex);
	const beforeFragment = hashIndex === -1 ? url : url.slice(0, hashIndex);
	const queryIndex = beforeFragment.indexOf('?');
	return queryIndex === -1
		? { base: beforeFragment, query: '', fragment }
		: { base: beforeFragment.slice(0, queryIndex), query: beforeFragment.slice(queryIndex), fragment };
}

/**
 * Maps a `vscode-remote:` or `vscode-agent-host:` URL of the remote a session is bound to onto the
 * `file:` URL that sessions on that network serve from the remote's file system.
 * Other URLs are returned as is.
 */
export function remoteUrlToFileUrl(network: IBrowserViewNetwork | undefined, url: string): string {
	const remote = network && getBrowserViewRemoteFile(URI.parse(url));
	if (!remote || !extUri.isEqualAuthority(remote.authority, network.authority)) {
		return url;
	}
	const original = remote.fileUri;
	// Encode each segment so literal percent sequences in file names survive. Colons are valid in
	// both POSIX paths and Windows drive letters, and must stay literal for relative URLs to resolve.
	const fileUrl = 'file://' + original.path.split('/').map(segment => encodeURIComponent(segment).replace(/%3A/gi, ':')).join('/');
	// The query and fragment stay exactly as written, since decoding them would change their meaning.
	const { query, fragment } = splitUrlSuffix(url);
	if (remote.scheme === Schemas.vscodeRemote) {
		return fileUrl + query + fragment;
	}
	// The query of an agent host URL is encoded metadata, so the page's query is the one of the file URL it wraps.
	const pageQuery = URI.from({ scheme: Schemas.file, path: '/', query: original.query }).toString(true).slice('file:///'.length);
	return fileUrl + pageQuery + fragment;
}

/**
 * The inverse of {@link remoteUrlToFileUrl} for a resource: maps a `file:` URI on the file system of the
 * remote {@link network} onto the `vscode-remote:` or `vscode-agent-host:` URI that reads it, as given by {@link scheme}.
 */
export function fileUrlToRemoteUri(network: IBrowserViewNetwork, scheme: string, fileUri: URI): URI {
	if (scheme === Schemas.vscodeRemote) {
		return fileUri.with({ scheme, authority: network.authority });
	}
	return toAgentHostUri(fileUri, network.authority);
}

/**
 * Whether navigating to {@link target} stays on the {@link associatedResource}, apart from its query and fragment.
 * Pass the session's {@link network} when the page can display the resource as a `file:` URL (see {@link remoteUrlToFileUrl}),
 * and a {@link comparer} with the case rules of its file system. By default, as for local resources, paths compare by the client's rules.
 */
export function isBrowserViewAssociatedResourceNavigation(associatedResource: URI, target: string, network?: IBrowserViewNetwork, comparer: IExtUri = extUriBiasedIgnorePathCase): boolean {
	const targetResource = URI.parse(remoteUrlToFileUrl(network, target));
	return comparer.isEqual(
		URI.parse(remoteUrlToFileUrl(network, associatedResource.toString())).with({ query: null, fragment: null }),
		targetResource.with({ query: null, fragment: null })
	);
}

/** The path comparer for a file system that is {@link caseSensitive}, or for the client's own when that is `undefined`. */
export function getBrowserViewPathComparer(caseSensitive: boolean | undefined): IExtUri {
	return caseSensitive === undefined ? extUriBiasedIgnorePathCase : caseSensitive ? extUri : extUriIgnorePathCase;
}

/** `applicationSharedStorage` keys this session writes to. Empty for ephemeral sessions. */
export interface IBrowserViewStorageKeys {
	readonly history?: string;
	readonly favicons?: string;
	readonly permissions?: string;
}

export interface IBrowserViewState {
	readonly sandboxSessionId?: string;
	url: string;
	title: string;
	canGoBack: boolean;
	canGoForward: boolean;
	loading: boolean;
	focused: boolean;
	visible: boolean;
	isDevToolsOpen: boolean;
	lastScreenshot: VSBuffer | undefined;
	lastFavicon: string | undefined;
	lastError: IBrowserViewLoadError | undefined;
	certificateError: IBrowserViewCertificateError | undefined;
	/** The browser session the view uses: its storage and network. */
	session: IBrowserViewSessionOptions;
	storageKeys: IBrowserViewStorageKeys;
	permissions: ISerializedBrowserPermissionsSnapshot;
	pendingDialog?: IBrowserViewDialog;
	browserZoomIndex: number;
	elementSelectionState: IBrowserElementSelectionState;
	isAreaSelectionActive: boolean;
	device: IBrowserDeviceProfile | undefined;
	/** The view's color scheme override, if any. */
	colorScheme: 'light' | 'dark' | undefined;
	audiences: IBrowserViewAudience[];
}

/**
 * Only the current top-level origin or a pending main-frame navigation may request website sign-in.
 * This is stricter than Chrome, which only blocks cross-origin images.
 */
export function getBrowserViewAuthenticationOrigin(url: string, mainFrameOrigin: string, navigationOrigin: string | undefined): string | undefined {
	const origin = URL.parse(url)?.origin;
	return origin && origin !== 'null' && (origin === mainFrameOrigin || origin === navigationOrigin) ? origin : undefined;
}

export interface IBrowserViewDialog {
	readonly requestId: string;
	readonly type: 'login' | 'alert' | 'confirm' | 'prompt';
	readonly origin: string;
	readonly message?: string;
	readonly defaultPrompt?: string;
}

export interface IBrowserViewDialogResponse {
	readonly accept: boolean;
	readonly username?: string;
	readonly password?: string;
	readonly promptText?: string;
}

export interface IBrowserViewNavigationEvent {
	url: string;
	title: string;
	canGoBack: boolean;
	canGoForward: boolean;
	certificateError: IBrowserViewCertificateError | undefined;
}

export interface IBrowserViewLoadingEvent {
	loading: boolean;
	error?: IBrowserViewLoadError;
}

export interface IBrowserViewLoadError {
	url: string;
	errorCode: number;
	errorDescription: string;
	certificateError?: IBrowserViewCertificateError;
}

export interface IBrowserViewCertificateError {
	host: string;
	fingerprint: string;
	error: string;
	url: string;
	hasTrustedException: boolean;
	issuerName: string;
	subjectName: string;
	validStart: number;
	validExpiry: number;
}

export interface IBrowserViewFocusEvent {
	focused: boolean;
}

export interface IBrowserViewVisibilityEvent {
	visible: boolean;
}

export interface IBrowserViewDevToolsStateEvent {
	isDevToolsOpen: boolean;
}

export interface IBrowserViewKeyDownEvent {
	key: string;
	keyCode: number;
	code: string;
	ctrlKey: boolean;
	shiftKey: boolean;
	altKey: boolean;
	metaKey: boolean;
	repeat: boolean;
}

export interface IBrowserViewTitleChangeEvent {
	title: string;
}

export interface IBrowserViewFaviconChangeEvent {
	favicon: string | undefined;
}

export interface IBrowserViewPermissionRequestEvent {
	origin: string;
	category: PermissionCategory;
	device?: IBrowserViewDeviceRequest;
}

export interface IBrowserViewDeviceRequest {
	requestId: string;
	deviceType: BrowserDeviceType;
	devices: IBrowserDeviceCandidate[];
}

export interface IBrowserViewFindInPageOptions {
	recompute?: boolean;
	forward?: boolean;
	matchCase?: boolean;
}

export interface IBrowserViewFindInPageResult {
	activeMatchOrdinal: number;
	matches: number;
	selectionArea?: IBrowserViewRect;
	finalUpdate: boolean;
}

export enum BrowserViewStorageScope {
	Global = 'global',
	Workspace = 'workspace',
	Ephemeral = 'ephemeral',
	Agent = 'agent'
}

/**
 * A remote network that a browser view's traffic goes through instead of the
 * local network, such as the remote of a remote workspace window. Storage is
 * never used by two networks at once. Global storage is shared by every
 * window and never uses a remote network.
 */
export interface IBrowserViewNetwork {
	/** Identifies the network, e.g. the window's remote authority. */
	readonly authority: string;
}

/** Identifies a browser session: its storage scope, the affinity that selects it within that scope, and its network. */
export type IBrowserViewSessionOptions =
	| { readonly scope: BrowserViewStorageScope.Global }
	| {
		readonly scope: BrowserViewStorageScope.Workspace;
		/** Selects shared workspace storage for views on a network other than the host window's. */
		readonly affinity?: string;
		readonly network?: IBrowserViewNetwork;
	}
	| { readonly scope: BrowserViewStorageScope.Ephemeral; readonly network?: IBrowserViewNetwork }
	| {
		readonly scope: BrowserViewStorageScope.Agent;
		/** Views with the same affinity share one in-memory browser session. */
		readonly affinity?: string;
		readonly network?: IBrowserViewNetwork;
	};

/** The remote network requested by session options; global storage never uses one. */
export function getBrowserViewSessionNetwork(options: IBrowserViewSessionOptions): IBrowserViewNetwork | undefined {
	return options.scope !== BrowserViewStorageScope.Global ? options.network : undefined;
}

/** The affinity requested by session options; only workspace and agent storage use one, and options without a scope keep theirs. */
export function getBrowserViewSessionAffinity(options: { readonly scope?: BrowserViewStorageScope; readonly affinity?: string }): string | undefined {
	return options.scope === BrowserViewStorageScope.Global || options.scope === BrowserViewStorageScope.Ephemeral ? undefined : options.affinity;
}

/** Keep only the network and affinity supported by the storage scope. */
export function toBrowserViewSessionOptions(scope: BrowserViewStorageScope, affinity: string | undefined, network: IBrowserViewNetwork | undefined): IBrowserViewSessionOptions {
	const networkOption = network ? { network } : {};
	switch (scope) {
		case BrowserViewStorageScope.Global:
			return { scope };
		case BrowserViewStorageScope.Ephemeral:
			return { scope, ...networkOption };
		case BrowserViewStorageScope.Workspace:
		case BrowserViewStorageScope.Agent:
			return { scope, ...(affinity !== undefined ? { affinity } : {}), ...networkOption };
	}
}

export function isInMemoryStorageScope(scope: BrowserViewStorageScope): boolean {
	return scope === BrowserViewStorageScope.Ephemeral || scope === BrowserViewStorageScope.Agent;
}

export function isBrowserViewStorageScopeShareableWithAgent(scope: BrowserViewStorageScope, networkFilteringEnabled: boolean): boolean {
	return !networkFilteringEnabled || scope === BrowserViewStorageScope.Agent;
}

/** Selects an existing browser context by ID or resolves one from storage options. */
export type BrowserViewSessionSelector = string | IBrowserViewSessionOptions;

export function getAgentBrowserViewCreationDefaults(sessionId: string, storageAffinity?: string, network?: IBrowserViewNetwork) {
	return {
		owner: { type: 'agent', sessionId } as const,
		initialAudiences: [{ type: 'agent' }] as const,
		session: { scope: BrowserViewStorageScope.Agent, affinity: storageAffinity, network } as const,
	};
}

export const ipcBrowserViewChannelName = 'browserView';

/**
 * Discrete zoom levels matching Edge/Chrome.
 * Note: When those browsers say "33%" and "67%" zoom, they really mean 33.33...% and 66.66...%
 */
export const browserZoomFactors = [0.25, 1 / 3, 0.5, 2 / 3, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5] as const;
export const browserZoomDefaultIndex = browserZoomFactors.indexOf(1);
export function browserZoomLabel(zoomFactor: number): string {
	return localize('browserZoomPercent', "{0}%", Math.round(zoomFactor * 100));
}
export function browserZoomAccessibilityLabel(zoomFactor: number): string {
	return localize('browserZoomAccessibilityLabel', "Page Zoom: {0}%", Math.round(zoomFactor * 100));
}

/**
 * The active device emulation profile. `undefined` fields mean "use the host default" for that property.
 */
export interface IBrowserDeviceProfile {
	readonly width?: number;
	readonly height?: number;
	readonly mobile?: boolean;
	readonly userAgent?: string;
	readonly deviceScaleFactor?: number;
}

/**
 * The `prefers-color-scheme` a view reports: `system` follows Electron's native theme,
 * `theme` follows the window's VS Code color theme, and `light` and `dark` are fixed.
 */
export type BrowserViewColorScheme = 'system' | 'theme' | 'light' | 'dark';

export function isBrowserViewColorScheme(value: unknown): value is BrowserViewColorScheme {
	return value === 'system' || value === 'theme' || value === 'light' || value === 'dark';
}

/** The scheme a view reports for `scheme`, or `undefined` to follow the native theme. */
export function resolveBrowserViewColorScheme(scheme: BrowserViewColorScheme | undefined, isDark: boolean): 'light' | 'dark' | undefined {
	switch (scheme) {
		case 'theme': return isDark ? 'dark' : 'light';
		case 'light':
		case 'dark': return scheme;
		default: return undefined;
	}
}

/**
 * This should match the isolated world ID defined in `preload-browserView.ts`.
 */
export const browserViewIsolatedWorldId = 999;

export interface BrowserViewEventData {
	onDidNavigate: IBrowserViewNavigationEvent;
	onDidChangeLoadingState: IBrowserViewLoadingEvent;
	onDidChangeFocus: IBrowserViewFocusEvent;
	onDidChangeVisibility: IBrowserViewVisibilityEvent;
	onDidChangeDevToolsState: IBrowserViewDevToolsStateEvent;
	onDidKeyCommand: IBrowserViewKeyDownEvent;
	onDidChangeTitle: IBrowserViewTitleChangeEvent;
	onDidChangeFavicon: IBrowserViewFaviconChangeEvent;
	onDidChangeOwner: IBrowserViewOwner;
	onDidFindInPage: IBrowserViewFindInPageResult;
	onDidClose: void;
	onDidSelectElement: IElementData;
	onDidRemoveElementComment: string;
	onDidChangeElementSelectionState: IBrowserElementSelectionState;
	onDidPickArea: IBrowserViewRect | undefined;
	onDidChangeAreaSelectionActive: boolean;
	onDidChangeDeviceEmulation: IBrowserDeviceProfile | undefined;
	onDidChangeColorScheme: 'light' | 'dark' | undefined;
	onDidChangeAudiences: IBrowserViewAudience[];
	onDidRequestPermission: IBrowserViewPermissionRequestEvent;
	onDidChangeDialog: IBrowserViewDialog | undefined;
	onDidChangePermissions: ISerializedBrowserPermissionsSnapshot;
	onDidRequestOpenExternal: string;
}

export type BrowserViewEventMap = { [K in keyof BrowserViewEventData]: Event<BrowserViewEventData[K]> };

export type BrowserViewChangeEvent<K extends keyof BrowserViewEventData = keyof BrowserViewEventData> = {
	[P in K]: { type: 'changed'; windowId: number; id: string; event: P; data: BrowserViewEventData[P] };
}[K];

interface IBrowserViewSerializedInfo extends Omit<IBrowserViewInfo, 'state'> {
	readonly state: Omit<IBrowserViewState, 'lastScreenshot'>;
}

type BrowserViewEventPayload = BrowserViewChangeEvent
	| { type: 'created'; windowId: number; data: Omit<IBrowserViewCreatedEvent, 'info'> & { info: IBrowserViewSerializedInfo } }
	| { type: 'snapshot'; windowId: number; views: IBrowserViewSerializedInfo[] };

/** Buffers must be array elements: IPC JSON-serializes objects without preserving nested VSBuffer values. */
export type BrowserViewEvent = [event: BrowserViewEventPayload, screenshots: (VSBuffer | undefined)[]];

export function serializeBrowserViewInfo(info: IBrowserViewInfo): [IBrowserViewSerializedInfo, VSBuffer | undefined] {
	const { lastScreenshot, ...state } = info.state;
	return [{ ...info, state }, lastScreenshot];
}

export function reviveBrowserViewInfo(info: IBrowserViewSerializedInfo, lastScreenshot: VSBuffer | undefined): IBrowserViewInfo {
	return { ...info, state: { ...info.state, lastScreenshot } };
}

export interface IBrowserViewService {
	setSessionNetworkRestrictions(sessionId: string, restrictions: ISandboxNetworkRestrictions): Promise<void>;
	/** Read-only accessibility snapshot that does not grant agent access. */
	getAccessibilitySnapshot(id: string, expectedHostWindowId: number): Promise<IBrowserViewAccessibilitySnapshot>;

	/** Subscribe once per workbench; the first event is its current snapshot, followed by live changes. */
	onDynamicBrowserViewEvent(windowId: number): Event<BrowserViewEvent>;

	/**
	 * Get all known browser views with their ownership and state information.
	 */
	getBrowserViews(windowId?: number): Promise<IBrowserViewInfo[]>;

	/**
	 * Get or create a browser view instance.
	 *
	 * @param id The browser view identifier
	 * @param options Creation options. If a view with the given ID already exists, these options are ignored.
	 */
	getOrCreateBrowserView(id: string, options: IBrowserViewCreateOptions): Promise<IBrowserViewInfo>;

	/**
	 * Destroy a browser view instance
	 * @param id The browser view identifier
	 */
	destroyBrowserView(id: string): Promise<void>;

	/**
	 * Update the owner of an existing browser view.
	 */
	setOwner(id: string, owner: IBrowserViewOwner): Promise<void>;

	/**
	 * Get the state of an existing browser view by ID, or throw if it doesn't exist
	 * @param id The browser view identifier
	 * @return The state of the browser view for the given ID
	 * @throws If no browser view exists for the given ID
	 */
	getState(id: string): Promise<IBrowserViewState>;

	/**
	 * Adds an audience or, when disabled, removes every audience matching it.
	 */
	setAudience(id: string, audience: IBrowserViewAudience, enabled: boolean): Promise<void>;

	/**
	 * Update the bounds of a browser view
	 * @param id The browser view identifier
	 * @param bounds The new bounds for the view
	 */
	layout(id: string, bounds: IBrowserViewBounds): Promise<void>;

	/**
	 * Set the visibility of a browser view
	 * @param id The browser view identifier
	 * @param visible Whether the view should be visible
	 */
	setVisible(id: string, visible: boolean): Promise<void>;

	/**
	 * Navigate the browser view to a URL
	 * @param id The browser view identifier
	 * @param url The URL to navigate to
	 */
	loadURL(id: string, url: string): Promise<void>;

	/**
	 * Get the current URL of a browser view
	 * @param id The browser view identifier
	 */
	getURL(id: string): Promise<string>;

	/**
	 * Go back in navigation history
	 * @param id The browser view identifier
	 */
	goBack(id: string): Promise<void>;

	/**
	 * Go forward in navigation history
	 * @param id The browser view identifier
	 */
	goForward(id: string): Promise<void>;

	/**
	 * Reload the current page
	 * @param id The browser view identifier
	 * @param hard Whether to do a hard reload (bypassing cache)
	 */
	reload(id: string, hard?: boolean): Promise<void>;

	/**
	 * Toggle developer tools for the browser view.
	 * @param id The browser view identifier
	 */
	toggleDevTools(id: string): Promise<void>;

	/**
	 * Check if the view can go back
	 * @param id The browser view identifier
	 */
	canGoBack(id: string): Promise<boolean>;

	/**
	 * Check if the view can go forward
	 * @param id The browser view identifier
	 */
	canGoForward(id: string): Promise<boolean>;

	/**
	 * Capture a screenshot of the browser view
	 * @param id The browser view identifier
	 * @param options Screenshot options (quality and rect)
	 * @returns Screenshot as a buffer
	 */
	captureScreenshot(id: string, options?: IBrowserViewCaptureScreenshotOptions): Promise<VSBuffer>;

	/**
	 * Focus the browser view
	 * @param id The browser view identifier
	 * @param force Whether to force focus even if the view's window is not focused.
	 */
	focus(id: string, force?: boolean): Promise<void>;

	/**
	 * Find text in the browser view's page
	 * @param id The browser view identifier
	 * @param text The text to search for
	 * @param options Find options (forward direction, find next)
	 */
	findInPage(id: string, text: string, options?: IBrowserViewFindInPageOptions): Promise<void>;

	/**
	 * Stop the find in page session
	 * @param id The browser view identifier
	 * @param keepSelection Whether to keep the current selection
	 */
	stopFindInPage(id: string, keepSelection?: boolean): Promise<void>;

	/**
	 * Get the currently selected text in the browser view.
	 * Returns immediately with empty string if the page is still loading.
	 * @param id The browser view identifier
	 * @returns The selected text, or empty string if no selection or page is loading
	 */
	getSelectedText(id: string): Promise<string>;

	/**
	 * Clear all storage data for the global browser session
	 */
	clearGlobalStorage(): Promise<void>;

	/**
	 * Clear all storage data for a specific workspace browser session,
	 * including every partition selected by an affinity within it
	 * @param workspaceId The workspace identifier
	 */
	clearWorkspaceStorage(workspaceId: string): Promise<void>;

	/**
	 * Clear storage data for a specific browser view
	 * @param id The browser view identifier
	 */
	clearStorage(id: string): Promise<void>;

	/** Set the browser zoom index (independent from VS Code zoom). */
	setBrowserZoomIndex(id: string, zoomIndex: number): Promise<void>;

	/** Set or clear the active device profile for a browser view. */
	setDeviceEmulation(id: string, device: IBrowserDeviceProfile | undefined): Promise<void>;

	/** Override the view's color scheme, or clear the override to follow the view's default. */
	setColorScheme(id: string, scheme: 'light' | 'dark' | undefined): Promise<void>;

	/**
	 * Trust a certificate for a given host in the browser view's session.
	 * The page will be automatically reloaded after trusting.
	 * @param id The browser view identifier
	 * @param host The hostname that presented the certificate
	 * @param fingerprint The SHA-256 fingerprint of the certificate to trust
	 */
	trustCertificate(id: string, host: string, fingerprint: string): Promise<void>;

	/**
	 * Revoke trust for a previously trusted certificate.
	 * The browser view will be automatically closed after revoking.
	 * @param id The browser view identifier
	 * @param host The hostname to revoke the certificate for
	 * @param fingerprint The SHA-256 fingerprint of the certificate to revoke
	 */
	untrustCertificate(id: string, host: string, fingerprint: string): Promise<void>;

	/**
	 * Delete entries from this view's session history.
	 * @param id The browser view identifier
	 * @param entryIds The IDs of the history entries to delete. If omitted, deletes all history.
	 */
	deleteBrowserHistory(id: string, entryIds?: readonly number[]): Promise<void>;

	/**
	 * Record permission decisions for an origin in this view's session. This is
	 * the single write API for permissions: it is used both by the management UI
	 * and to answer an outstanding {@link onDynamicDidRequestPermission} prompt.
	 * Recording a decision for a category auto-resolves any pending request for
	 * that (origin, category). The only values ever stored are `'allow'` and
	 * `'deny'`; passing a `null` decision clears the saved choice, falling back
	 * to the category default. Changes are persisted immediately.
	 *
	 * @param id The browser view identifier
	 * @param origin The origin (URL or origin string) to record decisions for
	 * @param grants The per-category decisions to record
	 */
	setPermissions(id: string, origin: string, grants: readonly IPermissionCategoryState[]): Promise<void>;

	/**
	 * Answer an in-progress hardware-device chooser raised via
	 * {@link onDynamicDidRequestPermission} (its `device` payload). Pass the
	 * chosen `deviceId`, or `null` to cancel the chooser.
	 *
	 * @param id The browser view identifier
	 * @param requestId The device request to answer
	 * @param deviceId The selected device id, or `null` to cancel
	 */
	selectDevice(id: string, requestId: string, deviceId: string | null): Promise<void>;

	/** Answer the current browser dialog, identified by its request ID. */
	respondToDialog(id: string, requestId: string, response: IBrowserViewDialogResponse): Promise<void>;

	/**
	 * Get captured console logs for a browser view.
	 * Console messages are automatically captured from the moment the view is created.
	 * @param id The browser view identifier
	 * @returns The captured console logs as a single string
	 */
	getConsoleLogs(id: string): Promise<string>;

	/**
	 * Toggle element selection mode in a browser view.
	 * Element selections are delivered via {@link onDynamicDidSelectElement}.
	 * State changes are delivered via {@link onDynamicDidChangeElementSelectionState}.
	 *
	 * @param id The browser view identifier
	 * @param enabled Whether to enable or disable. Omit to toggle.
	 * @param options Options to update while enabling or continuing element selection.
	 */
	toggleElementSelection(id: string, enabled?: boolean, options?: IBrowserElementSelectionOptions): Promise<void>;

	/**
	 * Synchronize the element comments displayed in a browser view.
	 *
	 * @param id The browser view identifier
	 * @param update The comment state to synchronize
	 */
	setElementComments(id: string, update: IBrowserElementCommentsUpdate): Promise<void>;

	/**
	 * Toggle drag-to-select area picking on the top frame of a browser view.
	 * The pick result (rectangle, or `undefined` on cancellation) is delivered via
	 * {@link onDynamicDidPickArea}. UI toggle state is delivered via
	 * {@link onDynamicDidChangeAreaSelectionActive}.
	 *
	 * @param id The browser view identifier
	 * @param enabled Whether to enable or disable. Omit to toggle.
	 */
	toggleAreaSelection(id: string, enabled?: boolean): Promise<void>;

	/**
	 * Replace the calling window's configuration for the browser views it owns.
	 *
	 * @param windowId The calling window's `vscodeWindowId`.
	 * @param config The configuration to apply.
	 */
	updateWindowConfiguration(windowId: number, config: IBrowserViewWindowConfiguration): Promise<void>;
}
