/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter } from '../../../base/common/event.js';
import { DeferredPromise } from '../../../base/common/async.js';
import { Disposable, DisposableMap, IDisposable, toDisposable } from '../../../base/common/lifecycle.js';
import { CDPEvent, CDPTargetInfo, ICDPConnection } from '../common/cdp/types.js';
import { BrowserView } from './browserView.js';
import { readBrowserViewAccessibilityTree, type IBrowserViewAccessibilityTree } from './browserViewAccessibility.js';
import { IBrowserViewDialog, IBrowserViewDialogResponse } from '../common/browserView.js';

/**
 * Intercepts a CDP command before it is forwarded to the Electron debugger.
 * Return `undefined` to let the command fall through to the upstream debugger;
 * return a Promise to short-circuit — its resolved value becomes the command
 * response observed by the caller.
 */
export type CDPCommandInterceptor = (method: string, params: unknown, session: ICDPConnection | undefined) => Promise<unknown> | undefined;

/**
 * CDP transport for a browser view, backed by the Electron debugger.
 *
 * Manages:
 * - Electron debugger lifecycle (attach/detach)
 * - Session registry and event routing
 * - Auto-attach via `Target.setAutoAttach` (flatten=true)
 *
 * All CDP sessions on this WebContents (root + child sessions) live in a
 * single flat registry here. Target-level abstractions (sub-target
 * discovery, {@link ICDPTarget} contract) are handled by
 * {@link BrowserViewCDPTarget} which wraps this class.
 */
export class BrowserViewDebugger extends Disposable {

	private readonly _sessions = this._register(new DisposableMap<string, DebugSession>());
	private readonly _onSessionCreated = this._register(new Emitter<{ session: ICDPConnection; waitingForDebugger: boolean }>());
	readonly onSessionCreated = this._onSessionCreated.event;

	/**
	 * Target IDs discovered via `Target.attachedToTarget`. Consumed by
	 * {@link BrowserViewCDPTarget} to create sub-target handles.
	 */
	private readonly _knownTargets = new Map<string, CDPTargetInfo>();
	get knownTargets(): ReadonlyMap<string, CDPTargetInfo> { return this._knownTargets; }

	private readonly _onTargetDiscovered = this._register(new Emitter<CDPTargetInfo>());
	/** Fired when a new targetId is seen in an attachedToTarget event. */
	readonly onTargetDiscovered = this._onTargetDiscovered.event;

	private readonly _onTargetDestroyed = this._register(new Emitter<string>());
	/** Fired when a targetId is removed via a targetDestroyed event. */
	readonly onTargetDestroyed = this._onTargetDestroyed.event;

	private readonly _onTargetInfoChanged = this._register(new Emitter<CDPTargetInfo>());
	/** Fired when targetInfo for a known target changes (e.g. title/url update). */
	readonly onTargetInfoChanged = this._onTargetInfoChanged.event;
	private readonly _onDidDetachFrame = this._register(new Emitter<void>());
	readonly onDidDetachFrame = this._onDidDetachFrame.event;

	/** Sessions whose client is intercepting file choosers, which Playwright does for the duration of each action. */
	private readonly _automationSessions = new Set<string>();
	private readonly _onDidChangeAutomationActive = this._register(new Emitter<void>());
	readonly onDidChangeAutomationActive = this._onDidChangeAutomationActive.event;

	/** Whether an automation client is currently running an action against this view. */
	get isAutomationActive(): boolean { return this._automationSessions.size > 0; }

	/** Whether any attached debugger session has paused JavaScript execution. */
	private _isPaused = false;
	get isPaused(): boolean { return this._isPaused; }

	readonly targetId: string;

	private readonly _messageHandler: (event: Electron.Event, method: string, params: unknown, sessionId?: string) => void;
	private readonly _electronDebugger: Electron.Debugger;
	private readonly _interceptors = new Set<CDPCommandInterceptor>();
	private _isDisposed = false;
	private _dialogEvaluationBarrier: DeferredPromise<void> | undefined;

