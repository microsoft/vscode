/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../base/common/event.js';
import { Disposable, DisposableMap } from '../../../base/common/lifecycle.js';
import { CDPServerError, CDPTargetInfo, ICDPConnection, ICDPSessionCreatedEvent, ICDPTarget } from '../common/cdp/types.js';
import type { BrowserView } from './browserView.js';

/**
 * Wraps a {@link BrowserViewDebugger} transport as an {@link ICDPTarget},
 * tracking sessions and forwarding target-info changes for a single
 * CDP target (page, worker, iframe, etc.).
 *
 * The page target owns the view's sub-targets (workers, iframes, etc.) and
 * disposes them with itself, so none outlive the page in a group.
 */
export class BrowserViewCDPTarget extends Disposable implements ICDPTarget {
	protected readonly _sessions = new Map<string, ICDPConnection>();
	get sessions(): ReadonlyMap<string, ICDPConnection> { return this._sessions; }

	private readonly _subTargets = this._register(new DisposableMap<string, BrowserViewCDPTarget>());
	get subTargets(): Iterable<BrowserViewCDPTarget> { return this._subTargets.values(); }

	private readonly _onDidAddSubTarget = this._register(new Emitter<BrowserViewCDPTarget>());
	readonly onDidAddSubTarget = this._onDidAddSubTarget.event;

	private readonly _onSessionCreated = this._register(new Emitter<ICDPSessionCreatedEvent>());
	readonly onSessionCreated = this._onSessionCreated.event;

	private readonly _onClose = this._register(new Emitter<void>());
	readonly onClose = this._onClose.event;

	private readonly _onTargetInfoChanged = this._register(new Emitter<CDPTargetInfo>());
	readonly onTargetInfoChanged = this._onTargetInfoChanged.event;

	private _isDisposed = false;

	constructor(
		readonly view: BrowserView,
		protected readonly _targetInfo: CDPTargetInfo
	) {
		super();

		this._register(this.view.debugger.onTargetInfoChanged(info => {
			if (info.targetId !== this._targetInfo.targetId) {
				return;
			}

			if (info.title !== this._targetInfo.title || info.url !== this._targetInfo.url) {
				this._targetInfo.title = info.title;
				this._targetInfo.url = info.url;
				this._onTargetInfoChanged.fire(this.targetInfo);
			}
		}));

		this._register(this.view.debugger.onTargetDestroyed(targetId => {
			if (targetId === this._targetInfo.targetId) {
				this.dispose();
			}
		}));

		if (this._targetInfo.targetId === view.debugger.targetId) {
			for (const info of view.debugger.knownTargets.values()) {
				this._addSubTarget(info);
			}
			this._register(view.debugger.onTargetDiscovered(info => this._addSubTarget(info)));
		}
	}

	private _addSubTarget(info: CDPTargetInfo): void {
		if (this._isDisposed || this._subTargets.has(info.targetId)) {
			return;
		}
		const target = new BrowserViewCDPTarget(this.view, info);
		this._subTargets.set(info.targetId, target);
		Event.once(target.onClose)(() => this._subTargets.deleteAndDispose(info.targetId));
		this._onDidAddSubTarget.fire(target);
	}

	get targetInfo(): CDPTargetInfo {
		return {
			...this._targetInfo,
			attached: this._sessions.size > 0,
			browserContextId: this.view.session.id,
			vscodeBrowserViewId: this.view.id
		};
	}

	async attach(requesterSessionId?: string): Promise<ICDPConnection> {
		const session = await this.view.debugger.attachToTarget(this.targetInfo.targetId);
		if (this._isDisposed) {
			// The target went away while attaching; don't leave the session behind.
			session.dispose();
			throw new CDPServerError('Target closed while attaching');
		}
		this.notifySessionCreated(session, false, requesterSessionId);
		return session;
	}

	notifySessionCreated(session: ICDPConnection, waitingForDebugger: boolean, requesterSessionId?: string): void {
		if (this._sessions.has(session.sessionId)) {
			return;
		}
		if (this.sessions.size === 0) {
			// First session attached, update target info to reflect attached state.
			this._onTargetInfoChanged.fire(this.targetInfo);
		}

		this._sessions.set(session.sessionId, session);
		Event.once(session.onClose)(() => {
			this._sessions.delete(session.sessionId);
			if (this.sessions.size === 0) {
				// Last session detached, update target info to reflect detached state.
				this._onTargetInfoChanged.fire(this.targetInfo);
			}
		});

		this._onSessionCreated.fire({ session, waitingForDebugger, requesterSessionId });
	}

	override dispose(): void {
		if (this._isDisposed) {
			return;
		}
		this._isDisposed = true;

		this._subTargets.dispose();

		// Dispose owned sessions.
		for (const [, session] of this._sessions) {
			session.dispose();
		}
		this._sessions.clear();

		// Signal target closure.
		this._onClose.fire();

		super.dispose();
	}
}
