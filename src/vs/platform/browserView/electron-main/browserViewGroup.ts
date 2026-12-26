/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable, DisposableMap, DisposableStore } from '../../../base/common/lifecycle.js';
import { Emitter, Event } from '../../../base/common/event.js';
import { BrowserView } from './browserView.js';
import { ICDPTarget, CDPBrowserVersion, CDPCookie, CDPMethodNotFoundError, CDPWindowBounds, CDPTargetInfo, ICDPConnection, ICDPBrowserTarget, CDPRequest, CDPResponse, CDPEvent } from '../common/cdp/types.js';
import { CDPBrowserProxy } from '../common/cdp/proxy.js';
import { IBrowserViewGroup, IBrowserViewGroupFilter, matchesBrowserViewGroupFilter, matchesBrowserViewSandboxSession } from '../common/browserViewGroup.js';
import { BrowserViewStorageScope, getBrowserViewSessionAffinity, getBrowserViewSessionNetwork, IBrowserViewCreationContext, IBrowserViewSessionOptions } from '../common/browserView.js';
import { IBrowserViewMainService } from './browserViewMainService.js';
import { IProductService } from '../../product/common/productService.js';
import { BrowserSession } from './browserSession.js';
import { generateUuid } from '../../../base/common/uuid.js';
import { BrowserViewCDPTarget } from './browserViewCDPTarget.js';
import { IInstantiationService } from '../../instantiation/common/instantiation.js';
import { ILogService } from '../../log/common/log.js';

/**
 * An isolated group of {@link BrowserView} instances exposed as CDP targets.
 *
 * Each group represents an independent CDP "browser" endpoint
 * (`/devtools/browser/{id}`). Different groups can expose different
 * subsets of browser views, enabling selective target visibility across
 * CDP sessions.
 *
 * Created via {@link BrowserViewGroupMainService.createGroup}.
 */
export class BrowserViewGroup extends Disposable implements ICDPBrowserTarget, IBrowserViewGroup {

	private readonly views = new Map<string, BrowserView>();
	private readonly viewTargets = this._register(new DisposableMap<string, BrowserViewCDPTarget>());
	private readonly viewAudienceListeners = this._register(new DisposableMap<string, DisposableStore>());
	private readonly pendingViewAdditions = new Map<string, Promise<void>>();
	private _isActive = false;

	/** All context IDs known to this group, including those from views added to it. */
	private readonly knownContextIds = new Set<string>();
	/** Browser context IDs created by this group via {@link createBrowserContext}. */
	private readonly ownedContextIds = new Set<string>();

	private readonly _onDidDestroy = this._register(new Emitter<void>());
	readonly onDidDestroy: Event<void> = this._onDidDestroy.event;

	readonly debugger = this._register(new CDPBrowserProxy(this));

	constructor(
		readonly id: string,
		private readonly filter: IBrowserViewGroupFilter,
		private readonly targetContext: IBrowserViewCreationContext,
		@IBrowserViewMainService private readonly browserViewMainService: IBrowserViewMainService,
		@IProductService private readonly productService: IProductService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@ILogService private readonly logService: ILogService,
	) {
		super();

		this._register(this.browserViewMainService.onDidCreateBrowserView(({ info }) => {
			if (info.host.windowId !== this.targetContext.host.windowId) {
				return;
			}

			const view = this.browserViewMainService.tryGetBrowserView(info.id);
			if (!view) {
				return;
			}
			this._watchView(view);
			if (this._isActive) {
				void this._reconcileView(view).catch(error => {
					this.logService.error(`[BrowserViewGroup] Failed to reconcile view ${view.id}`, error);
				});
			}
		}));
	}

	get onCDPMessage(): Event<CDPResponse | CDPEvent> {
		return this.debugger.onMessage;
	}

	sendCDPMessage(msg: CDPRequest): Promise<void> {
		return this.debugger.sendMessage(msg);
	}

	// #region View management

	async activate(): Promise<void> {
		if (this._isActive) {
			return;
		}
		this._validateAgentGroupStorageScope();
		this._isActive = true;

		const views = await this.browserViewMainService.getBrowserViews(this.targetContext.host.windowId);
		await Promise.all(views.map(async info => {
			const view = this.browserViewMainService.tryGetBrowserView(info.id);
			if (view) {
				this._watchView(view);
				await this._reconcileView(view);
			}
		}));
	}

