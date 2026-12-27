/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../../../../base/browser/dom.js';
import { IMouseWheelEvent } from '../../../../../../../base/browser/mouseEvent.js';
import { softAssertNever } from '../../../../../../../base/common/assert.js';
import { DeferredPromise, disposableTimeout } from '../../../../../../../base/common/async.js';
import { decodeBase64 } from '../../../../../../../base/common/buffer.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../../../base/common/cancellation.js';
import { CancellationError } from '../../../../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../../../../base/common/event.js';
import { hash } from '../../../../../../../base/common/hash.js';
import { MarkdownString } from '../../../../../../../base/common/htmlContent.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../../../../base/common/lifecycle.js';
import { autorun, autorunSelfDisposable, constObservable, IObservable, observableFromEvent, observableValue, transaction } from '../../../../../../../base/common/observable.js';
import { basename } from '../../../../../../../base/common/resources.js';
import { isFalsyOrWhitespace } from '../../../../../../../base/common/strings.js';
import { hasKey, isDefined } from '../../../../../../../base/common/types.js';
import { URI } from '../../../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../../../base/common/uuid.js';
import { localize } from '../../../../../../../nls.js';
import { toAgentHostUri } from '../../../../../../../platform/agentHost/common/agentHostUri.js';
import { McpServerStatus } from '../../../../../../../platform/agentHost/common/state/protocol/state.js';
import { IInstantiationService } from '../../../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../../../platform/log/common/log.js';
import { IOpenerService } from '../../../../../../../platform/opener/common/opener.js';
import { IProductService } from '../../../../../../../platform/product/common/productService.js';
import { IStorageService } from '../../../../../../../platform/storage/common/storage.js';

import { IEditorService } from '../../../../../../services/editor/common/editorService.js';
import { IMcpAppResourceContent, McpToolCallUI } from '../../../../../mcp/browser/mcpToolCallUI.js';
import { McpResourceURI } from '../../../../../mcp/common/mcpTypes.js';
import { MCP } from '../../../../../mcp/common/modelContextProtocol.js';
import { McpApps } from '../../../../../mcp/common/modelContextProtocolApps.js';
import { IOverlayWebview, IWebviewService, WebviewContentPurpose, WebviewOriginStore } from '../../../../../webview/browser/webview.js';
import { IChatRequestVariableEntry } from '../../../../common/attachments/chatVariableEntries.js';
import { IChatToolInvocation, IChatToolInvocationSerialized } from '../../../../common/chatService/chatService.js';
import { IChatResponseResourceFileSystemProvider } from '../../../../common/widget/chatResponseResourceFileSystemProvider.js';
import { isToolResultInputOutputDetails, IToolResult } from '../../../../common/tools/languageModelToolsService.js';
import { IAgentHostCustomizationService } from '../../../agentSessions/agentHost/agentHostCustomizationService.js';
import { IAgentHostMcpAppToolProvider, IAgentHostMcpAppToolsService } from '../../../agentSessions/agentHost/agentHostMcpAppToolsService.js';
import { IChatWidgetService } from '../../../chat.js';
import { IChatCollapsibleIODataPart } from '../chatToolInputOutputContentPart.js';
import { ChatMcpAppEditorInput } from './chatMcpAppEditor.js';
import { IMcpAppRenderData } from './chatMcpAppSubPart.js';

/**
 * Schemes a CSP source in an MCP App's domain lists may carry.
 *
 * The MCP Apps schema documents `connectDomains`, `resourceDomains` and
 * `frameDomains` as origins and `baseUriDomains` as base URIs. `data:` and
 * `blob:` are not origins, but they hold content the app already has and reach
 * nothing outside the frame.
 */
const mcpAppCspSourceSchemes = new Set(['http', 'https', 'ws', 'wss', 'data', 'blob']);

/**
 * Keeps the entries of a server supplied CSP domain list whose scheme is allowed.
 *
 * These lists widen the policy the MCP App frame runs under, so an entry naming
 * a privileged application scheme would grant the frame reach that the sandbox
 * is there to withhold, and no such scheme is an origin in the sense the schema
 * describes. Entries carrying any other scheme are dropped rather than the whole
 * list being refused, so one bad entry does not cost an app the rest of its policy.
 *
 * A source with no scheme is a host source (`example.com`, `*.example.com`,
 * `example.com:443`, `*`) or a quoted keyword (`'self'`), and is left alone. A port
 * is not mistaken for a scheme: a scheme source is either `scheme:` on its own or
 * followed by `//`.
 */
export function toNetworkOrigins(domains: readonly string[] | undefined): string[] | undefined {
	return domains?.filter(domain => {
		// The list is JSON from the server and is not validated before this.
		if (typeof domain !== 'string') {
			return false;
		}

		const source = domain.trim();
		// Whitespace and `;` would let one entry add further sources or directives to the policy.
		if (!source || /[\s;]/.test(source)) {
			return false;
		}

		const scheme = /^([a-zA-Z][a-zA-Z0-9+.-]*):(\/\/)?$|^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//.exec(source);
		if (!scheme) {
			return true;
		}

		return mcpAppCspSourceSchemes.has((scheme[1] ?? scheme[3]).toLowerCase());
	});
}

/** Storage key for persistent webview origins */
const ORIGIN_STORE_KEY = 'chatMcpApp.origins';

/**
 * Load state for the MCP App model.
 */
export type McpAppLoadState =
	| { readonly status: 'loading' }
	| { readonly status: 'unavailable' }
	| { readonly status: 'loaded' }
	| { readonly status: 'error'; readonly error: Error };

/** Dimensions supplied by the latest view attached to an MCP App. */
export interface IMcpAppLayout {
	readonly targetWindow: ReturnType<typeof dom.getWindow>;
	readonly maxHeight: IObservable<number>;
	readonly currentWidth: IObservable<number>;
	/** Element the app overlay is clipped to; defaults to the nearest scrollable element. */
	readonly clippingContainer?: HTMLElement;
}

/**
 * Model that owns an MCP App webview and all its state/logic.
 * The overlay is claimed lazily and retains hidden iframe context while providing tools or displayed fullscreen.
 */
export class ChatMcpAppModel extends Disposable implements IAgentHostMcpAppToolProvider {
	private static readonly heightCache = new WeakMap<IChatToolInvocation | IChatToolInvocationSerialized, number>();

	/**
	 * In-memory origin map for agent-host MCP servers. Agent-host server
	 * ids embed the session id, so they're effectively single-use across
	 * VS Code restarts — using {@link WebviewOriginStore} for them would
	 * accumulate one persisted entry per agent-host session forever. The
	 * in-memory map keeps origins stable for the lifetime of the app
	 * (enough for webview state to persist across re-renders) without
	 * touching application storage.
	 */
	private static readonly _agentHostOrigins = new Map<string, string>();

