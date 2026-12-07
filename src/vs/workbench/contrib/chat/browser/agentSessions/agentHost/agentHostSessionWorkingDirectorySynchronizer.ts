/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Pushes the workspace folders a user adds to or removes from an Editor Window's
 * multi-root workspace to the agent-host sessions that window follows.
 *
 * ## Why
 *
 * A session's working directories are the folders its agent may read and write.
 * They are chosen when the session is created. Without this service, adding a
 * folder to the workspace would leave existing sessions unable to see it, and
 * removing one would leave them with access the user revoked.
 *
 * ## Who owns the session's folders
 *
 * The session does, on the agent host. Other clients change them too: the
 * Agents window adds and removes folders of a session that may at the same
 * time be shown in an Editor Window for its workspace. So this service never
 * makes the session's folders equal to the workspace's. It only forwards the
 * edits the user makes to this window's workspace folders — the `added` and
 * `removed` folders of each workspace folder change — and leaves every other
 * folder alone, whoever added or removed it.
 *
 * ## What "reconcile" means
 *
 * Each workspace folder change is recorded per followed session as a pending
 * edit: a folder to add or a folder to remove. A later change to the same
 * folder replaces the earlier one. Reconciling compares those pending edits
 * with the session's current directories and dispatches the ones not yet
 * applied, as `session/workingDirectorySet` and
 * `session/workingDirectoryRemoved`. An edit is dropped once the host's
 * confirmed state reflects it, so a folder another client later removes or
 * adds again stays as that client left it.
 *
 * The primary directory (index 0) is deliberately excluded from removals: it is
 * the agent's fixed process root, so a session keeps it even after the user
 * drops it from the workspace.
 *
 * ## When it runs
 *
 * `reconcile` runs automatically on any signal that could let a pending edit be
 * applied — workspace folders, workspace trust, session state, or completion of
 * the protocol handshake — and can also be awaited explicitly before sending a
 * prompt, so the agent sees the user's latest edits. Runs are serialized per
 * session, and overlapping triggers collapse into one follow-up pass. With no
 * pending edit, a run dispatches nothing.
 *
 * That pre-send pass is also the backstop for eligibility inputs that are not
 * themselves triggers, such as provider capabilities arriving after a session
 * registers.
 *
 * ## Dispatch
 *
 * Dispatch is ordinary optimistic AHP traffic: no acknowledgement is awaited.
 * The agent host stays authoritative — it validates every action, may reject
 * it, and the client then rolls back. Untrusted folders are never added, though
 * removals still proceed since they only reduce access.
 *
 * A folder the user removed from the workspace stays in the session while the
 * host would refuse its removal:
 *
 * - **Chat-scoped** — a chat lists it in its own `workingDirectories` (for
 *   example, the host pins a chat to the folders it had when another folder is
 *   added). The session state says so, and the folder is removed once no chat
 *   is scoped to it.
 * - **Refused** — the host rejected its removal for a reason the client cannot
 *   see, such as a chat being created in it or moved to it. Automatic runs do
 *   not dispatch it again until an input changes: the workspace folders, trust,
 *   the session's folders, its chats or their folders, or the registration. An explicit
 *   {@link IAgentHostSessionWorkingDirectorySynchronizer.reconcile} call, made
 *   before sending a prompt, tries it once more, since the host may have
 *   released the folder without changing anything the client can observe.
 *
 * Only sessions bound to this window's workspace are eligible; see
 * {@link AgentHostSessionWorkingDirectorySynchronizer._isEligible}.
 */