	private _watchView(view: BrowserView): void {
		if (this.viewAudienceListeners.has(view.id)) {
			return;
		}

		const store = new DisposableStore();
		const reconcile = () => {
			if (this._isActive) {
				void this._reconcileView(view).catch(error => {
					this.logService.error(`[BrowserViewGroup] Failed to reconcile view ${view.id}`, error);
				});
			}
		};
		store.add(view.onDidChangeAudiences(reconcile));
		store.add(view.onDidChangeOwner(reconcile));
		store.add(Event.once(view.onDidClose)(() => this.viewAudienceListeners.deleteAndDispose(view.id)));
		this.viewAudienceListeners.set(view.id, store);
	}

	private async _reconcileView(view: BrowserView): Promise<void> {
		const isolatedSessionId = this.filter.sandboxSessionId;
		const isolated = matchesBrowserViewSandboxSession(view.owner, view.session.sandboxSessionId, isolatedSessionId);
		const matches = isolated && matchesBrowserViewGroupFilter(view.id, view.audiences, this.filter);
		if (matches) {
			await this.addView(view.id);
		} else {
			await this.removeView(view.id);
		}
	}

	/**
	 * Add a {@link BrowserView} to this group.
	 * Registers the view as a CDP target and subscribes to its sub-target
	 * events (iframes, workers)
	 * and bubbles them as group-level target events.
	 * Automatically removes the view when it closes.
	 */
	addView(viewId: string): Promise<void> {
		const pending = this.pendingViewAdditions.get(viewId);
		if (pending) {
			return this.views.has(viewId) ? pending : pending.then(() => this.addView(viewId));
		}

		if (this.views.has(viewId)) {
			return Promise.resolve();
		}

		const addition = this._addView(viewId).finally(() => {
			if (this.pendingViewAdditions.get(viewId) === addition) {
				this.pendingViewAdditions.delete(viewId);
			}
		});
		this.pendingViewAdditions.set(viewId, addition);
		return addition;
	}

	private async _addView(viewId: string): Promise<void> {
		const view = this.browserViewMainService.tryGetBrowserView(viewId);
		if (!view) {
			throw new Error(`Browser view ${viewId} not found`);
		}
		const isolatedSessionId = this.filter.sandboxSessionId;
		if (!matchesBrowserViewSandboxSession(view.owner, view.session.sandboxSessionId, isolatedSessionId)) {
			throw new Error(`Browser view ${viewId} is not isolated for agent session ${isolatedSessionId}`);
		}
		if (this.filter.audience?.type === 'agent') {
			this.browserViewMainService.validateAgentAccess(view);
		}
		this.views.set(view.id, view);
		this.knownContextIds.add(view.session.id);

		// Register the close listener before any async work so we never
		// miss a close event that fires during the await.
		const closeListener = Event.once(view.onDidClose)(() => {
			this.removeView(viewId);
		});

		const info = await view.debugger.getTargetInfo();

		if (this.views.get(viewId) !== view) {
			// View was removed while we were awaiting target info
			closeListener.dispose();
			return;
		}

		// Create a CDP target wrapping the view's debugger transport
		const target = new BrowserViewCDPTarget(view, info);
		this.viewTargets.set(view.id, target);

		const store = new DisposableStore();
		store.add(closeListener);
		target.onClose(() => store.dispose());

		this.debugger.registerTarget(target);

		// Register sub-targets of the view
		for (const subTarget of target.subTargets) {
			this.debugger.registerTarget(subTarget);
		}
		store.add(target.onDidAddSubTarget(subTarget => {
			this.debugger.registerTarget(subTarget);
		}));

		// Some sessions won't go through the proxy -- e.g. when auto-attaching to workers.
		// So we let the proxy know that the session exists, and it decides whether it cares about it.
		store.add(view.debugger.onSessionCreated(({ session, waitingForDebugger }) => {
			this.debugger.notifySessionCreated(session, waitingForDebugger);
		}));
	}

	/**
	 * Remove a {@link BrowserView} from this group.
	 * Disposes the associated {@link BrowserViewCDPTarget}, which first disposes
	 * the sub-targets it owns (each with its sessions), then its own sessions.
	 */
	async removeView(viewId: string): Promise<void> {
		const view = this.views.get(viewId);
		if (view && this.views.delete(viewId)) {
			// If no remaining views belong to the view's context, and we don't own the context, remove it from known contexts
			if (!this.ownedContextIds.has(view.session.id) && ![...this.views.values()].some(v => v.session.id === view.session.id)) {
				this.knownContextIds.delete(view.session.id);
			}
			this.viewTargets.deleteAndDispose(viewId);
		}
	}

