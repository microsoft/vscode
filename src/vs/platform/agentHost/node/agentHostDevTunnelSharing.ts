/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { DeferredPromise, disposableTimeout, Sequencer } from '../../../base/common/async.js';
import { Emitter } from '../../../base/common/event.js';
import { Disposable, DisposableStore } from '../../../base/common/lifecycle.js';
import { equals } from '../../../base/common/objects.js';
import { hasKey } from '../../../base/common/types.js';
import { generateUuid } from '../../../base/common/uuid.js';
import type { AgentHostDevTunnelResponse, IAgentHostDevTunnelRequest } from '../common/agentService.js';
import { isAgentHostDevTunnelErrorReason, type AgentHostDevTunnelErrorReason, type IAgentHostDevTunnel, type IAgentHostDevTunnelErrorData, type IAgentHostDevTunnelStatus } from '../common/meta/agentHostDevTunnelMeta.js';
import { JSON_RPC_INTERNAL_ERROR, ProtocolError } from '../common/state/sessionProtocol.js';
import type { IProtocolServerDevTunnel } from './protocolServerHandler.js';

/** How long a window has to claim a request before the host reports that no window can handle it. */
const CLAIM_TIMEOUT = 10 * 1000;
/** How long a claimed request may take, including starting the tunnel. */
const COMPLETION_TIMEOUT = 2 * 60 * 1000;

interface IPendingRequest {
	claimed: boolean;
	readonly response: DeferredPromise<AgentHostDevTunnelResponse>;
}

/**
 * Clients receive the message of a {@link ProtocolError} as is, and explain its reason in their own words, naming the
 * computer as they list it. The messages of other errors include their stacks.
 */
function devTunnelError(reason: AgentHostDevTunnelErrorReason, message: string): ProtocolError {
	// Without a usable sign-in, the client can ask this computer's user to sign in.
	const canRequestSignIn = reason === 'signInRequired' || reason === 'signInRejected';
	return new ProtocolError(JSON_RPC_INTERNAL_ERROR, message, { reason, ...(canRequestSignIn ? { canRequestSignIn } : {}) } satisfies IAgentHostDevTunnelErrorData);
}

function responseError(response: { readonly error: string; readonly reason?: AgentHostDevTunnelErrorReason }): ProtocolError {
	return isAgentHostDevTunnelErrorReason(response.reason) ? devTunnelError(response.reason, response.error) : new ProtocolError(JSON_RPC_INTERNAL_ERROR, response.error);
}

/**
 * Shares a desktop host through the Dev Tunnel of its application next to its GitHub environment. The application's
 * windows own the tunnel and its sign-in, so a relay client's request is handed to one of them over the management
 * channel; the windows report the tunnel's status back.
 */
export class AgentHostDevTunnelSharing extends Disposable implements IProtocolServerDevTunnel {

	private readonly _onDidRequest = this._register(new Emitter<IAgentHostDevTunnelRequest>());
	readonly onDidRequest = this._onDidRequest.event;
	private readonly _onDidChangeStatus = this._register(new Emitter<IAgentHostDevTunnelStatus>());
	readonly onDidChangeStatus = this._onDidChangeStatus.event;
	private _status: IAgentHostDevTunnelStatus = {};
	private readonly _pending = new Map<string, IPendingRequest>();
	private readonly _queue = new Sequencer();

	/**
	 * @param _getAccountId The GitHub account of the host's live GitHub environment, if it is shared as one.
	 */
	constructor(
		private readonly _getAccountId: () => string | undefined,
		private readonly _timeouts = { claim: CLAIM_TIMEOUT, completion: COMPLETION_TIMEOUT },
	) {
		super();
	}

	get status(): IAgentHostDevTunnelStatus {
		return this._status;
	}

	setStatus(status: IAgentHostDevTunnelStatus): void {
		if (!equals(this._status, status)) {
			this._status = status;
			this._onDidChangeStatus.fire(status);
		}
	}

	share(checkAuthorization: () => void): Promise<IAgentHostDevTunnel> {
		return this._queue.queue(async () => {
			// Authorization can be lost while waiting behind another operation.
			checkAuthorization();
			const existing = this._status.tunnel;
			if (existing) {
				return existing;
			}
			const accountId = this._getAccountId();
			if (!accountId) {
				throw devTunnelError('notShared', 'The computer running this agent host is no longer shared as a GitHub environment.');
			}
			const response = await this._request('share', accountId);
			checkAuthorization();
			if (hasKey(response, { error: true })) {
				throw responseError(response);
			}
			if (!response.tunnel) {
				throw devTunnelError('failed', 'The Dev Tunnel on the shared computer did not start.');
			}
			return response.tunnel;
		});
	}

	stop(checkAuthorization: () => void): Promise<void> {
		return this._queue.queue(async () => {
			checkAuthorization();
			if (!this._status.shared) {
				return;
			}
			const response = await this._request('stop', undefined);
			checkAuthorization();
			if (hasKey(response, { error: true })) {
				throw responseError(response);
			}
		});
	}

	/** Not queued behind sharing: it doesn't change the tunnel, and the window resolves it once it shows the request. */
	async requestSignIn(checkAuthorization: () => void): Promise<void> {
		checkAuthorization();
		const accountId = this._getAccountId();
		if (!accountId) {
			throw devTunnelError('notShared', 'The computer running this agent host is no longer shared as a GitHub environment.');
		}
		const response = await this._request('signIn', accountId);
		checkAuthorization();
		if (hasKey(response, { error: true })) {
			throw responseError(response);
		}
	}

	claim(id: string): boolean {
		const pending = this._pending.get(id);
		if (!pending || pending.claimed) {
			return false;
		}
		pending.claimed = true;
		return true;
	}

	complete(id: string, response: AgentHostDevTunnelResponse): void {
		const pending = this._pending.get(id);
		if (pending?.claimed) {
			pending.response.complete(response);
		}
	}

	private async _request(action: IAgentHostDevTunnelRequest['action'], accountId: string | undefined): Promise<AgentHostDevTunnelResponse> {
		const id = generateUuid();
		const pending: IPendingRequest = { claimed: false, response: new DeferredPromise() };
		this._pending.set(id, pending);
		const timers = new DisposableStore();
		timers.add(disposableTimeout(() => {
			if (!pending.claimed) {
				pending.response.complete({ error: 'No VS Code window is open on the shared computer.', reason: 'noWindow' });
			}
		}, this._timeouts.claim));
		timers.add(disposableTimeout(() => pending.response.complete({ error: 'The Dev Tunnel on the shared computer did not connect in time.', reason: 'timedOut' }), this._timeouts.completion));
		try {
			this._onDidRequest.fire({ id, action, ...(accountId !== undefined ? { accountId } : {}) });
			return await pending.response.p;
		} finally {
			timers.dispose();
			this._pending.delete(id);
		}
	}

	override dispose(): void {
		for (const pending of this._pending.values()) {
			pending.response.complete({ error: 'The agent host on the shared computer is shutting down.', reason: 'shuttingDown' });
		}
		super.dispose();
	}
}