	/** In-flight agent-host MCP server starts, so apps sharing a server start it once. */
	private static readonly _pendingServerStarts = new Map<string, Promise<void>>();

	/** Whether this app already started its stopped server after a failed load. */
	private _didAutoStartServer = false;

	/** Origin store for persistent webview origins per server (local MCP only) */
	private readonly _originStore: WebviewOriginStore;

	private readonly _webview: IOverlayWebview;
	private readonly _layout = observableValue<Pick<IMcpAppLayout, 'maxHeight' | 'currentWidth'> | undefined>(this, undefined);
	private _attachment: { readonly container: HTMLElement; readonly clippingContainer?: HTMLElement; visible: boolean } | undefined;
	private _overlayWindow: ReturnType<typeof dom.getWindow> | undefined;
	private _webviewClaimed = false;
	private _webviewContextAlive = false;
	private _hiddenRetentionEnabled = true;
	private _retainContextUntilClaim = false;
	private readonly _editorInput = this._register(new MutableDisposable<ChatMcpAppEditorInput>());
	private readonly _editorInputListener = this._register(new MutableDisposable());
	private readonly _displayMode = observableValue<McpApps.McpUiDisplayMode>(this, 'inline');
	/** How the app is currently displayed. */
	public readonly displayMode: IObservable<McpApps.McpUiDisplayMode> = this._displayMode;
	/** Display modes the current app instance accepts, or `undefined` before it initializes. */
	private readonly _availableDisplayModes = observableValue<readonly McpApps.McpUiDisplayMode[] | undefined>(this, undefined);
	/** Whether the current app instance accepts fullscreen, either explicitly or by not declaring any display modes. */
	public readonly canFullscreen: IObservable<boolean> = this._availableDisplayModes.map(modes => modes?.includes('fullscreen') ?? false);
	private _appTitle: string | undefined;
	private readonly _appDisposables = this._register(new DisposableStore());
	private _hasAttached = false;
	private _appInitialized = false;
	private _appProvidesTools = false;
	private _toolsGeneration = 0;
	private readonly _toolsRefreshCts = this._register(new MutableDisposable<CancellationTokenSource>());
	private _nextRequestId = 0;
	private readonly _pendingRequests = new Map<MCP.RequestId, DeferredPromise<MCP.Result>>();
	private readonly _tools = observableValue<readonly MCP.Tool[]>(this, []);
	public readonly tools: IObservable<readonly MCP.Tool[]> = this._tools;

	/** Tool call UI for loading resources and proxying calls */
	private readonly _mcpToolCallUI: McpToolCallUI;

	/** Cancellation source for async operations */
	private readonly _disposeCts = this._register(new CancellationTokenSource());

	/** Whether ui/initialize has been called and capabilities announced */
	private _announcedCapabilities = false;

	/** Latest CSP used for the frame */
	private _latestCsp: McpApps.McpUiResourceCsp | undefined = undefined;

	/** Current height of the webview */
	private _height: number;

	/** The persistent webview origin */
	private readonly _webviewOrigin: string;

	/** Observable for load state */
	private readonly _loadState = observableValue<McpAppLoadState>(this, { status: 'loading' });
	public readonly loadState: IObservable<McpAppLoadState> = this._loadState;

	public readonly server: IObservable<ReturnType<IAgentHostCustomizationService['getMcpServers']>[number] | undefined>;

	/** Event fired when height changes */
	private readonly _onDidChangeHeight = this._register(new Emitter<void>());
	public readonly onDidChangeHeight: Event<void> = this._onDidChangeHeight.event;

	/** Accumulated download resource parts from ui/download-file calls */
	private readonly _downloadParts = observableValue<IChatCollapsibleIODataPart[]>(this, []);
	public readonly downloadParts: IObservable<IChatCollapsibleIODataPart[]> = this._downloadParts;

	/** Full host context for the MCP App */
	public readonly hostContext: IObservable<McpApps.McpUiHostContext>;

	constructor(
		public readonly toolInvocation: IChatToolInvocation | IChatToolInvocationSerialized,
		public readonly renderData: IMcpAppRenderData,
		private readonly _createIntersectionObserver: (callback: IntersectionObserverCallback, targetWindow: ReturnType<typeof dom.getWindow>) => IntersectionObserver = (callback, targetWindow) => new targetWindow.IntersectionObserver(callback),
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
		@IChatWidgetService private readonly _chatWidgetService: IChatWidgetService,
		@IWebviewService private readonly _webviewService: IWebviewService,
		@IStorageService storageService: IStorageService,
		@IChatResponseResourceFileSystemProvider private readonly _chatResponseResourceFsProvider: IChatResponseResourceFileSystemProvider,
		@ILogService private readonly _logService: ILogService,
		@IProductService private readonly _productService: IProductService,
		@IOpenerService private readonly _openerService: IOpenerService,
		@IAgentHostCustomizationService agentHostCustomizationService: IAgentHostCustomizationService,
		@IAgentHostMcpAppToolsService private readonly _mcpAppToolsService: IAgentHostMcpAppToolsService,
		@IEditorService private readonly _editorService: IEditorService,
	) {
		super();

		this._originStore = new WebviewOriginStore(ORIGIN_STORE_KEY, storageService);
		this._webviewOrigin = this._computeWebviewOrigin();
		this._mcpToolCallUI = this._register(this._instantiationService.createInstance(McpToolCallUI, renderData));
		this._height = ChatMcpAppModel.heightCache.get(this.toolInvocation) ?? 300;

		this._webview = this._register(this._webviewService.createWebviewOverlay({
			origin: this._webviewOrigin,
			title: localize('mcpAppTitle', "MCP App"),
			options: {
				purpose: WebviewContentPurpose.ChatOutputItem,
				enableFindWidget: false,
				disableServiceWorker: true,
			},
			contentOptions: {
				allowMultipleAPIAcquire: true,
				allowScripts: true,
				allowForms: true,
			},
			extension: undefined,
		}));
		if (renderData.kind === 'agentHost') {
			this._register(this._mcpAppToolsService.registerApp(renderData.sessionResource, this));
		}

		// Build host context observable
		this.hostContext = this._mcpToolCallUI.hostContext.map((context, reader) => {
			const layout = this._layout.read(reader);
			const displayMode = this._displayMode.read(reader);
			return {
				...context,
				displayMode,
				containerDimensions: layout ? {
					width: layout.currentWidth.read(reader),
					...(displayMode === 'fullscreen' ? { height: layout.maxHeight.read(reader) } : { maxHeight: layout.maxHeight.read(reader) }),
				} : undefined,
				toolCall: {
					toolCallId: this.toolInvocation.toolCallId,
					toolName: this.toolInvocation.toolId,
				},
			};
		});

		// Set up host context change notifications
		this._register(autorun(reader => {
			const context = this.hostContext.read(reader);
			if (this._announcedCapabilities) {
				this._sendNotification({
					method: 'ui/notifications/host-context-changed',
					params: context
				});
			}
		}));

		// Set up message handling
		this._register(this._webview.onMessage(async ({ message }) => {
			await this._handleWebviewMessage(message as McpApps.AppMessage);
		}));

		this._register(this._mcpToolCallUI.onNotification(n => {
			if (!this._announcedCapabilities) {
				return;
			}
			this._webview.postMessage({ jsonrpc: '2.0', method: n.method, params: n.params });
		}));

		this.server = observableFromEvent(this, agentHostCustomizationService.onDidChangeCustomizations, () => {
			if (renderData.kind !== 'agentHost' || !renderData.serverName) {
				return undefined;
			}
			return agentHostCustomizationService.getMcpServers(renderData.sessionResource).find(server => server.name === renderData.serverName);
		});
		const serverStatus = this.server.map(server => server?.status);
		this._register(autorun(reader => {
			serverStatus.read(reader);
			// Only status changes auto-retry an unavailable load, not other customization updates.
			if (this._loadState.read(undefined).status === 'unavailable') {
				this.retry();
			}
		}));
	}