	constructor(
		private readonly view: BrowserView
	) {
		super();

		this._electronDebugger = view.webContents.debugger;
		this.targetId = view.webContents.getOrCreateDevToolsTargetId();

		this._messageHandler = (_event: Electron.Event, method: string, params: unknown, sessionId?: string) => {
			this.routeCDPEvent(method, params, sessionId);
		};
		this._register(view.dialogs.onDidChangeDialog(dialog => {
			this.updateDialogEvaluationBarrier(dialog);
			for (const session of this._sessions.values()) {
				this.emitDialogOpening(session, dialog);
			}
		}));
		this.updateDialogEvaluationBarrier(view.dialogs.pendingDialog);
		this._register(view.dialogs.onDidCloseDialog(({ dialog, response }) => {
			for (const session of this._sessions.values()) {
				this.emitDialogClosed(session, dialog, response);
			}
		}));
	}

	/**
	 * Attach to this debugger.
	 * Attach to a target by its targetId, returning the session.
	 * Works for both the root page and sub-targets.
	 */
	async attach(): Promise<ICDPConnection> {
		return this.attachToTarget(this.targetId);
	}

	async attachToTarget(targetId: string): Promise<ICDPConnection> {
		this.ensureAttached();
		const result = await this._electronDebugger.sendCommand('Target.attachToTarget', {
			targetId,
			flatten: true
		}) as { sessionId: string };

		if (!this._sessions.has(result.sessionId)) {
			throw new Error(`Failed to attach to target ${targetId}`);
		}

		return this._sessions.get(result.sessionId)!;
	}

	async getTargetInfo(): Promise<CDPTargetInfo> {
		this.ensureAttached();
		const result = await this._electronDebugger.sendCommand('Target.getTargetInfo') as { targetInfo: CDPTargetInfo };
		return result.targetInfo;
	}

	private emitDialogOpening(session: DebugSession, dialog: IBrowserViewDialog | undefined): void {
		if (session.targetId !== this.targetId || !dialog || dialog.type === 'login') {
			return;
		}
		session.emitEvent({
			method: 'Page.javascriptDialogOpening', params: {
				type: dialog.type, message: dialog.message ?? '', defaultPrompt: dialog.defaultPrompt ?? '', url: dialog.origin, hasBrowserHandler: true,
			}, sessionId: session.sessionId
		});
	}

	private emitDialogClosed(session: DebugSession, dialog: IBrowserViewDialog, response: IBrowserViewDialogResponse): void {
		if (session.targetId !== this.targetId || dialog.type === 'login') {
			return;
		}
		session.emitEvent({
			method: 'Page.javascriptDialogClosed', params: {
				result: response.accept, userInput: response.promptText ?? '',
			}, sessionId: session.sessionId
		});
	}

	async getAccessibilityTree(): Promise<IBrowserViewAccessibilityTree> {
		this.ensureAttached();
		return readBrowserViewAccessibilityTree((method, params) => this._electronDebugger.sendCommand(method, params));
	}

	async enableFrameEvents(): Promise<void> {
		await this.sendCommandRaw('Page.enable');
	}

	/**
	 * Send a CDP command. Handles Electron-specific workarounds in a single place.
	 */
	sendCommand(method: string, params?: unknown, sessionId?: string): Promise<unknown> {
		const session = sessionId ? this._sessions.get(sessionId) : undefined;
		if (session && method === 'Page.setInterceptFileChooserDialog') {
			this.setAutomationActive(session.sessionId, !!(params as { enabled?: boolean } | undefined)?.enabled);
		}
		for (const interceptor of this._interceptors) {
			const result = interceptor(method, params, session);
			if (result !== undefined) {
				return result;
			}
		}

		// This crashes Electron in some circumstances. Don't pass it through.
		if (method === 'Emulation.setDeviceMetricsOverride') {
			return Promise.resolve({});
		}
		if (method === 'Runtime.evaluate' || method === 'Runtime.callFunctionOn') {
			return this.evaluateAfterDialogs(method, params, sessionId);
		}
		return this.sendCommandRaw(method, params, sessionId);
	}

	private setAutomationActive(sessionId: string, active: boolean): void {
		const wasActive = this.isAutomationActive;
		if (active) {
			this._automationSessions.add(sessionId);
		} else {
			this._automationSessions.delete(sessionId);
		}
		if (wasActive !== this.isAutomationActive) {
			this._onDidChangeAutomationActive.fire();
		}
	}