	// #endregion

	// #region ICDPBrowserTarget implementation

	private readonly _onTargetInfoChanged = this._register(new Emitter<CDPTargetInfo>());
	readonly onTargetInfoChanged = this._onTargetInfoChanged.event;

	getVersion(): CDPBrowserVersion {
		return {
			protocolVersion: '1.3',
			product: `${this.productService.nameShort}/${this.productService.version}`,
			revision: this.productService.commit || 'unknown',
			userAgent: 'Electron',
			jsVersion: process.versions.v8
		};
	}

	getWindowForTarget(target: ICDPTarget): { windowId: number; bounds: CDPWindowBounds } {
		if (!this._isPageTarget(target)) {
			throw new Error('Can only get window for BrowserView page targets');
		}

		const view = target.view.getWebContentsView();
		const viewBounds = view.getBounds();
		return {
			windowId: this.targetContext.host.windowId,
			bounds: {
				left: viewBounds.x,
				top: viewBounds.y,
				width: viewBounds.width,
				height: viewBounds.height,
				windowState: 'normal'
			}
		};
	}

	async attach(): Promise<ICDPConnection> {
		return new CDPBrowserProxy(this);
	}

	/** Browser target sessions are managed by the CDPBrowserProxy, not tracked here. */
	readonly sessions: ReadonlyMap<string, ICDPConnection> = new Map();
	readonly onSessionCreated = Event.None;
	readonly onClose: Event<void> = this._onDidDestroy.event;
	notifySessionCreated(): void { }

	get targetInfo(): CDPTargetInfo {
		return {
			targetId: this.id,
			type: 'browser',
			title: this.getVersion().product,
			url: '',
			attached: true,
			canAccessOpener: false
		};
	}

	async createTarget(url: string, browserContextId?: string): Promise<ICDPTarget> {
		this._validateAgentGroupStorageScope();
		if (browserContextId && !this.knownContextIds.has(browserContextId)) {
			throw new Error(`Unknown browser context ${browserContextId}`);
		}
		if (browserContextId && this.filter.audience?.type === 'agent') {
			const browserSession = BrowserSession.get(browserContextId);
			if (!browserSession) {
				throw new Error(`Browser context ${browserContextId} no longer exists`);
			}
			this.browserViewMainService.validateAgentStorageScope(browserSession.storageScope);
		}

		const target = await this.browserViewMainService.createTarget(url, {
			...this.targetContext,
			session: browserContextId ?? this.targetContext.session
		});
		if (target instanceof BrowserView) {
			await this.addView(target.id);
			return this.viewTargets.get(target.id)!;
		}
		return target;
	}

	async activateTarget(target: ICDPTarget): Promise<void> {
		if (!this._isPageTarget(target)) {
			throw new Error('Can only activate BrowserView page targets');
		}
		// TODO@kycutler
	}

	async closeTarget(target: ICDPTarget): Promise<boolean> {
		if (!this._isPageTarget(target)) {
			throw new Error('Can only close BrowserView page targets');
		}

		await this.removeView(target.view.id);
		await this.browserViewMainService.destroyBrowserView(target.view.id);
		return true;
	}

	private _isPageTarget(target: ICDPTarget): target is BrowserViewCDPTarget {
		return target instanceof BrowserViewCDPTarget
			&& this.viewTargets.get(target.view.id) === target;
	}

	// Browser context management

	/**
	 * Returns only the browser context IDs that are visible to this group,
	 * i.e. contexts used by views currently in the group.
	 */
	getBrowserContexts(): string[] {
		return [...this.knownContextIds];
	}

	async createBrowserContext(): Promise<string> {
		this._validateAgentGroupStorageScope();
		const contextId = generateUuid();
		const sessionSelector = this.targetContext.session;
		const parentSession = typeof sessionSelector === 'string' ? BrowserSession.get(sessionSelector) : undefined;
		const usesAgentStorage = typeof sessionSelector === 'string'
			? parentSession?.storageScope === BrowserViewStorageScope.Agent
			: sessionSelector.scope === BrowserViewStorageScope.Agent;
		// New contexts keep the group's network; they never fall back to the local network.
		const network = typeof sessionSelector === 'string' ? parentSession?.network : getBrowserViewSessionNetwork(sessionSelector);
		const browserSession = usesAgentStorage
			? BrowserSession.getOrCreateAgent(this.instantiationService, undefined, contextId, undefined, network)
			: BrowserSession.getOrCreateEphemeral(this.instantiationService, contextId, 'cdp-created', network);
		this.knownContextIds.add(browserSession.id);
		this.ownedContextIds.add(browserSession.id);
		return browserSession.id;
	}