	/**
	 * Gets the current height of the webview.
	 */
	public get height(): number {
		return this._height;
	}

	/** The title or name provided by the current app instance during initialization. */
	public get appTitle(): string | undefined {
		return this._appTitle;
	}

	/**
	 * Moves the app into an editor ('fullscreen'), or reveals and focuses that editor if it is already open,
	 * or closes the editor and returns the app inline ('inline'). Unsupported/undeclared modes leave the mode unchanged.
	 * Resolves to the resulting display mode.
	 */
	public async setDisplayMode(mode: McpApps.McpUiDisplayMode): Promise<McpApps.McpUiDisplayMode> {
		if (this._disposeCts.token.isCancellationRequested || (mode !== 'inline' && mode !== 'fullscreen')) {
			return this._displayMode.get();
		}
		if (mode === 'inline') {
			const availableModes = this._availableDisplayModes.get();
			if (!availableModes?.length || availableModes.includes(mode)) {
				this._editorInput.value?.dispose();
			}
			return this._displayMode.get();
		}

		let input = this._editorInput.value;
		const created = !input;
		if (!input) {
			if (!this.canFullscreen.get()) {
				return this._displayMode.get();
			}
			const reference = this._mcpAppToolsService.acquire(this.renderData, this.toolInvocation.toolCallId, () => {
				// The inline view must have acquired this model before it can open an editor.
				throw new Error('MCP App model must be acquired before opening its editor');
			});
			input = this._editorInput.value = new ChatMcpAppEditorInput(reference);
			this._editorInputListener.value = input.onWillDispose(() => {
				this._editorInput.clearAndLeak();
				this._editorInputListener.clear();
				// Keep the iframe alive until the inline attachment has reclaimed it.
				this._retainContextUntilClaim = true;
				this._displayMode.set('inline', undefined);
			});
			// Retain the iframe before the inline view detaches so the editor can reclaim it without reloading.
			this._updateRetention(true);
			this._displayMode.set('fullscreen', undefined);
		}
		try {
			if (!await this._editorService.openEditor(input, { pinned: true }) && created) {
				input.dispose();
			}
		} catch (error) {
			if (created) {
				input.dispose();
			}
			this._logService.error('[MCP App] Failed to open app editor', error);
		}
		return this._displayMode.get();
	}

	/** Fires when the app's webview receives focus. */
	public get onDidFocus(): Event<void> {
		return this._webview.onDidFocus;
	}

	/** Focuses the app's webview. */
	public focus(): void {
		this._webview.focus();
	}

	/** Attaches the app to a view without transferring ownership of its webview. */
	public attach(container: HTMLElement, layout: IMcpAppLayout): IDisposable {
		const store = new DisposableStore();
		const attachment = { container, clippingContainer: layout.clippingContainer, visible: false };
		this._attachment = attachment;
		// Only keep the dimensions: observable loggers walk stored values, and the window exposes cross-origin frames.
		this._layout.set({ maxHeight: layout.maxHeight, currentWidth: layout.currentWidth }, undefined);
		const targetWindow = layout.targetWindow;
		this._releaseWebview();
		const observer = this._createIntersectionObserver(entries => {
			if (this._attachment !== attachment || this._disposeCts.token.isCancellationRequested) {
				return;
			}
			attachment.visible = entries.some(entry => entry.isIntersecting) && container.isConnected && container.checkVisibility();
			if (attachment.visible) {
				this._claimWebview(attachment, targetWindow);
			} else {
				this._releaseWebview();
			}
		}, targetWindow);
		store.add(toDisposable(() => observer.disconnect()));
		observer.observe(container);
		store.add(toDisposable(() => {
			if (this._attachment === attachment) {
				this._attachment = undefined;
				this._layout.set({
					maxHeight: constObservable(layout.maxHeight.get()),
					currentWidth: constObservable(layout.currentWidth.get()),
				}, undefined);
				this._releaseWebview();
			}
		}));
		if (!this._hasAttached) {
			this._hasAttached = true;
			void this._loadContent();
		}
		return store;
	}

	public remount(): void {
		if (this._attachment?.visible) {
			const container = this._attachment.container;
			if (container.isConnected && container.checkVisibility()) {
				this._webview.setAnchorElement(container, this._getClippingContainer(this._attachment));
			} else {
				this._attachment.visible = false;
				this._releaseWebview();
			}
		}
	}

	private _getClippingContainer(attachment: { readonly container: HTMLElement; readonly clippingContainer?: HTMLElement }): HTMLElement | undefined {
		return attachment.clippingContainer ?? dom.findParentWithClass(attachment.container, 'monaco-scrollable-element') ?? undefined;
	}

	private _claimWebview(attachment: { readonly container: HTMLElement; readonly clippingContainer?: HTMLElement }, targetWindow: ReturnType<typeof dom.getWindow>): void {
		if (this._overlayWindow && this._overlayWindow !== targetWindow) {
			this._resetApp();
		}
		this._overlayWindow = targetWindow;
		this._webview.claim(this, targetWindow, undefined);
		this._webviewClaimed = true;
		this._webviewContextAlive = true;
		this._retainContextUntilClaim = false;
		this._updateRetention(this._shouldRetainContext());
		this._webview.setAnchorElement(attachment.container, this._getClippingContainer(attachment));
	}

