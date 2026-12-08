/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../base/common/cancellation.js';
import type { IDisposable } from '../../../base/common/lifecycle.js';
import type { IAgentHostCredentialSource } from './agentHostCredentials.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';
import type { ChangesetKind } from './changesetUri.js';
import type { InvokeChangesetOperationParams, InvokeChangesetOperationResult } from './state/protocol/channels-changeset/commands.js';
import type { ChangesetOperation, ISessionGitHubState, ISessionGitState, URI } from './state/sessionState.js';

export const IAgentHostChangesetOperationService = createDecorator<IAgentHostChangesetOperationService>('agentHostChangesetOperationService');

export const AGENT_HOST_MERGE_CHANGESET_OPERATION_ID = 'merge';
export const AGENT_HOST_CHECKOUT_CHANGESET_OPERATION_ID = 'checkout';
export const AGENT_HOST_CREATE_BRANCH_CHANGESET_OPERATION_ID = 'create-branch';
export const AGENT_HOST_COMMIT_CHANGESET_OPERATION_ID = 'commit';
export const AGENT_HOST_SYNC_CHANGESET_OPERATION_ID = 'sync';
export const AGENT_HOST_DISCARD_CHANGES_OPERATION_ID = 'discard-changes';
export const AGENT_HOST_ACCEPT_CHANGES_OPERATION_ID = 'accept-changes';

/**
 * Changeset operations advertised for a branch that already has a pull
 * request. Declared here rather than next to their handler so the client can
 * recognise them without reaching into the host-only implementation.
 */
export const AgentHostPullRequestOperationId = {
	MarkReady: 'pr-mark-ready',
	MarkReadyWithAgentMerge: 'pr-mark-ready-with-agent-merge',
	Merge: 'pr-merge',
	EnableAutoMerge: 'pr-enable-auto-merge',
	DisableAutoMerge: 'pr-disable-auto-merge',
} as const;

export const AGENT_HOST_PULL_REQUEST_OPERATION_IDS: ReadonlySet<string> = new Set(Object.values(AgentHostPullRequestOperationId));

/**
 * Changeset operations that create a pull request for the session's branch.
 * Declared here for the same reason as {@link AgentHostPullRequestOperationId}.
 * Current hosts advertise only `Create` (configured through request metadata);
 * the other variants are still handled and may be advertised by older hosts.
 */
export const AgentHostCreatePullRequestOperationId = {
	Create: 'create-pr',
	CreateDraft: 'create-draft-pr',
	CreateAutoMerge: 'create-pr-auto-merge',
	CreateAutoSquash: 'create-pr-auto-squash',
	CreateAutoRebase: 'create-pr-auto-rebase',
	CreateAgentMerge: 'create-pr-agent-merge',
	CreateDraftAgentMerge: 'create-draft-pr-agent-merge',
} as const;

/**
 * The subset that hands the merge off to GitHub's own auto-merge. Agent Merge
 * covers the same intent and replaces them on the changes button bar, which
 * drops them from the button and its dropdown.
 *
 * They stay advertised rather than being withdrawn, because the Agent Merge
 * menu keys off them to know it should stand in.
 */
export const AGENT_HOST_AUTO_MERGE_OPERATION_IDS: ReadonlySet<string> = new Set([
	AgentHostPullRequestOperationId.EnableAutoMerge,
	AgentHostPullRequestOperationId.DisableAutoMerge,
]);

/**
 * Server-side handler for a changeset operation advertised via
 * `changeset/operationsChanged`.
 *
 * The agent service validates the request shape (changeset exists, operation id
 * known, target scope matches) before invoking the handler; the handler is only
 * responsible for executing the operation.
 */
export interface IChangesetOperationHandler {
	/**
	 * Whether the operation can change the Git state of its changeset's owner: its files, index, branch, commits or upstream.
	 * After such an operation succeeds, the operation service republishes the owner's operations and refreshes its Git state,
	 * without waiting out the refresh cooldown and with the operation's credentials, before the operation returns.
	 * A failed operation is always followed by a refresh, since it may have changed the checkout part way.
	 */
	readonly changesGitState: boolean;
	/** Captures credentials at admission, before the operation waits for another operation to finish. */
	captureCredentialSource?(params: InvokeChangesetOperationParams, source?: IAgentHostCredentialSource): IAgentHostCredentialSource | undefined;
	/**
	 * Executes a previously advertised changeset operation.
	 *
	 * The handler receives the original protocol params so it can inspect the
	 * changeset channel and optional target. Validation that the operation exists
	 * on the changeset and supports the requested target scope happens before this
	 * method is called.
	 * The optional credential source is supplied by the host, never by protocol metadata.
	 */
	invoke(params: InvokeChangesetOperationParams, token: CancellationToken, source?: IAgentHostCredentialSource): Promise<InvokeChangesetOperationResult>;
}