import { SequencerByKey } from '../../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { CancellationError } from '../../../../../../base/common/errors.js';
import { Disposable, DisposableStore, IDisposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { ResourceSet } from '../../../../../../base/common/map.js';
import { autorun } from '../../../../../../base/common/observable.js';
import { URI } from '../../../../../../base/common/uri.js';
import { localize } from '../../../../../../nls.js';
import { IAgentConnection } from '../../../../../../platform/agentHost/common/agentService.js';
import { IAgentSubscription } from '../../../../../../platform/agentHost/common/state/agentSubscription.js';
import { ActionType } from '../../../../../../platform/agentHost/common/state/sessionActions.js';
import { ACTION_INTRODUCED_IN, compareProtocolVersions } from '../../../../../../platform/agentHost/common/state/protocol/version/registry.js';
import { readSessionMultiRootMetadata, readSessionWorkspaceless, SessionLifecycle, SessionState } from '../../../../../../platform/agentHost/common/state/sessionState.js';
import { createDecorator } from '../../../../../../platform/instantiation/common/instantiation.js';
import { InstantiationType, registerSingleton } from '../../../../../../platform/instantiation/common/extensions.js';
import { ILogService } from '../../../../../../platform/log/common/log.js';
import { IUriIdentityService } from '../../../../../../platform/uriIdentity/common/uriIdentity.js';
import { IWorkspaceContextService, IWorkspaceFoldersChangeEvent } from '../../../../../../platform/workspace/common/workspace.js';
import { IWorkspaceTrustManagementService } from '../../../../../../platform/workspace/common/workspaceTrust.js';
import { IWorkbenchEnvironmentService } from '../../../../../services/environment/common/environmentService.js';
import { SessionConfigKey } from '../../../../../../platform/agentHost/common/sessionConfigKeys.js';
import { hasImmutablePrimaryWorkingDirectory } from './agentHostNewSessionFolderService.js';

export const IAgentHostSessionWorkingDirectorySynchronizer = createDecorator<IAgentHostSessionWorkingDirectorySynchronizer>('agentHostSessionWorkingDirectorySynchronizer');

/** A live session the synchronizer should forward this window's workspace folder edits to. */
export interface IAgentHostWorkingDirectoryRegistration {
	readonly session: URI;
	/** Agent-host provider id, used to read the provider's advertised capabilities. */
	readonly provider: string;
	readonly connection: IAgentConnection;
	/** Authoritative session state, including its current working directories. */
	readonly subscription: IAgentSubscription<SessionState>;
}

export interface IAgentHostSessionWorkingDirectorySynchronizer {
	readonly _serviceBrand: undefined;

	/**
	 * Starts following `registration` until the returned disposable is disposed.
	 * Workspace folders the user adds or removes from then on are forwarded to
	 * the session. Registering does not change the session's folders by itself.
	 */
	register(registration: IAgentHostWorkingDirectoryRegistration): IDisposable;

	/**
	 * Dispatches the workspace folder edits not yet applied to the session as
	 * add / remove actions. A no-op when there are none.
	 *
	 * Callers can await this before sending a prompt so the agent sees the
	 * user's latest edits. Rejects when a folder that needs adding is untrusted —
	 * safe removals are still dispatched first. Removals the host refused earlier
	 * are tried once more; folders a chat is scoped to are still kept.
	 */
	reconcile(session: URI, token: CancellationToken): Promise<void>;
}

interface IAgentHostWorkingDirectoryRegistrationEntry extends IAgentHostWorkingDirectoryRegistration {
	readonly store: DisposableStore;
	/**
	 * True while the subscription rolls back an action the host rejected. That
	 * rollback changes state, and reconciling on it would immediately redispatch
	 * the rejected action.
	 */
	applyingRejectedAction: boolean;
	/** A change arrived mid-run, so reconcile once more after it completes. */
	automaticReconcileAgain: boolean;
	/** An automatic reconcile is already in flight for this session. */
	automaticReconcileScheduled: boolean;
	/**
	 * True while this synchronizer dispatches its own actions. Their optimistic
	 * state updates would otherwise re-enter reconciliation.
	 */
	dispatching: boolean;
	/**
	 * Folders, in client space, the user added to the workspace and the host has
	 * not yet confirmed in the session.
	 */
	readonly pendingAdditions: ResourceSet;
	/**
	 * Folders, in client space, the user removed from the workspace and the
	 * host's confirmed state still has in the session.
	 */
	readonly pendingRemovals: ResourceSet;
	/**
	 * Folders, in client space, whose removal the host rejected. They are not
	 * dispatched again until an input changes, since the host would refuse them
	 * again.
	 */
	readonly refusedRemovals: ResourceSet;
	/** The session's folders and chats when a removal was last refused; see `_refusalInputsKey`. */
	refusedInputs: string | undefined;
}

export class AgentHostSessionWorkingDirectorySynchronizer extends Disposable implements IAgentHostSessionWorkingDirectorySynchronizer {
	declare readonly _serviceBrand: undefined;

	/** Sessions currently being followed, keyed by session URI. */
	private readonly _registrations = new Map<string, IAgentHostWorkingDirectoryRegistrationEntry>();
	/** Serializes reconciliation per session so concurrent runs cannot interleave dispatches. */
	private readonly _reconciler = new SequencerByKey<string>();

	constructor(
		@IWorkspaceContextService private readonly _workspaceContextService: IWorkspaceContextService,
		@IWorkspaceTrustManagementService private readonly _workspaceTrustManagementService: IWorkspaceTrustManagementService,
		@IWorkbenchEnvironmentService private readonly _environmentService: IWorkbenchEnvironmentService,
		@IUriIdentityService private readonly _uriIdentityService: IUriIdentityService,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
		this._register(this._workspaceContextService.onDidChangeWorkspaceFolders(e => this._onDidChangeWorkspaceFolders(e)));
		this._register(this._workspaceTrustManagementService.onDidChangeTrust(() => this._scheduleAll('workspace trust change')));
		this._register(this._workspaceTrustManagementService.onDidChangeTrustedFolders(() => this._scheduleAll('trusted folders change')));
	}

	/**
	 * Starts following a session until the returned disposable is disposed.
	 *
	 * Builds the mutable bookkeeping entry for the session and wires the four
	 * triggers that can let a pending workspace folder edit be applied, each of
	 * which schedules a reconcile:
	 *
	 * - **session state changed** — the session may have hydrated, or a chat may
	 *   have released a folder the user removed. Skipped while this synchronizer
	 *   is dispatching its own actions, and while the subscription rolls back a
	 *   host-rejected action, since either would immediately redispatch what just
	 *   happened.
	 * - **protocol handshake settled** — the working-directory actions only
	 *   exist from AHP 0.7, so a session registered before the negotiated
	 *   version is known must be re-evaluated once it arrives.
	 *
	 * Workspace-folder and trust changes are the other two triggers; they affect
	 * every session and are subscribed once in the constructor.
	 *
	 * The returned disposable removes the entry, so a session registered twice
	 * (re-subscribe after a state error) replaces the previous registration and
	 * takes over its pending edits.
	 */
	register(registration: IAgentHostWorkingDirectoryRegistration): IDisposable {
		// The Agents window has no workspace folders to follow.
		if (this._environmentService.isSessionsWindow) {
			return Disposable.None;
		}
		const key = registration.session.toString();
		const previous = this._registrations.get(key);
		previous?.store.dispose();

		const toKey = (uri: URI) => this._uriIdentityService.extUri.getComparisonKey(uri);
		const store = new DisposableStore();
		const entry: IAgentHostWorkingDirectoryRegistrationEntry = {
			...registration,
			store,
			applyingRejectedAction: false,
			automaticReconcileAgain: false,
			automaticReconcileScheduled: false,
			dispatching: false,
			pendingAdditions: new ResourceSet([...previous?.pendingAdditions ?? []], toKey),
			pendingRemovals: new ResourceSet([...previous?.pendingRemovals ?? []], toKey),
			refusedRemovals: new ResourceSet(toKey),
			refusedInputs: undefined,
		};
		// A rejected envelope is announced before the rollback lands, and cleared
		// once it has been applied, so `onDidChange` in between can be ignored.
		store.add(registration.subscription.onWillApplyAction(envelope => {
			entry.applyingRejectedAction = !!envelope.rejectionReason;
			if (envelope.rejectionReason && envelope.action.type === ActionType.SessionWorkingDirectoryRemoved) {
				const directory = registration.connection.resourceUris.fromAgentHost(URI.parse(envelope.action.directory));
				this._logService.trace(`[AgentHostWorkingDirectories] Host kept ${directory.toString()} in ${key}: ${envelope.rejectionReason}`);
				entry.refusedRemovals.add(directory);
				entry.refusedInputs = this._refusalInputsKey(registration.subscription.value, refused => entry.refusedRemovals.has(registration.connection.resourceUris.fromAgentHost(URI.parse(refused))));
			}
		}));
		store.add(registration.subscription.onDidApplyAction(() => {
			entry.applyingRejectedAction = false;
		}));
		store.add(registration.subscription.onDidChange(() => {
			if (!entry.applyingRejectedAction && !entry.dispatching) {
				this._scheduleReconcile(entry, 'subscription change');
			}
		}));
		store.add(autorun(reader => {
			// Re-runs once the handshake completes, since eligibility depends on
			// the negotiated protocol version. Also runs immediately, which
			// applies edits taken over from a replaced registration.
			registration.connection.initializeResult.read(reader);
			this._scheduleReconcile(entry, 'protocol initialization');
		}));
		// Guarded so disposing a stale registration cannot evict the entry that
		// replaced it under the same session URI.
		store.add(toDisposable(() => {
			if (this._registrations.get(key) === entry) {
				this._registrations.delete(key);
			}
		}));
		this._registrations.set(key, entry);
		return store;
	}

	/**
	 * Records the folders the user added to or removed from this window's
	 * workspace as pending edits of every followed session; a later edit of a
	 * folder replaces an earlier one.
	 */
	private _onDidChangeWorkspaceFolders(e: IWorkspaceFoldersChangeEvent): void {
		for (const registration of this._registrations.values()) {
			for (const { uri } of e.added) {
				registration.pendingRemovals.delete(uri);
				registration.pendingAdditions.add(uri);
			}
			for (const { uri } of e.removed) {
				registration.pendingAdditions.delete(uri);
				registration.pendingRemovals.add(uri);
			}
		}
		this._scheduleAll('workspace folder change');
	}

	/**
	 * Reconciles every followed session after a workspace-wide change, which
	 * also lets refused removals be tried again.
	 */
	private _scheduleAll(reason: string): void {
		for (const registration of this._registrations.values()) {
			registration.refusedRemovals.clear();
			this._scheduleReconcile(registration, reason);
		}
	}

	/**
	 * Dispatches the session's pending workspace folder edits that are not yet
	 * applied. Runs are serialized per session so two callers cannot interleave
	 * their dispatches.
	 *
	 * See {@link IAgentHostSessionWorkingDirectorySynchronizer.reconcile}.
	 */
	reconcile(session: URI, token: CancellationToken): Promise<void> {
		return this._queueReconcile(session, token, true);
	}

	private _queueReconcile(session: URI, token: CancellationToken, retryRefused: boolean): Promise<void> {
		return this._reconciler.queue(session.toString(), () => this._reconcile(session, token, retryRefused));
	}

	/**
	 * Runs an automatic reconcile, coalescing bursts: triggers arriving while a
	 * run is in flight collapse into a single follow-up pass, so a rapid series
	 * of folder changes converges on the final workspace state. Failures are
	 * logged rather than surfaced — these runs have no caller to reject to.
	 */
	private _scheduleReconcile(registration: IAgentHostWorkingDirectoryRegistrationEntry, reason: string): void {
		if (registration.automaticReconcileScheduled) {
			registration.automaticReconcileAgain = true;
			return;
		}
		registration.automaticReconcileScheduled = true;
		const run = () => {
			registration.automaticReconcileAgain = false;
			void this._queueReconcile(registration.session, CancellationToken.None, false).then(
				() => finish(),
				error => {
					this._logService.warn(`[AgentHostWorkingDirectories] Failed to reconcile ${reason}`, error);
					finish();
				},
			);
		};
		const finish = () => {
			if (this._registrations.get(registration.session.toString()) !== registration) {
				return;
			}
			if (registration.automaticReconcileAgain) {
				run();
			} else {
				registration.automaticReconcileScheduled = false;
			}
		};
		run();
	}

	private async _reconcile(session: URI, token: CancellationToken, retryRefused: boolean): Promise<void> {
		if (token.isCancellationRequested) {
			throw new CancellationError();
		}
		const registration = this._registrations.get(session.toString());
		const value = registration?.subscription.value;
		// Read the optimistic value so directories dispatched but not yet
		// confirmed by the host are not dispatched a second time.
		const state = value && !(value instanceof Error) ? value : undefined;
		if (!registration || !state || !this._isEligible(registration, state)) {
			return;
		}

		const current = state.workingDirectories?.map(directory => registration.connection.resourceUris.fromAgentHost(URI.parse(directory))) ?? [];
		if (current.length === 0) {
			return;
		}
		const toKey = (uri: URI) => this._uriIdentityService.extUri.getComparisonKey(uri);
		this._dropAppliedEdits(registration, current[0], toKey);
		if (registration.pendingAdditions.size === 0 && registration.pendingRemovals.size === 0) {
			return;
		}
		// `slice(1)` keeps the immutable primary out of the removals.
		const currentSet = new ResourceSet(current, toKey);
		const additions = [...registration.pendingAdditions].filter(directory => !currentSet.has(directory));
		const candidates = current.slice(1).filter(directory => registration.pendingRemovals.has(directory));
		if (retryRefused) {
			registration.refusedRemovals.clear();
			registration.refusedInputs = undefined;
		}
		const removals: URI[] = [];
		const kept: URI[] = [];
		// Chat scopes and refusals only matter when there is something to remove.
		if (candidates.length > 0) {
			if (registration.refusedRemovals.size > 0) {
				const isRefused = (directory: string) => registration.refusedRemovals.has(registration.connection.resourceUris.fromAgentHost(URI.parse(directory)));
				if (registration.refusedInputs !== this._refusalInputsKey(state, isRefused)) {
					registration.refusedRemovals.clear();
					registration.refusedInputs = undefined;
				}
			}
			const chatScoped = new ResourceSet(state.chats.flatMap(chat => chat.workingDirectories ?? []).map(directory => registration.connection.resourceUris.fromAgentHost(URI.parse(directory))), toKey);
			for (const directory of candidates) {
				(chatScoped.has(directory) || registration.refusedRemovals.has(directory) ? kept : removals).push(directory);
			}
		}
		if (kept.length > 0) {
			this._logService.trace(`[AgentHostWorkingDirectories] Keeping ${kept.map(directory => directory.toString()).join(', ')} in ${session.toString()}: scoped to a chat or refused by the host`);
		}
		if (additions.length === 0 && removals.length === 0) {
			return;
		}

		const trustError = await this._getAdditionTrustError(additions, token);
		if (token.isCancellationRequested) {
			throw new CancellationError();
		}
		// The registration may have been replaced or disposed while trust resolved.
		if (this._registrations.get(session.toString()) !== registration) {
			return;
		}

		registration.dispatching = true;
		try {
			// An untrusted addition blocks only the additions; removals are always
			// safe because they can only reduce the agent's access.
			if (!trustError) {
				for (const directory of additions) {
					registration.connection.dispatch(session.toString(), {
						type: ActionType.SessionWorkingDirectorySet,
						directory: registration.connection.resourceUris.toAgentHost(directory).toString(),
					});
				}
			}
			for (const directory of removals) {
				registration.connection.dispatch(session.toString(), {
					type: ActionType.SessionWorkingDirectoryRemoved,
					directory: registration.connection.resourceUris.toAgentHost(directory).toString(),
				});
			}
		} finally {
			registration.dispatching = false;
		}

		if (trustError) {
			throw trustError;
		}
	}

	/**
	 * Drops the pending edits the host's confirmed state already reflects, so a
	 * folder another client removes or adds again afterwards stays as that
	 * client left it. The primary can't be removed, so a removal of it is
	 * dropped too. Unconfirmed optimistic dispatches stay pending: the host may
	 * still reject them.
	 */
	private _dropAppliedEdits(registration: IAgentHostWorkingDirectoryRegistrationEntry, primary: URI, toKey: (uri: URI) => string): void {
		const confirmedState = registration.subscription.verifiedValue;
		if (!confirmedState || confirmedState instanceof Error) {
			return;
		}
		const confirmed = new ResourceSet((confirmedState.workingDirectories ?? []).map(directory => registration.connection.resourceUris.fromAgentHost(URI.parse(directory))), toKey);
		for (const directory of [...registration.pendingAdditions]) {
			if (confirmed.has(directory)) {
				registration.pendingAdditions.delete(directory);
			}
		}
		const primaryKey = toKey(primary);
		for (const directory of [...registration.pendingRemovals]) {
			if (!confirmed.has(directory) || toKey(directory) === primaryKey) {
				registration.pendingRemovals.delete(directory);
			}
		}
	}

	/**
	 * Identifies the session's folders, its chats and the folders each chat is
	 * scoped to, so a change to any of them can be detected. The refused folders
	 * themselves are left out: the host's rollback of a refused removal puts them
	 * back, which is not a change.
	 */
	private _refusalInputsKey(state: SessionState | Error | undefined, isRefused: (directory: string) => boolean): string | undefined {
		return state && !(state instanceof Error)
			? JSON.stringify([
				(state.workingDirectories ?? []).filter(directory => !isRefused(directory)),
				state.chats.map(chat => [chat.resource, chat.workingDirectories ?? null]),
			])
			: undefined;
	}

	/**
	 * Whether this session may follow the workspace. Requires a host that speaks
	 * the working-directory actions, a provider that supports multiple roots
	 * with a pinned primary, and a plain multi-root session still bound to the
	 * open workspace file. Excludes workspace-less, worktree-isolated, and
	 * multi-chat sessions, whose directories are not the workspace's to manage.
	 *
	 * Deliberately not a reconcile trigger: this reads `connection.rootState`,
	 * but a session registered before provider capabilities hydrate is not
	 * re-reconciled when they land. The pre-send `reconcile` re-evaluates
	 * eligibility before every prompt, so an agent never runs with stale roots —
	 * only the session's own state lags until the next trigger.
	 */
	private _isEligible(registration: IAgentHostWorkingDirectoryRegistration, state: SessionState): boolean {
		const protocolVersion = registration.connection.initializeResult.get()?.protocolVersion;
		if (state.lifecycle !== SessionLifecycle.Ready
			|| !protocolVersion
			|| compareProtocolVersions(protocolVersion, ACTION_INTRODUCED_IN[ActionType.SessionWorkingDirectorySet]) < 0
			|| readSessionWorkspaceless(state._meta)
			|| state.config?.values[SessionConfigKey.Isolation] === 'worktree'
			|| state.chats.length !== 1
			|| state.defaultChat !== state.chats[0].resource
			|| !state.workingDirectories?.length) {
			return false;
		}
		const workspace = this._workspaceContextService.getWorkspace();
		const multiRoot = readSessionMultiRootMetadata(state._meta);
		if (!multiRoot || !URI.isUri(workspace.configuration) || !this._uriIdentityService.extUri.isEqual(URI.parse(multiRoot.workspaceFile), workspace.configuration)) {
			return false;
		}
		return hasImmutablePrimaryWorkingDirectory(registration.connection.rootState.value, registration.provider);
	}

	/** Returns an error for the first untrusted folder, or `undefined` if all are trusted. */
	private async _getAdditionTrustError(additions: readonly URI[], token: CancellationToken): Promise<Error | undefined> {
		for (const directory of additions) {
			if (token.isCancellationRequested) {
				throw new CancellationError();
			}
			const { trusted } = await this._workspaceTrustManagementService.getUriTrustInfo(directory);
			if (!trusted) {
				return new Error(localize('agentHostWorkingDirectories.untrusted', "The workspace folder '{0}' is not trusted.", directory.path));
			}
		}
		return undefined;
	}
}

registerSingleton(IAgentHostSessionWorkingDirectorySynchronizer, AgentHostSessionWorkingDirectorySynchronizer, InstantiationType.Delayed);
