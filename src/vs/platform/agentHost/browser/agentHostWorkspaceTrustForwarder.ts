/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { structuralEquals } from '../../../base/common/equals.js';
import { Event } from '../../../base/common/event.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import { ResourceSet } from '../../../base/common/map.js';
import { Schemas } from '../../../base/common/network.js';
import { isEqualAuthority } from '../../../base/common/resources.js';
import { URI } from '../../../base/common/uri.js';
import { ILogService } from '../../log/common/log.js';
import { IWorkspaceTrustEnablementService, IWorkspaceTrustManagementService } from '../../workspace/common/workspaceTrust.js';
import { AgentHostResourceIdentity, LOCAL_AGENT_HOST_RESOURCE_IDENTITY } from '../common/agentHostResourceService.js';
import type { IAgentHostWorkspaceTrust } from '../common/agentHostSchema.js';
import { AGENT_HOST_SCHEME, isAgentHostFileUri, type IAgentHostResourceUriMapper } from '../common/agentHostUri.js';
import { canonicalizeSSHRemoteAuthority, getAlternateSSHRemoteAuthority } from '../common/remoteAgentHostAuthority.js';

/**
 * Supplies client-space workspace folder URIs belonging to an Agent Host connection
 * whose trust may be backed by a canonical URI on another authority (such as a Dev
 * Container's host folder). Evaluated via {@link IWorkspaceTrustManagementService.getUriTrustInfo}.
 */
export interface IAgentHostWorkspaceTrustCandidates {
	readonly getUris: () => readonly URI[];
	readonly onDidChange?: Event<unknown>;
}

export interface IAgentHostWorkspaceTrustForwarderOptions {
	readonly resourceIdentity: AgentHostResourceIdentity;
	readonly address: string;
	readonly connectionAuthority: string;
	readonly resourceUris: IAgentHostResourceUriMapper;
	readonly candidates?: IAgentHostWorkspaceTrustCandidates;
	readonly isConnected: () => boolean;
	readonly canDispatch: () => boolean;
	readonly dispatch: (trust: IAgentHostWorkspaceTrust) => void;
}

/**
 * Projects VS Code Workspace Trust onto host-space `file:` URIs for an Agent Host
 * connection and forwards updates as trust, remote authority mappings, or workspace
 * candidates change.
 */
export class AgentHostWorkspaceTrustForwarder extends Disposable {

	private readonly _trackedCandidateUris = new ResourceSet();
	private _remoteTrustAuthorities: readonly string[] = [];
	private _updateGeneration = 0;
	private _forceDispatch = false;
	private _lastDispatchedTrust: IAgentHostWorkspaceTrust | undefined;

	constructor(
		private readonly _options: IAgentHostWorkspaceTrustForwarderOptions,
		private readonly _workspaceTrustEnablementService: IWorkspaceTrustEnablementService,
		private readonly _workspaceTrustManagementService: IWorkspaceTrustManagementService,
		private readonly _logService: ILogService,
	) {
		super();

		this._register(Event.any(
			this._workspaceTrustManagementService.onDidChangeTrustedFolders,
			this._workspaceTrustManagementService.onDidChangeTrust,
		)(() => {
			if (this._options.isConnected()) {
				void this.update();
			}
		}));

		if (this._options.candidates?.onDidChange) {
			this._register(this._options.candidates.onDidChange(() => {
				if (this._options.isConnected()) {
					void this.update();
				}
			}));
		}

		if (this._workspaceTrustManagementService.workspaceTrustInitialized) {
			void this._workspaceTrustManagementService.workspaceTrustInitialized.then(() => {
				if (!this._store.isDisposed && this._options.isConnected()) {
					void this.update();
				}
			});
		}
	}

	/** Updates equivalent `vscode-remote` authorities whose persisted trust applies to this host. */
	setRemoteTrustAuthorities(authorities: readonly string[]): void {
		if (structuralEquals(this._remoteTrustAuthorities, authorities)) {
			return;
		}
		this._remoteTrustAuthorities = [...authorities];
		if (this._options.isConnected()) {
			void this.update();
		}
	}

	/** Records a client-space folder approved for this connection so canonical-backed trust is re-evaluated on updates. */
	trackCandidate(uri: URI): void {
		this._trackedCandidateUris.add(uri);
	}