	private updateDialogEvaluationBarrier(dialog: IBrowserViewDialog | undefined): void {
		if (dialog && dialog.type !== 'login') {
			if (!this._dialogEvaluationBarrier) {
				this._dialogEvaluationBarrier = new DeferredPromise<void>();
				this._dialogEvaluationBarrier.p.catch(() => { /* callers observe debugger disposal */ });
			}
		} else {
			this._dialogEvaluationBarrier?.complete();
			this._dialogEvaluationBarrier = undefined;
		}
	}

	private async waitForDialogs(): Promise<void> {
		while (this._dialogEvaluationBarrier) {
			await this._dialogEvaluationBarrier.p;
		}
	}

	private async evaluateAfterDialogs(method: string, params: unknown, sessionId: string | undefined): Promise<unknown> {
		await this.waitForDialogs();
		const result = await this.sendCommandRaw(method, params, sessionId);
		// An evaluation already in flight can finish while a dialog in another renderer is still queued.
		await this.waitForDialogs();
		return result;
	}

	/**
	 * Send a CDP command bypassing all registered interceptors. Used by trusted
	 * internal callers (such as the emulator) that themselves implement
	 * interceptors and would otherwise re-enter their own logic.
	 */
	sendCommandRaw(method: string, params?: unknown, sessionId?: string): Promise<unknown> {
		this.ensureAttached();
		return this._electronDebugger.sendCommand(method, params, sessionId);
	}

	/**
	 * Register an interceptor that gets first chance at every {@link sendCommand}
	 * invocation. Multiple interceptors are evaluated in registration order;
	 * the first to return a non-`undefined` value wins.
	 */
	registerCommandInterceptor(interceptor: CDPCommandInterceptor): IDisposable {
		this._interceptors.add(interceptor);
		return toDisposable(() => this._interceptors.delete(interceptor));
	}

	private ensureAttached(): void {
		if (this._isDisposed) {
			throw new Error('Browser view debugger is disposed');
		}
		if (this.view.webContents.isDestroyed()) {
			throw new Error('Browser view is destroyed');
		}
		if (this._electronDebugger.isAttached()) {
			return;
		}

		this._electronDebugger.on('message', this._messageHandler);
		this._electronDebugger.attach('1.3');

		// We use auto-attach to discover descendent targets.
		// Regular target discovery doesn't provide ancestor information for workers,
		// And we have to filter to avoid including targets from other pages or VS Code internals.
		// Catch rejections: detach() synchronously rejects pending commands,
		// and unhandled rejections surface as telemetry errors.
		this._electronDebugger.sendCommand('Target.setAutoAttach', {
			autoAttach: true,
			flatten: true,
			waitForDebuggerOnStart: false
		}).catch(() => { /* expected when detach() cancels pending commands */ });
		// We still set discoverTargets so we get target info updates.
		this._electronDebugger.sendCommand('Target.setDiscoverTargets', {
			discover: true
		}).catch(() => { /* expected when detach() cancels pending commands */ });
	}

	private detachElectronDebugger(): void {
		try {
			if (this.view.webContents.isDestroyed() || !this._electronDebugger.isAttached()) {
				return;
			}

			this._electronDebugger.removeListener('message', this._messageHandler);
			this._electronDebugger.detach();
		} catch {
			// WebContents may already be destroyed or in an inconsistent state
		}
	}

	/**
	 * Route a CDP event from the Electron debugger.
	 */
	private routeCDPEvent(method: string, params: unknown, sessionId?: string): void {
		if (method === 'Page.frameDetached') {
			this._onDidDetachFrame.fire();
		}
		// The per-tab queue publishes dialog events in presentation order, including bridged prompts.
		// beforeunload never shows a dialog: `will-prevent-unload` always lets the page unload.
		if (method === 'Page.javascriptDialogOpening' || method === 'Page.javascriptDialogClosed') {
			return;
		}
		if (method === 'Target.attachedToTarget') {
			const p = params as { sessionId: string; targetInfo: CDPTargetInfo; waitingForDebugger: boolean };
			this.registerSession(p.sessionId, p.targetInfo, p.waitingForDebugger, sessionId);
		} else if (method === 'Target.detachedFromTarget') {
			const p = params as { sessionId: string };
			this.closeSession(p.sessionId);
		} else if (method === 'Target.targetDestroyed') {
			const p = params as { targetId: string };
			this.destroyTarget(p.targetId);
		} else if (method === 'Target.targetInfoChanged' && !sessionId) {
			const p = params as { targetInfo: CDPTargetInfo };
			if (this._knownTargets.has(p.targetInfo.targetId)) {
				this._knownTargets.set(p.targetInfo.targetId, p.targetInfo);
				this._onTargetInfoChanged.fire(p.targetInfo);
			} else if (p.targetInfo.targetId === this.targetId) {
				// The page target isn't in _knownTargets, but its URL and title still change on navigation.
				this._onTargetInfoChanged.fire(p.targetInfo);
			}
		} else if (method === 'Debugger.paused') {
			this._isPaused = true;
		} else if (method === 'Debugger.resumed') {
			this._isPaused = false;
		}

		const session = sessionId ? this._sessions.get(sessionId) : undefined;
		if (session) {
			session.emitEvent({ method, params, sessionId });
		}
	}