	private _validateAgentGroupStorageScope(): void {
		if (this.filter.audience?.type === 'agent') {
			this.browserViewMainService.validateAgentStorageScope(this._getTargetStorageScope());
		}
	}

	private _getTargetStorageScope(): BrowserViewStorageScope {
		if (typeof this.targetContext.session === 'string') {
			const browserSession = BrowserSession.get(this.targetContext.session);
			if (!browserSession) {
				throw new Error(`Browser session ${this.targetContext.session} not found`);
			}
			return browserSession.storageScope;
		}

		return this.targetContext.session.scope;
	}

	async disposeBrowserContext(browserContextId: string): Promise<void> {
		if (!this.ownedContextIds.has(browserContextId)) {
			throw new Error('Can only dispose browser contexts created by this group');
		}

		// Snapshot IDs to avoid mutating the map while iterating
		const viewIds = [...this.views.entries()]
			.filter(([, view]) => view.session.id === browserContextId)
			.map(([id]) => id);

		for (const viewId of viewIds) {
			await this.removeView(viewId);
			await this.browserViewMainService.destroyBrowserView(viewId);
		}

		this.knownContextIds.delete(browserContextId);
		this.ownedContextIds.delete(browserContextId);
	}

	async getCookies(browserContextId?: string): Promise<CDPCookie[]> {
		let contextId = browserContextId || undefined;
		if (!contextId) {
			const sessionSelector = this.targetContext.session;
			if (typeof sessionSelector === 'string') {
				contextId = this.knownContextIds.has(sessionSelector) ? sessionSelector : undefined;
			} else {
				for (const view of this.views.values()) {
					if (!this.ownedContextIds.has(view.session.id) && this.knownContextIds.has(view.session.id) && matchesSessionOptions(view.session.options, sessionSelector)) {
						contextId = view.session.id;
						break;
					}
				}
			}
			if (!contextId) {
				return [];
			}
		} else if (!this.knownContextIds.has(contextId)) {
			throw new Error(`Unknown browser context ${contextId}`);
		}

		const browserSession = BrowserSession.get(contextId);
		if (!browserSession) {
			throw new Error(`Browser context ${contextId} no longer exists`);
		}
		if (this.filter.audience?.type === 'agent') {
			this.browserViewMainService.validateAgentStorageScope(browserSession.storageScope);
		}
		if (browserSession.isNetworkFilterEnabled) {
			throw new CDPMethodNotFoundError('Storage.getCookies');
		}

		const cookies = await browserSession.electronSession.cookies.get({});
		return cookies.map(toCDPCookie);
	}

	// #endregion

	override dispose(): void {
		this._onDidDestroy.fire();
		super.dispose();
	}
}

/** Matches a view's session options against a default session selector. */
function matchesSessionOptions(viewOptions: IBrowserViewSessionOptions, selector: IBrowserViewSessionOptions): boolean {
	if (selector.scope === BrowserViewStorageScope.Ephemeral || viewOptions.scope !== selector.scope) {
		return false;
	}
	return getBrowserViewSessionAffinity(viewOptions) === getBrowserViewSessionAffinity(selector)
		&& getBrowserViewSessionNetwork(viewOptions)?.authority === getBrowserViewSessionNetwork(selector)?.authority;
}

/** Converts an Electron cookie to the CDP `Network.Cookie` shape. */
function toCDPCookie(cookie: Electron.Cookie): CDPCookie {
	const isSession = Boolean(cookie.session || cookie.expirationDate === undefined);
	const sameSite = cookie.sameSite === 'strict'
		? 'Strict'
		: cookie.sameSite === 'lax'
			? 'Lax'
			: cookie.sameSite === 'no_restriction'
				? 'None'
				: undefined;
	return {
		name: cookie.name,
		value: cookie.value,
		domain: cookie.domain ?? '',
		path: cookie.path ?? '/',
		expires: cookie.session || cookie.expirationDate === undefined ? -1 : cookie.expirationDate,
		size: Buffer.byteLength(cookie.name, 'utf8') + Buffer.byteLength(cookie.value, 'utf8'),
		httpOnly: Boolean(cookie.httpOnly),
		secure: Boolean(cookie.secure),
		session: isSession,
		...(sameSite ? { sameSite } : {}),
		priority: 'Medium',
		sourceScheme: 'Unset',
		sourcePort: -1,
	};
}