	private _releaseWebview(): void {
		if (!this._webviewClaimed) {
			return;
		}
		this._webview.release(this);
		this._webviewClaimed = false;
		if (!this._webview.options.retainContextWhenHidden) {
			this._webviewContextAlive = false;
			this._resetApp();
		}
	}

	private _setTools(tools: readonly MCP.Tool[]): void {
		if (this._updateRetention(this._shouldRetainContext(tools))) {
			this._resetApp();
		} else {
			this._tools.set(tools, undefined);
		}
	}

	/** Updates hidden-frame eligibility without interrupting a visible app or disposing its view model. */
	public setHiddenRetentionEnabled(enabled: boolean): void {
		this._hiddenRetentionEnabled = enabled;
		if (this._updateRetention(this._shouldRetainContext())) {
			this._resetApp();
		}
	}

	private _shouldRetainContext(tools = this._tools.get()): boolean {
		return (this._hiddenRetentionEnabled && tools.length > 0) || this._displayMode.get() === 'fullscreen';
	}

	/** Returns whether disabling retention destroyed an already-hidden iframe. */
	private _updateRetention(retainContextWhenHidden: boolean): boolean {
		if (!retainContextWhenHidden && (this._editorInput.value || this._retainContextUntilClaim)) {
			return false;
		}
		this._webview.options = { ...this._webview.options, retainContextWhenHidden };
		if (!retainContextWhenHidden && this._webviewContextAlive && !this._webviewClaimed && this._overlayWindow) {
			// A released overlay must be reclaimed before release can destroy its retained iframe.
			this._webview.claim(this, this._overlayWindow, undefined);
			this._webview.release(this);
			this._webviewContextAlive = false;
			return true;
		}
		return false;
	}

	/**
	 * Retries loading the MCP App content.
	 */
	public retry(): void {
		if (this._loadState.get().status === 'loading' || this._disposeCts.token.isCancellationRequested) {
			return;
		}
		this._loadState.set({ status: 'loading' }, undefined);
		this._loadContent();
	}

	/**
	 * Starts the agent-host MCP server that serves this app. A successful
	 * start changes the server status, which retries the load.
	 */
	public startServer(): Promise<void> {
		const server = this.server.get();
		if (this.renderData.kind !== 'agentHost' || !server?.enabled || (server.status !== McpServerStatus.Stopped && server.status !== McpServerStatus.Error)) {
			return Promise.resolve();
		}
		const key = `${this.renderData.sessionResource.toString()}\0${server.id}`;
		let pending = ChatMcpAppModel._pendingServerStarts.get(key);
		if (!pending) {
			pending = server.start().finally(() => ChatMcpAppModel._pendingServerStarts.delete(key));
			ChatMcpAppModel._pendingServerStarts.set(key, pending);
		}
		return pending;
	}

	/**
	 * Loads the MCP App content into the webview.
	 */
	private async _loadContent(): Promise<void> {
		this._resetApp();
		const token = this._disposeCts.token;

		try {
			// Load the UI resource from the MCP server
			const resourceContent = await this._mcpToolCallUI.loadResource(token);
			if (token.isCancellationRequested) {
				return;
			}

			// Inject CSP into the HTML
			const htmlWithCsp = this._injectPreamble(resourceContent);

			// Reset the state
			this._announcedCapabilities = false;
			this._latestCsp = resourceContent.csp;

			// Set the HTML content
			this._webview.setHtml(htmlWithCsp);

			this._loadState.set({ status: 'loaded' }, undefined);
		} catch (error) {
			if (token.isCancellationRequested) {
				return;
			}
			if (this.renderData.kind === 'agentHost' && this.renderData.serverName && this.server.get()?.status !== McpServerStatus.Ready) {
				this._logService.trace('[MCP App] Server unavailable while loading app:', error);
				this._loadState.set({ status: 'unavailable' }, undefined);
				// Like local apps, start a stopped server once; a failed server waits for an explicit start.
				if (!this._didAutoStartServer && this.server.get()?.status === McpServerStatus.Stopped) {
					this._didAutoStartServer = true;
					this.startServer().catch(startError => this._logService.warn('[MCP App] Failed to start MCP server:', startError));
				}
			} else {
				this._logService.error('[MCP App] Error loading app:', error);
				this._loadState.set({ status: 'error', error: error as Error }, undefined);
			}
		}
	}