	/**
	 * A target was destroyed by the Electron debugger.
	 * Dispose all sessions belonging to that target before firing the
	 * lifecycle event so that listeners never observe stale sessions.
	 */
	private destroyTarget(targetId: string): void {
		const toDispose: string[] = [];
		for (const [sessionId, session] of this._sessions) {
			if (session.targetId === targetId) {
				toDispose.push(sessionId);
			}
		}
		for (const sessionId of toDispose) {
			this.closeSession(sessionId);
		}

		if (this._knownTargets.delete(targetId)) {
			this._onTargetDestroyed.fire(targetId);
		}
	}

	private registerSession(sessionId: string, targetInfo: CDPTargetInfo, waitingForDebugger: boolean, parentSessionId: string | undefined): DebugSession {
		if (!this._knownTargets.has(targetInfo.targetId) && targetInfo.targetId !== this.targetId) {
			this._knownTargets.set(targetInfo.targetId, targetInfo);
			this._onTargetDiscovered.fire(targetInfo);
		}

		if (this._sessions.has(sessionId)) {
			return this._sessions.get(sessionId)!;
		}

		const session = new DebugSession(parentSessionId, sessionId, targetInfo.targetId, this);
		this._sessions.set(sessionId, session);
		const closeListener = session.onClose(() => {
			closeListener.dispose();
			this.setAutomationActive(sessionId, false);
			if (this._sessions.deleteAndLeak(sessionId) !== session) {
				return;
			}
			if (this._isDisposed || this.view.webContents.isDestroyed() || !this._electronDebugger.isAttached()) {
				return;
			}
			void this._electronDebugger.sendCommand(
				'Target.detachFromTarget',
				{ sessionId },
				parentSessionId
			).catch(() => { });
		});

		this._onSessionCreated.fire({ session, waitingForDebugger });

		return session;
	}

	private closeSession(sessionId: string): void {
		this._sessions.deleteAndLeak(sessionId)?.dispose();
	}

	override dispose(): void {
		this._isDisposed = true;
		this._automationSessions.clear();
		this._dialogEvaluationBarrier?.error(new Error('Browser view debugger is disposed'));
		this.detachElectronDebugger();
		super.dispose();
	}
}

/**
 * A CDP session backed by the Electron debugger.
 *
 * Pure plumbing — holds a sessionId, emits events, and delegates
 * commands to the root {@link BrowserViewDebugger}.
 */
class DebugSession extends Disposable implements ICDPConnection {
	private readonly _onEvent = this._register(new Emitter<CDPEvent>());
	readonly onEvent = this._onEvent.event;
	readonly emitEvent = (event: CDPEvent) => this._onEvent.fire(event);

	private readonly _onClose = this._register(new Emitter<void>());
	readonly onClose = this._onClose.event;

	private _isDisposed = false;

	constructor(
		public readonly parentSessionId: string | undefined,
		public readonly sessionId: string,
		public readonly targetId: string,
		private readonly _debugger: BrowserViewDebugger,
	) {
		super();
	}

	async sendCommand(method: string, params?: unknown): Promise<unknown> {
		return this._debugger.sendCommand(method, params, this.sessionId);
	}

	override dispose(): void {
		if (this._isDisposed) {
			return;
		}
		this._isDisposed = true;

		this._onClose.fire();
		super.dispose();
	}
}
