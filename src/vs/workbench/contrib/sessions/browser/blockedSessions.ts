/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { derived, derivedOpts, IObservable, IReaderWithStore, observableFromEvent } from '../../../../base/common/observable.js';
import { equals } from '../../../../base/common/arrays.js';
import { ILogService, LogLevel } from '../../../../platform/log/common/log.js';
import { ISessionAgentMergeService, isPullRequestCIFixedByAgentMerge } from './sessionAgentMerge.js';
import { ISession, SessionStatus } from '../../../services/sessions/common/session.js';
import { ISessionsManagementService } from '../common/sessionsManagement.js';
import { IGitHubService } from './github/githubService.js';
import { GitHubCIOverallStatus, GitHubPullRequestState } from '../common/github/types.js';
import { getSessionPullRequests, getSessionRecordedPullRequests } from '../common/github/sessionGitHubReferences.js';
import { linkKey } from '../common/sessionLinks.js';

const LOG_PREFIX = '[BlockedSessions]';

/**
 * Why a session is surfaced as "blocked" (i.e. needs the user's attention).
 */
export const enum BlockedSessionReason {
	/** The session is waiting for the user to provide input or approve an action. */
	NeedsInput = 'needsInput',
	/** One of the session's pull requests has failing CI checks. */
	FailingCI = 'failingCI',
}

/** A blocked session paired with the reason it needs attention. */
export interface IBlockedSession {
	readonly session: ISession;
	readonly reason: BlockedSessionReason;
	/** Identifies this occurrence so a later block can be surfaced again. */
	readonly occurrenceId: string;
}

/**
 * Surfaces the set of "blocked" sessions — sessions that require the user's
 * attention. A session is considered blocked when it:
 *
 * - needs input (`SessionStatus.NeedsInput`), or
 * - has a pull request with failing CI checks (see {@link getSessionPullRequests}) while not in progress, unless
 *   Agent Merge fixes that pull request's CI (see {@link isPullRequestCIFixedByAgentMerge}).
 *
 * Archived (done) sessions are never reported as blocked.
 */
export class BlockedSessions extends Disposable {

	private readonly _allSessions: IObservable<readonly ISession[]>;

	/** The blocked sessions, most-recently-updated first. */
	readonly blockedSessions: IObservable<readonly ISession[]>;

	/** The blocked sessions paired with their reason, most-recently-updated first. */
	readonly blockedSessionsWithReasons: IObservable<readonly IBlockedSession[]>;

	/** Sessions with eligible CI failures, including sessions that also need input. */
	readonly failingCISessions: IObservable<readonly ISession[]>;

	/** Eligible failures, including working sessions, attributed separately to session headers and main chats. */
	readonly failingCIIncludingWorking: IObservable<{ readonly sessionIds: ReadonlySet<string>; readonly mainChatSessionIds: ReadonlySet<string> }>;