	/**
	 * Injects a Content-Security-Policy meta tag into the HTML.
	 */
	private _injectPreamble({ html, csp }: IMcpAppResourceContent): string {
		// Note: this is not bulletproof against malformed domains. However it does not
		// need to be. The server is the one giving us both the CSP as well as the HTML
		// to render in the iframe. MCP Apps give the CSP separately so that systems that
		// proxy the HTML from a server can set it in a header, but the CSP and the HTML
		// come from the same source and are within the same trust boundary. We only
		// process the CSP enough (escaping HTML special characters) to avoid breaking it.
		//
		// It would certainly be more durable to use `DOMParser.parseFromString` here
		// and operate on the DocumentFragment of the HTML, however (even though keeping
		// it solely as a detached document is safe) this requires making the HTML trusted
		// in the renderer and bypassing various tsec warnings. I consider the string
		// munging here to be the lesser of two evils.
		const cleanDomains = (s: string[] | undefined) => (toNetworkOrigins(s)?.join(' ') || '')
			.replaceAll('&', '&amp;')
			.replaceAll('<', '&lt;')
			.replaceAll('>', '&gt;')
			.replaceAll('"', '&quot;');

		const cspContent = `
			default-src 'none';
			script-src 'self' 'unsafe-inline' 'unsafe-eval' ${cleanDomains(csp?.resourceDomains)};
			style-src 'self' 'unsafe-inline' 'unsafe-eval' ${cleanDomains(csp?.resourceDomains)};
			connect-src 'self' ${cleanDomains(csp?.connectDomains)};
			img-src 'self' data: ${cleanDomains(csp?.resourceDomains)};
			font-src 'self' ${cleanDomains(csp?.resourceDomains)};
			media-src 'self' data: ${cleanDomains(csp?.resourceDomains)};
			frame-src ${cleanDomains(csp?.frameDomains) || `'none'`};
			object-src 'none';
			base-uri ${cleanDomains(csp?.baseUriDomains) || `'self'`};
		`;

		const cspTag = `<meta http-equiv="Content-Security-Policy" content="${cspContent}">`;

		// window.top and window.parent get reset to `window` after the vscode API is made.
		// However, the MCP App SDK by default tries to use these for postMessage. So, wrap them.
		// We also need to wrap the event listeners otherwise the event.source won't match
		// the wrapped window.parent/window.top.
		// https://github.com/microsoft/vscode/blob/2a4c8f5b8a715d45dd2a36778906b5810e4a1905/src/vs/workbench/contrib/webview/browser/pre/index.html#L242-L244
		const postMessageRehoist = `
			<script>(() => {
				const api = acquireVsCodeApi();
				const setMessageSource = (obj, src) => new Proxy(obj, {
					get: (target, prop) => {
						if (prop === 'source')  {
							return src;
						}
						return target[prop];
					}
				});

				const wrappedFns = new WeakMap();

				let patchedPostMessage = (message, transfer) => api.postMessage(message, transfer);
				const wrap = target => new Proxy(target, {
					set: (obj, prop, value) => {
						if (prop === 'postMessage') {
							patchedPostMessage = (message, transfer) => value.call(target, message, transfer);
						} else {
							obj[prop] = value;
						}
						return true;
					},
					get: (obj, prop) => {
						if (prop === 'postMessage') {
							return patchedPostMessage;
						}
						return obj[prop];
					},
				});

				const originalAddEventListener = window.addEventListener.bind(window);
				window.addEventListener = (type, listener, options) => {
					if (type === 'message') {
						const originalListener = listener;
						const wrappedListener = (event) => {
							if (event.origin === document.location.origin && event.source !== window) { event = setMessageSource(event, window.parent); }
							originalListener(event);
						};
						wrappedFns.set(originalListener, wrappedListener);
						listener = wrappedListener;
					}

					return originalAddEventListener(type, listener, options);
				};

				const originalRemoveEventListener = window.removeEventListener.bind(window);
				window.removeEventListener = (type, listener, options) => {
					const wrappedListener = wrappedFns.get(listener) || listener;
					return originalRemoveEventListener(type, wrappedListener, options);
				};

				window.parent = wrap(window.parent);

				// Scroll boundary detection: bubble wheel events to parent when at scroll boundaries
				const shouldBubbleScroll = (event) => {
					// First check element-level scrolling (for elements with overflow: auto/scroll)
					for (let node = event.target; node; node = node.parentNode) {
						if (!(node instanceof Element)) {
							continue;
						}

						// Skip HTML and BODY - we check document-level scroll separately
						if (node === document.documentElement || node === document.body) {
							continue;
						}

						// Check if the element can actually scroll
						const overflow = window.getComputedStyle(node).overflowY;
						if (overflow === 'hidden' || overflow === 'visible') {
							continue;
						}

						// Scroll up: if there's content above (scrollTop > 0), don't bubble
						if (event.deltaY < 0 && node.scrollTop > 0) {
							return false;
						}

						// Scroll down: if there's content below, don't bubble
						if (event.deltaY > 0 && node.scrollTop + node.clientHeight < node.scrollHeight) {
							// Account for rounding: scrollTop isn't rounded but scrollHeight/clientHeight are
							if (node.scrollHeight - node.scrollTop - node.clientHeight < 2) {
								continue;
							}
							return false;
						}
					}

					// Check document-level scrolling (works even with overflow: visible on html/body)
					const docEl = document.documentElement;
					const scrollTop = window.scrollY || docEl.scrollTop || document.body.scrollTop || 0;
					const scrollHeight = Math.max(docEl.scrollHeight, document.body.scrollHeight);
					const clientHeight = docEl.clientHeight;
					const scrollableDistance = scrollHeight - clientHeight;

					if (scrollableDistance > 2) {
						// Document is scrollable
						if (event.deltaY < 0 && scrollTop > 0) {
							return false;
						}
						if (event.deltaY > 0 && scrollTop < scrollableDistance - 2) {
							return false;
						}
					}

					return true;
				};

				window.addEventListener('wheel', (event) => {
					if (event.defaultPrevented || !shouldBubbleScroll(event)) {
						return;
					}
					api.postMessage({
						method: 'ui/notifications/sandbox-wheel',
						params: {
							deltaMode: event.deltaMode,
							deltaX: event.deltaX,
							deltaY: event.deltaY,
							deltaZ: event.deltaZ,
						}
					});
				}, { passive: true });
			})();</script>
		`;

		// Webviews pad the body by default, but MCP Apps expect to fill their container edge to edge.
		// Overriding within the same layer keeps any padding the app sets itself.
		const resetPadding = '<style>@layer vscode-default { body { padding: 0; } }</style>';

		return this._prependToHead(html, cspTag + resetPadding + postMessageRehoist);
	}

	private _prependToHead(html: string, content: string): string {
		// Try to inject into <head>
		const headMatch = html.match(/<head[^>]*>/i);
		if (headMatch) {
			const insertIndex = headMatch.index! + headMatch[0].length;
			return html.slice(0, insertIndex) + '\n' + content + html.slice(insertIndex);
		}

		// If no <head>, try to inject after <html>
		const htmlMatch = html.match(/<html[^>]*>/i);
		if (htmlMatch) {
			const insertIndex = htmlMatch.index! + htmlMatch[0].length;
			return html.slice(0, insertIndex) + '\n<head>' + content + '</head>' + html.slice(insertIndex);
		}

		// If no <html>, prepend
		return `<!DOCTYPE html><html><head>${content}</head><body>${html}</body></html>`;
	}

