/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { URI } from '../../../../base/common/uri.js';
import { ISessionChangesetOperation } from '../../../services/sessions/common/session.js';
import { ISendRequestOptions } from './sessionsProvider.js';

export type SessionPullRequestMergeMethod = 'MERGE' | 'SQUASH' | 'REBASE';

export interface ISessionPullRequestContext {
	readonly workingDirectory: string;
	readonly repository: string;
	readonly branchName: string;
	readonly baseBranchName: string;
	readonly headOwner?: string;
	readonly upstreamBranchName?: string;
}

export interface ISessionPullRequestAgentMergeOptions {
	readonly addressReviews: boolean;
	readonly fixCI: boolean;
	readonly resolveConflicts: boolean;
	readonly mergePullRequest: 'always' | 'ifUnchanged' | 'never';
}

/** Autopilot rules to turn on for the created pull request's artifact. */
export interface ISessionPullRequestAutopilotOptions {
	readonly addressReviews: boolean;
	readonly fixCI: boolean;
	readonly resolveConflicts: boolean;
	readonly markReady: boolean;
	readonly merge: 'always' | 'ifUnchanged' | 'never';
}

export interface ISessionPullRequestOptions {
	readonly title: string;
	readonly description: string;
	readonly draft: boolean;
	readonly agentMerge: boolean;
	readonly agentMergeOptions?: ISessionPullRequestAgentMergeOptions;
	readonly autopilot?: ISessionPullRequestAutopilotOptions;
	readonly autoMergeMethod?: SessionPullRequestMergeMethod;
	readonly expectedContext?: ISessionPullRequestContext;
}

export type ISessionPullRequestChatOptions = Omit<ISessionPullRequestOptions, 'title' | 'description'>;

export interface ISessionPullRequestDetails {
	readonly title: string;
	readonly description: string;
	readonly branchName: string;
	readonly baseBranchName: string;
	readonly repository: string;
	readonly autoMergeAllowed: boolean;
	readonly mergeMethods: readonly SessionPullRequestMergeMethod[];
	readonly agentMergeAvailable: boolean;
	/** Effective session options; presence also indicates support for configuring them during creation. */
	readonly agentMergeOptions?: ISessionPullRequestAgentMergeOptions;
	/** Whether Autopilot rules can be turned on for the created pull request. */
	readonly autopilotAvailable?: boolean;
	readonly generationError?: string;
	/** Repository and branch identity to validate before submitting these details. */
	readonly context?: ISessionPullRequestContext;
}

/**
 * Thrown by {@link ISessionPullRequestCreation} when the user must sign in before the pull request can be prepared or
 * created, for example to grant repository access. The form offers {@link signIn} with the error's message.
 */
export class SessionPullRequestSignInRequiredError extends Error {
	constructor(message: string, readonly signIn: () => Promise<void>) {
		super(message);
	}
}

export interface ISessionPullRequestCreation {
	readonly operationId: string;
	/**
	 * Generates editable details without changing the repository or creating a pull request.
	 * `chat` is the chat the form was opened from, whose conversation the details describe.
	 */
	prepare(token: CancellationToken, chat?: URI): Promise<ISessionPullRequestDetails>;
	/** Validates prepared identity and carries submission choices with a normal chat request. */
	prepareChatRequest(query: string, options: ISessionPullRequestChatOptions): Promise<ISendRequestOptions>;
	/** Returns an optional plain-text outcome, including any post-creation warnings. `chat` is as for {@link prepare}. */
	create(options: ISessionPullRequestOptions, chat?: URI): Promise<string | void>;
}

/** A changeset operation that supports the Changes contribution's Create PR form. */
export interface ISessionPullRequestOperation extends ISessionChangesetOperation {
	readonly pullRequestCreation: ISessionPullRequestCreation;
}

export function isSessionPullRequestOperation(operation: ISessionChangesetOperation): operation is ISessionPullRequestOperation {
	return 'pullRequestCreation' in operation;
}