/**
 * Context used by changeset operation contributions to decide which operations
 * to advertise for a session changeset.
 *
 * Keep this interface intentionally small. Add new fields here only when a
 * contribution genuinely needs them to compute operation availability. Likely
 * future additions include the concrete changeset URI, the session state, the
 * changeset state, or the working directory URI.
 */
export interface IChangesetOperationContext {
	/** String form of the containing session URI. */
	readonly sessionKey: string;
	/** Resource that owns the changeset. */
	readonly ownerKey?: string;
	/** Session or chat whose workspace and Git state back the changeset. */
	readonly sourceKey?: string;
	/** Expanded changeset URI whose operations are being computed. */
	readonly changesetUri: URI;
	/** Well-known changeset kind for {@link changesetUri}. */
	readonly changesetKind: ChangesetKind;
	/** Current git metadata for the session used to compute operation availability. */
	readonly gitState?: ISessionGitState;
	/** Current GitHub metadata for the session used to compute operation availability. */
	readonly gitHubState?: ISessionGitHubState;
}

/**
 * Registration surface handed to changeset operation contributions.
 *
 * Contributions use this object to install operation handlers and to report
 * when external state changes which operations should be advertised.
 */
export interface IChangesetOperationRegistry {
	/**
	 * Registers the server-side handler for one {@link ChangesetOperation.id}.
	 * The returned disposable removes only this registration.
	 */
	registerChangesetOperationHandler(operationId: string, handler: IChangesetOperationHandler): IDisposable;
	/**
	 * Notifies the contribution service that advertised operations for all static
	 * changesets in `sessionKey` should be recomputed from current session state.
	 */
	onDidChangeOperations(sessionKey: string): void;
}

/**
 * Provider of changeset operations for one feature area.
 *
 * A contribution owns the decision about which operations are available for a
 * changeset and registers the handlers that execute those operations.
 */
export interface IChangesetOperationContribution extends IDisposable {
	/**
	 * Registers every operation handler owned by this contribution. Called once
	 * when the contribution is added to the service.
	 */
	registerHandlers(registry: IChangesetOperationRegistry): IDisposable;
	/**
	 * Returns operations that should be advertised for the given changeset, or
	 * `undefined` when this contribution has nothing to offer in the context.
	 */
	getOperations(context: IChangesetOperationContext): readonly ChangesetOperation[] | undefined;
}

/**
 * Coordinates changeset operation contributions, advertised operation state,
 * and client-triggered invocation.
 */
export interface IAgentHostChangesetOperationService extends IDisposable {
	readonly _serviceBrand: undefined;

	/**
	 * Adds a contribution and registers its handlers. Disposing the returned value
	 * unregisters the handlers and disposes the contribution.
	 */
	registerContribution(contribution: IChangesetOperationContribution): IDisposable;
	/**
	 * Recomputes operations using the provided or current Git state.
	 * Without Git state, clears cached operations but defers initial publication.
	 */
	updateOperations(sessionKey: string, changeset?: string, gitState?: ISessionGitState, gitHubState?: ISessionGitHubState): void;
	/**
	 * Coalesces an event-driven refresh of the operation owners related to a
	 * session, chat, or folder resource.
	 */
	scheduleRelatedOperationsUpdate(resourceKey: string): void;
	/**
	 * Coalesces an event-driven refresh of one exact changeset owner.
	 */
	scheduleOwnerOperationsUpdate(ownerKey: string): void;

	/**
	 * Returns the operations that should be advertised for the given changeset, or
	 * `undefined` when no operations are available.
	 */
	getOperations(sessionKey: string, changeset?: string, gitState?: ISessionGitState, gitHubState?: ISessionGitHubState): readonly ChangesetOperation[] | undefined;

	/**
	 * Invokes an advertised operation after validating the changeset, operation id,
	 * and requested target scope.
	 * A credential source scopes execution to the authenticated requester.
	 */
	invokeChangesetOperation(params: InvokeChangesetOperationParams, source?: IAgentHostCredentialSource): Promise<InvokeChangesetOperationResult>;
}