	/**
	 * Handles incoming JSON-RPC messages from the webview.
	 */
	private async _handleWebviewMessage(message: McpApps.AppMessage): Promise<void> {
		if (this._disposeCts.token.isCancellationRequested) {
			return;
		}
		if (!hasKey(message, { method: true })) {
			const pending = message.id === undefined ? undefined : this._pendingRequests.get(message.id);
			if (!pending) {
				this._logService.trace('[MCP App] Ignoring response with unknown request id', message.id);
			} else {
				this._pendingRequests.delete(message.id!);
				if (hasKey(message, { error: true })) {
					await pending.error(new Error(message.error.message));
				} else {
					await pending.complete(message.result);
				}
			}
			return;
		}
		const request = message;
		const token = this._disposeCts.token;

		try {
			let result: McpApps.HostResult = {};

			switch (request.method) {
				case 'ui/initialize':
					this._resetApp();
					if (!this._webviewContextAlive) {
						return;
					}
					result = await this._handleInitialize(request.params);
					break;

				case 'tools/call':
					result = await this._handleToolsCall(request.params, token);
					break;

				case 'resources/read':
					result = await this._handleResourcesRead(request.params, token);
					break;

				case 'sampling/createMessage':
					result = await this._handleSamplingCreateMessage(request.params, token);
					break;

				case 'ping':
					break;

				case 'ui/notifications/size-changed':
					this._handleSizeChanged(request.params);
					break;

				case 'ui/open-link':
					result = await this._handleOpenLink(request.params);
					break;

				case 'ui/download-file':
					result = await this._handleDownloadFile(request.params);
					break;

				case 'ui/request-display-mode':
					result = { mode: await this.setDisplayMode(request.params.mode) } satisfies McpApps.McpUiRequestDisplayModeResult;
					break;

				case 'ui/notifications/initialized':
					this._appInitialized = this._announcedCapabilities;
					await this._refreshTools();
					break;

				case 'notifications/tools/list_changed':
					await this._refreshTools();
					break;

				case 'ui/message':
					result = await this._handleUiMessage(request.params);
					break;

				case 'ui/update-model-context':
					result = await this._handleUpdateModelContext(request.params);
					break;

				case 'notifications/message':
					await this._mcpToolCallUI.log(request.params);
					break;

				case 'ui/notifications/sandbox-wheel':
					this._handleSandboxWheel(request.params);
					break;

				default: {
					softAssertNever(request);
					const cast = request as MCP.JSONRPCRequest;
					if (cast.id !== undefined) {
						await this._sendError(cast.id, -32601, `Method not found: ${cast.method}`);
					}
					return;
				}
			}

			// Send response if this was a request (has id)
			if (hasKey(request, { id: true })) {
				await this._sendResponse(request.id, result);
			}

		} catch (error) {
			this._logService.error(`[MCP App] Error handling ${request.method}:`, error);
			if (hasKey(request, { id: true })) {
				const message = error instanceof Error ? error.message : String(error);
				await this._sendError(request.id, -32000, message);
			}
		}
	}

	/**
	 * Handles the ui/initialize request from the MCP App View.
	 */
	private async _handleInitialize(params: McpApps.McpUiInitializeRequest['params']): Promise<McpApps.McpUiInitializeResult> {
		// Apps that don't declare display modes may be switched to any mode the host supports.
		this._availableDisplayModes.set(params.appCapabilities?.availableDisplayModes ?? ['inline', 'fullscreen'], undefined);
		this._appTitle = params.appInfo.title ?? params.appInfo.name;
		this._announcedCapabilities = true;
		this._appProvidesTools = this.renderData.kind === 'agentHost' && params.appCapabilities?.tools !== undefined;

		// "Host MUST send this notification with the complete tool arguments after the Guest UI's initialize request completes"
		// Cast to `any` due to https://github.com/modelcontextprotocol/ext-apps/issues/197
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		let args: any;
		try {
			args = JSON.parse(this.renderData.input);
		} catch {
			args = this.renderData.input;
		}

		const timeout = this._appDisposables.add(disposableTimeout(async () => {
			this._appDisposables.delete(timeout);
			await this._sendNotification({
				method: 'ui/notifications/tool-input',
				params: { arguments: args }
			});

			if (this.toolInvocation.kind === 'toolInvocationSerialized') {
				this._sendToolResult(this.toolInvocation.resultDetails);
			} else if (this.toolInvocation.kind === 'toolInvocation') {
				const invocation = this.toolInvocation;
				this._appDisposables.add(autorunSelfDisposable(reader => {
					const state = invocation.state.read(reader);
					if (state.type === IChatToolInvocation.StateKind.Completed) {
						this._sendToolResult(state.resultDetails);
						reader.dispose();
					}
				}));
			}
		}));

		return {
			protocolVersion: McpApps.LATEST_PROTOCOL_VERSION,
			hostInfo: {
				name: this._productService.nameLong,
				version: this._productService.version,
			},
			hostCapabilities: {
				openLinks: {},
				message: { text: {}, image: {}, resourceLink: {} },
				serverTools: { listChanged: true },
				serverResources: { listChanged: true },
				logging: {},
				sandbox: {
					csp: this._latestCsp,
					permissions: { clipboardWrite: {} },
				},
				updateModelContext: {
					audio: {},
					image: {},
					resourceLink: {},
					resource: {},
					structuredContent: {},
				},
				downloadFile: {},
			},
			hostContext: this.hostContext.get(),
		} satisfies Required<McpApps.McpUiInitializeResult>;
	}

	/**
	 * Sends the tool result notification when the result becomes available.
	 */
	/**
	 * Returns a stable identifier for the originating MCP server to use
	 * as the webview origin key. Local servers use their definition id,
	 * agent-host servers use the per-session `serverId`.
	 */
	private _serverOriginId(): string {
		return this.renderData.kind === 'agentHost'
			? this.renderData.serverId
			: this.renderData.serverDefinitionId;
	}

	/**
	 * Picks a stable webview origin for this server. Local MCP servers
	 * get a persisted origin via {@link WebviewOriginStore} since their
	 * server-definition id is stable across VS Code restarts. Agent-host
	 * servers fall back to the static in-memory {@link _agentHostOrigins}
	 * map keyed by `serverId`, so origins are stable within the app
	 * lifetime without leaking entries into application storage for
	 * every session.
	 */
	private _computeWebviewOrigin(): string {
		if (this.renderData.kind !== 'agentHost') {
			return this._originStore.getOrigin('mcpApp', this._serverOriginId());
		}
		const key = this._serverOriginId();
		let origin = ChatMcpAppModel._agentHostOrigins.get(key);
		if (!origin) {
			origin = generateUuid();
			ChatMcpAppModel._agentHostOrigins.set(key, origin);
		}
		return origin;
	}

	/**
	 * Resolves a server-relative resource URI into a workbench URI.
	 * - Local servers: wrap in {@link McpResourceURI.fromServer} so it
	 *   resolves through the MCP filesystem provider.
	 * - Agent-host servers: wrap with the originating connection authority
	 *   so the URI resolves against the server that supplied it.
	 */
	private _resolveServerResourceUri(serverUri: string): URI {
		if (this.renderData.kind === 'agentHost') {
			// eslint-disable-next-line local/code-agent-host-uri-mapping -- MCP server resources resolve through the Agent Host filesystem provider, not the workspace connection mapper
			return toAgentHostUri(URI.parse(serverUri), this.renderData.connectionAuthority);
		}
		return McpResourceURI.fromServer({ id: this.renderData.serverDefinitionId, label: '' }, serverUri);
	}

	private _sendToolResult(resultDetails: IToolResult['toolResultDetails'] | IChatToolInvocationSerialized['resultDetails']): void {
		if (isToolResultInputOutputDetails(resultDetails) && resultDetails.mcpOutput) {
			this._sendNotification({
				method: 'ui/notifications/tool-result',
				params: resultDetails.mcpOutput as MCP.CallToolResult,
			});
		}
	}