	/** Recomputes and forwards the host's workspace trust snapshot. Returns a promise only when async candidate lookups are pending. */
	update(force = false): Promise<void> | undefined {
		if (force) {
			this._forceDispatch = true;
		}
		const generation = ++this._updateGeneration;
		const enabled = this._workspaceTrustEnablementService.isWorkspaceTrustEnabled();
		if (!enabled) {
			this._dispatch({ enabled: false, trustedUris: [] });
			return undefined;
		}

		const isLocal = this._options.resourceIdentity === LOCAL_AGENT_HOST_RESOURCE_IDENTITY;
		const remoteAuthority = typeof this._options.resourceIdentity === 'string' && this._options.resourceIdentity.startsWith(`${Schemas.vscodeRemote}://`)
			? URI.parse(this._options.resourceIdentity).authority : undefined;

		const trustedUris: string[] = [];
		const seenTrusted = new Set<string>();
		const addHostUri = (uri: URI) => {
			const hostUri = this._options.resourceUris.toAgentHost(uri);
			if (hostUri.scheme !== Schemas.file) {
				return;
			}
			const serialized = hostUri.toString();
			if (!seenTrusted.has(serialized)) {
				seenTrusted.add(serialized);
				trustedUris.push(serialized);
			}
		};

		if (isLocal) {
			for (const uri of this._workspaceTrustManagementService.getTrustedUris()) {
				if (uri.scheme === Schemas.file) {
					addHostUri(uri);
				}
			}
			this._dispatch({ enabled: true, trustedUris });
			return undefined;
		}

		const matchingRemoteAuthorities = this._collectMatchingRemoteAuthorities(remoteAuthority);
		for (const uri of this._workspaceTrustManagementService.getTrustedUris()) {
			if (uri.scheme === AGENT_HOST_SCHEME && isEqualAuthority(uri.authority, this._options.connectionAuthority) && isAgentHostFileUri(uri)) {
				addHostUri(uri);
			} else if (uri.scheme === Schemas.vscodeRemote && matchingRemoteAuthorities.some(authority => isEqualAuthority(uri.authority, authority))) {
				addHostUri(remoteAuthority !== undefined
					? uri.with({ authority: remoteAuthority, query: '', fragment: '' })
					: URI.from({ scheme: AGENT_HOST_SCHEME, authority: this._options.connectionAuthority, path: uri.path }));
			}
		}

		// Evaluate candidate workspace URIs (e.g. Dev Container folders whose canonical trust URI lives on the host).
		const candidates: URI[] = [];
		if (typeof this._workspaceTrustManagementService.getUriTrustInfo === 'function') {
			const seenCandidates = new ResourceSet();
			const collectCandidate = (uri: URI) => {
				const belongsToConnection = (uri.scheme === AGENT_HOST_SCHEME && isEqualAuthority(uri.authority, this._options.connectionAuthority))
					|| (remoteAuthority !== undefined && uri.scheme === Schemas.vscodeRemote && isEqualAuthority(uri.authority, remoteAuthority));
				if (!belongsToConnection || seenCandidates.has(uri)) {
					return;
				}
				const hostUri = this._options.resourceUris.toAgentHost(uri);
				if (hostUri.scheme !== Schemas.file || seenTrusted.has(hostUri.toString())) {
					return;
				}
				seenCandidates.add(uri);
				candidates.push(uri);
			};
			for (const uri of this._options.candidates?.getUris() ?? []) {
				collectCandidate(uri);
			}
			for (const uri of this._trackedCandidateUris) {
				collectCandidate(uri);
			}
		}

		if (candidates.length === 0) {
			this._dispatch({ enabled: true, trustedUris });
			return undefined;
		}

		return (async () => {
			const results = await Promise.all(candidates.map(async candidate => {
				try {
					return (await this._workspaceTrustManagementService.getUriTrustInfo(candidate)).trusted ? candidate : undefined;
				} catch (error) {
					this._logService.warn(`[RemoteAgentHostProtocol] Failed to evaluate workspace trust for ${candidate.toString()}:`, error);
					return undefined;
				}
			}));
			if (this._store.isDisposed || generation !== this._updateGeneration || !this._options.canDispatch()) {
				return;
			}
			for (const trustedCandidate of results) {
				if (trustedCandidate) {
					addHostUri(trustedCandidate);
				}
			}
			this._dispatch({ enabled: true, trustedUris });
		})();
	}

	private _collectMatchingRemoteAuthorities(remoteAuthority: string | undefined): string[] {
		const authorities: string[] = [];
		const add = (authority: string | undefined) => {
			if (authority && !authorities.some(existing => isEqualAuthority(existing, authority))) {
				authorities.push(authority);
			}
		};
		if (remoteAuthority !== undefined) {
			add(remoteAuthority);
			add(canonicalizeSSHRemoteAuthority(remoteAuthority));
			add(getAlternateSSHRemoteAuthority(remoteAuthority));
		}
		for (const authority of this._remoteTrustAuthorities) {
			add(authority);
			add(canonicalizeSSHRemoteAuthority(authority));
			add(getAlternateSSHRemoteAuthority(authority));
		}
		return authorities;
	}

	private _dispatch(trust: IAgentHostWorkspaceTrust): void {
		if (!this._forceDispatch && structuralEquals(this._lastDispatchedTrust, trust)) {
			return;
		}
		this._forceDispatch = false;
		this._lastDispatchedTrust = trust;
		this._logService.debug(`[RemoteAgentHostProtocol] Forwarding workspace trust for ${this._options.address}: enabled=${trust.enabled}, trustedUris=${trust.trustedUris.length}`);
		if (trust.trustedUris.length > 0) {
			this._logService.trace(`[RemoteAgentHostProtocol] Trusted workspace URIs for ${this._options.address}: ${trust.trustedUris.join(', ')}`);
		}
		this._options.dispatch(trust);
	}
}