	constructor(
		@ISessionsManagementService private readonly _sessionsManagementService: ISessionsManagementService,
		@IGitHubService private readonly _gitHubService: IGitHubService,
		@ILogService private readonly _logService: ILogService,
		@ISessionAgentMergeService private readonly _sessionAgentMergeService: ISessionAgentMergeService,
	) {
		super();

		this._allSessions = observableFromEvent(
			this,
			this._sessionsManagementService.onDidChangeSessions,
			() => this._sessionsManagementService.getSessions(),
		);

		// Structural equality keeps the deriveds from propagating when a recompute
		// (e.g. an `updatedAt` tick that doesn't reorder, or a reason-only change)
		// yields the same result, so downstream autoruns/renders don't churn.
		this.blockedSessionsWithReasons = derivedOpts({
			owner: this,
			equalsFn: (a, b) => equals(a, b, (x, y) => x.session.sessionId === y.session.sessionId && x.reason === y.reason && x.occurrenceId === y.occurrenceId),
		}, reader => {
			const sessions = this._allSessions.read(reader);
			const blocked: IBlockedSession[] = [];
			for (const session of sessions) {
				// `derivedOpts` under-types the store-backed reader as `IReader`; it is an `IDerivedReader` at runtime.
				const blockedSession = this._getBlockedSession(reader as IReaderWithStore, session);
				if (blockedSession !== undefined) {
					blocked.push(blockedSession);
				}
			}
			blocked.sort((a, b) => b.session.updatedAt.read(reader).getTime() - a.session.updatedAt.read(reader).getTime());
			// Traced on every recompute (not only when the result changes) so a
			// session that briefly drops out — e.g. while its pull request or CI data
			// is (re)loading — is visible in the log; such a gap is what makes an
			// acknowledged block look like it came back on its own. The recompute runs
			// on every session change, hence the explicit level check.
			if (this._logService.getLevel() === LogLevel.Trace) {
				this._logService.trace(`${LOG_PREFIX} computed blocked sessions (${blocked.length} of ${sessions.length}): ${describeBlockedSessions(blocked)}`);
			}
			return blocked;
		});

		this.blockedSessions = derivedOpts({
			owner: this,
			equalsFn: (a, b) => equals(a, b, (x, y) => x.sessionId === y.sessionId),
		}, reader => this.blockedSessionsWithReasons.read(reader).map(blocked => blocked.session));

		this.failingCISessions = derived(this, reader => this._allSessions.read(reader)
			.filter(session => this._getFailingCISession(reader, session) !== undefined));
		this.failingCIIncludingWorking = derived(this, reader => {
			const sessionIds = new Set<string>();
			const mainChatSessionIds = new Set<string>();
			for (const session of this._allSessions.read(reader)) {
				const failures = this._getFailingPullRequests(reader, session, true);
				if (!failures.length) {
					continue;
				}
				sessionIds.add(session.sessionId);
				// An unrecorded folder PR belongs to the main chat. A recorded PR can belong to
				// more than one chat, even when the provider also echoes it as the folder PR.
				const nestedOnly = new Set(getSessionRecordedPullRequests(session, reader).map(pr => linkKey(pr.uri.toString())));
				for (const pr of getSessionRecordedPullRequests(session, reader, session.mainChat.read(reader))) {
					nestedOnly.delete(linkKey(pr.uri.toString()));
				}
				if (failures.some(pr => !nestedOnly.has(pr.key))) {
					mainChatSessionIds.add(session.sessionId);
				}
			}
			return { sessionIds, mainChatSessionIds };
		});
	}

	private _getBlockedSession(reader: IReaderWithStore, session: ISession): IBlockedSession | undefined {
		if (session.isArchived.read(reader)) {
			return undefined;
		}

		const status = session.status.read(reader);
		if (status === SessionStatus.NeedsInput) {
			return {
				session,
				reason: BlockedSessionReason.NeedsInput,
				occurrenceId: BlockedSessionReason.NeedsInput,
			};
		}

		return this._getFailingCISession(reader, session);
	}

	private _getFailingCISession(reader: IReaderWithStore, session: ISession): IBlockedSession | undefined {
		const failures = this._getFailingPullRequests(reader, session);
		return failures.length ? {
			session,
			reason: BlockedSessionReason.FailingCI,
			occurrenceId: `${BlockedSessionReason.FailingCI}:${failures.map(pr => pr.headSha).join(',')}`,
		} : undefined;
	}

	private _getFailingPullRequests(reader: IReaderWithStore, session: ISession, includeWorking = false): { key: string; headSha: string }[] {
		if (session.isArchived.read(reader) || (!includeWorking && session.status.read(reader) === SessionStatus.InProgress)) {
			return [];
		}

		const failures: { key: string; headSha: string }[] = [];
		for (const pullRequest of getSessionPullRequests(session, reader)) {
			// `delayedStore` (released *after* the recompute) rather than `store`
			// (released *before* it): these are ref-counted, shared models that are
			// disposed once the last reference goes away. Releasing first would drop the
			// last reference on every recompute, so each recompute would tear the loaded
			// models down and re-create empty ones — reporting the session as unblocked
			// until the data is fetched again.
			const prRef = reader.delayedStore.add(this._gitHubService.createPullRequestModelReference(pullRequest.owner, pullRequest.repo, pullRequest.number));
			const livePR = prRef.object.pullRequest.read(reader);
			if (!livePR || livePR.isDraft || livePR.state !== GitHubPullRequestState.Open) {
				continue;
			}

			const ciRef = reader.delayedStore.add(this._gitHubService.createPullRequestCIModelReference(pullRequest.owner, pullRequest.repo, livePR.number, livePR.headSha));
			if (ciRef.object.overallStatus.read(reader) === GitHubCIOverallStatus.Failure && !isPullRequestCIFixedByAgentMerge(session, pullRequest, this._sessionAgentMergeService, reader)) {
				failures.push({ key: linkKey(pullRequest.uri.toString()), headSha: livePR.headSha });
			}
		}
		return failures;
	}
}

/** Compact, log-friendly rendering of blocked sessions: `sessionId=occurrenceId`. */
export function describeBlockedSessions(blocked: readonly IBlockedSession[]): string {
	return `[${blocked.map(entry => `${entry.session.sessionId}=${entry.occurrenceId}`).join(', ')}]`;
}