	private async _handleUiMessage(params: McpApps.McpUiMessageRequest['params']): Promise<McpApps.McpUiMessageResult> {
		const widget = this._chatWidgetService.getWidgetBySessionResource(this.renderData.sessionResource);
		if (!widget) {
			return { isError: true };
		}

		if (!isFalsyOrWhitespace(widget.getInput())) {
			return { isError: true };
		}

		widget.setInput(params.content.filter(c => c.type === 'text').map(c => c.text).join('\n\n'));
		widget.attachmentModel.clearAndSetContext(...params.content.map((c, i): IChatRequestVariableEntry | undefined => {
			const id = `mcpui-${i}-${Date.now()}`;
			if (c.type === 'image') {
				return { kind: 'image', value: decodeBase64(c.data).buffer, id, name: 'Image' };
			} else if (c.type === 'resource_link') {
				const uri = this._resolveServerResourceUri(c.uri);
				return { kind: 'file', value: uri, id, name: basename(uri) };
			} else {
				return undefined;
			}
		}).filter(isDefined));
		widget.focusInput();

		return { isError: false };
	}

	private async _handleUpdateModelContext(params: McpApps.McpUiUpdateModelContextRequest['params']): Promise<MCP.EmptyResult> {
		const widget = this._chatWidgetService.getWidgetBySessionResource(this.renderData.sessionResource);
		if (!widget) {
			return {};
		}

		const idPrefix = `mcpui-context-${hash(this._serverOriginId())}-`;
		const toDelete = widget.attachmentModel.getAttachmentIDs();
		const idsToDelete = Array.from(toDelete).filter(id => id.startsWith(idPrefix));
		const entries: IChatRequestVariableEntry[] = [];
		let entryIndex = 0;

		if (params.content) {
			for (const block of params.content) {
				const id = `${idPrefix}${entryIndex++}`;
				if (block.type === 'image') {
					entries.push({
						kind: 'image',
						value: decodeBase64(block.data).buffer,
						id,
						name: 'Image',
						mimeType: block.mimeType,
					});
				} else if (block.type === 'resource_link') {
					const uri = this._resolveServerResourceUri(block.uri);
					entries.push({
						kind: 'file',
						value: uri,
						id,
						name: basename(uri),
					});
				} else if (block.type === 'text') {
					const preview = block.text.replaceAll(/\s+/g, ' ').trim();
					const truncateTo = 20;
					entries.push({
						kind: 'generic',
						value: block.text,
						id,
						tooltip: new MarkdownString().appendCodeblock('plaintext', block.text),
						name: preview.length > truncateTo ? preview.slice(0, truncateTo) + '…' : preview,
					});
				}
			}
		}

		if (params.structuredContent && Object.keys(params.structuredContent).length > 0) {
			const id = `${idPrefix}structured`;
			const value = JSON.stringify(params.structuredContent, null, 2);
			entries.push({
				kind: 'generic',
				value,
				tooltip: new MarkdownString().appendCodeblock('json', value),
				id,
				name: 'UI Data',
			});
		}

		widget.attachmentModel.updateContext(idsToDelete, entries);

		return {};
	}

	private _handleSizeChanged(params: McpApps.McpUiSizeChangedNotification['params']): void {
		if (params.height !== undefined && params.height !== this._height) {
			this._height = params.height;
			ChatMcpAppModel.heightCache.set(this.toolInvocation, params.height);
			this._onDidChangeHeight.fire();
		}
	}

	private _handleSandboxWheel(params: McpApps.CustomSandboxWheelNotification['params']): void {
		if (this._displayMode.get() === 'fullscreen') {
			return;
		}
		let defaultPrevented = false;
		const evt: Partial<IMouseWheelEvent> = {
			wheelDeltaX: params.deltaX,
			wheelDeltaY: -params.deltaY,
			wheelDelta: Math.abs(params.deltaY),

			deltaX: params.deltaX,
			deltaY: -params.deltaY,
			deltaZ: params.deltaZ,
			deltaMode: params.deltaMode,
			preventDefault: () => {
				defaultPrevented = true;
			},
			stopPropagation: () => { },
			get defaultPrevented() {
				return defaultPrevented;
			}
		};

		const widget = this._chatWidgetService.getWidgetBySessionResource(this.renderData.sessionResource);
		widget?.delegateScrollFromMouseWheelEvent(evt as IMouseWheelEvent);
	}

	private async _handleDownloadFile(params: McpApps.McpUiDownloadFileRequest['params']): Promise<McpApps.McpUiDownloadFileResult> {
		const newParts: IChatCollapsibleIODataPart[] = [];
		let hadError = false;

		for (const content of params.contents) {
			try {
				if (content.type === 'resource') {
					// EmbeddedResource — associate inline content with the chat response FS
					const resource = content.resource;
					const parsed = URI.parse(resource.uri);

					const data: Uint8Array | { base64: string } = hasKey(resource, { text: true })
						? new TextEncoder().encode(resource.text)
						: { base64: resource.blob };

					const { resource: uri } = this._chatResponseResourceFsProvider.associate(data, { sessionResource: this.renderData.sessionResource, name: basename(parsed) });
					newParts.push({ kind: 'data', mimeType: resource.mimeType, uri });
				} else if (content.type === 'resource_link') {
					// ResourceLink — create a part with an MCP resource URI, resolved lazily on save
					const mcpUri = this._resolveServerResourceUri(content.uri);
					newParts.push({ kind: 'data', mimeType: content.mimeType, uri: mcpUri });
				}
			} catch (error) {
				hadError = true;
				this._logService.warn('[MCP App] Failed to process ui/download-file content', error);
			}
		}

		if (newParts.length > 0) {
			const existing = this._downloadParts.get();
			this._downloadParts.set([...existing, ...newParts], undefined);
		}

		return hadError ? { isError: true } : {};
	}

	private async _handleOpenLink(params: McpApps.McpUiOpenLinkRequest['params']): Promise<McpApps.McpUiOpenLinkResult> {
		// The MCP Apps protocol scopes ui/open-link to "open an external URL in
		// the host's default browser". Restrict to http/https so guest content
		// cannot reach internal product-scheme URL handlers (e.g. forging an
		// auth callback) through this capability.
		let parsed: URI;
		try {
			parsed = URI.parse(params.url, true);
		} catch {
			this._logService.warn(`[MCP App] Rejected ui/open-link with unparseable URL`);
			return { isError: true };
		}
		if (parsed.scheme !== 'http' && parsed.scheme !== 'https') {
			this._logService.warn(`[MCP App] Rejected ui/open-link with non-http(s) scheme: ${parsed.scheme}`);
			return { isError: true };
		}
		const ok = await this._openerService.open(parsed, { openExternal: true });
		return { isError: !ok };
	}

	/**
	 * Handles tools/call requests from the MCP App.
	 */
	private async _handleToolsCall(params: MCP.CallToolRequestParams, token: CancellationToken): Promise<MCP.CallToolResult> {
		if (!params?.name) {
			throw new Error('Missing tool name in tools/call request');
		}

		return this._mcpToolCallUI.callTool(params, token);
	}

	/**
	 * Handles resources/read requests from the MCP App.
	 */
	private async _handleResourcesRead(params: MCP.ReadResourceRequestParams, token: CancellationToken): Promise<MCP.ReadResourceResult> {
		if (!params?.uri) {
			throw new Error('Missing uri in resources/read request');
		}

		return this._mcpToolCallUI.readResource(params.uri, token);
	}

	/**
	 * Handles sampling/createMessage requests from the MCP App. Forwarded
	 * to the host-side sampling implementation through the underlying
	 * transport (typically an agent host that owns the MCP server).
	 */
	private async _handleSamplingCreateMessage(params: MCP.CreateMessageRequestParams, token: CancellationToken): Promise<MCP.CreateMessageResult> {
		if (!params) {
			throw new Error('Missing params in sampling/createMessage request');
		}
		return this._mcpToolCallUI.sampling(params, token);
	}

	/** Invokes a tool registered by this app instance. */
	public async callTool(name: string, args: Record<string, unknown>, token: CancellationToken): Promise<MCP.CallToolResult> {
		if (this._disposeCts.token.isCancellationRequested || token.isCancellationRequested) {
			throw new CancellationError();
		}
		if (!this._appInitialized || !this._appProvidesTools) {
			throw new Error(localize('mcpAppNotInitialized', "The MCP App is not initialized or does not provide tools."));
		}
		return this._sendRequest('tools/call', { name, arguments: args }, token);
	}

	/** Refreshes all pages of app-provided tools, ignoring superseded responses. */
	private async _refreshTools(): Promise<void> {
		if (!this._appInitialized || !this._appProvidesTools || this._disposeCts.token.isCancellationRequested) {
			return;
		}
		const generation = ++this._toolsGeneration;
		this._toolsRefreshCts.value?.dispose(true);
		const cts = this._toolsRefreshCts.value = new CancellationTokenSource(this._disposeCts.token);
		const refreshStore = new DisposableStore();
		refreshStore.add(disposableTimeout(() => cts.cancel(), 30_000));
		const tools: MCP.Tool[] = [];
		let cursor: string | undefined;
		try {
			for (let page = 0; page < 100; page++) {
				const result = await this._sendRequest('tools/list', cursor === undefined ? {} : { cursor }, cts.token);
				if (generation !== this._toolsGeneration) {
					return;
				}
				tools.push(...result.tools);
				cursor = result.nextCursor;
				if (cursor === undefined) {
					this._setTools(tools);
					return;
				}
			}
			throw new Error('MCP App tools/list exceeded the pagination limit');
		} catch (error) {
			if (generation === this._toolsGeneration) {
				this._logService.warn('[MCP App] Failed to list app tools', error);
			}
		} finally {
			refreshStore.dispose();
			if (this._toolsRefreshCts.value === cts) {
				this._toolsRefreshCts.clear();
			}
		}
	}

	/** Sends a cancellable JSON-RPC request to this app instance. */
	private _sendRequest(method: 'tools/list', params: MCP.ListToolsRequest['params'], token?: CancellationToken): Promise<MCP.ListToolsResult>;
	private _sendRequest(method: 'tools/call', params: MCP.CallToolRequest['params'], token?: CancellationToken): Promise<MCP.CallToolResult>;
	private async _sendRequest(method: McpApps.HostRequest['method'], params: MCP.RequestParams | undefined, token: CancellationToken = CancellationToken.None): Promise<MCP.Result> {
		if (token.isCancellationRequested || this._disposeCts.token.isCancellationRequested) {
			throw new CancellationError();
		}
		const id = ++this._nextRequestId;
		const pending = new DeferredPromise<MCP.Result>();
		this._pendingRequests.set(id, pending);
		const store = new DisposableStore();
		store.add(token.onCancellationRequested(() => {
			if (this._pendingRequests.delete(id)) {
				void pending.error(new CancellationError());
				void this._sendNotification({
					jsonrpc: '2.0',
					method: 'notifications/cancelled',
					params: { requestId: id, reason: localize('mcpAppToolCallCancelled', "MCP App tool call cancelled") },
				}).catch(error => this._logService.trace('[MCP App] Failed to send cancellation', error));
			}
		}));
		try {
			void this._webview.postMessage({ jsonrpc: '2.0', id, method, params }).then(sent => {
				if (!sent) {
					void pending.error(new Error(localize('mcpAppRequestNotDelivered', "The request could not be delivered to the MCP App.")));
				}
			}, error => pending.error(error));
			return await pending.p;
		} finally {
			this._pendingRequests.delete(id);
			store.dispose();
		}
	}

	/** Invalidates requests and tools belonging to the previous app instance. */
	private _resetApp(): void {
		this._appDisposables.clear();
		this._announcedCapabilities = false;
		this._appInitialized = false;
		this._appProvidesTools = false;
		this._toolsGeneration++;
		this._toolsRefreshCts.value?.dispose(true);
		this._toolsRefreshCts.clear();
		for (const pending of this._pendingRequests.values()) {
			void pending.error(new CancellationError());
		}
		this._pendingRequests.clear();
		this._appTitle = undefined;
		this._updateRetention(this._shouldRetainContext([]));
		transaction(tx => {
			this._availableDisplayModes.set(undefined, tx);
			this._tools.set([], tx);
		});
	}

	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	private async _sendResponse(id: number | string, result: any): Promise<void> {
		await this._webview.postMessage({
			jsonrpc: '2.0',
			id,
			result,
		} satisfies MCP.JSONRPCResponse);
	}

	private async _sendError(id: number | string, code: number, message: string): Promise<void> {
		await this._webview.postMessage({
			jsonrpc: '2.0',
			id,
			error: { code, message },
		} satisfies MCP.JSONRPCErrorResponse);
	}

	private async _sendNotification(message: McpApps.HostNotification): Promise<void> {
		await this._webview.postMessage({
			jsonrpc: '2.0',
			...message,
		});
	}

	public override dispose(): void {
		if (this._disposeCts.token.isCancellationRequested) {
			return;
		}
		this._disposeCts.dispose(true);
		this._editorInput.clear();
		this._resetApp();
		super.dispose();
	}
}
