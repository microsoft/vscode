/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Disposable, DisposableStore, IDisposable } from '../../../../base/common/lifecycle.js';
import { derived, IObservable, IReader, ISettableObservable, observableValue } from '../../../../base/common/observable.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { ChatSendResult, IChatService } from '../../../../workbench/contrib/chat/common/chatService/chatService.js';
import { ChatAgentLocation } from '../../../../workbench/contrib/chat/common/constants.js';
import { ISession } from '../../../../workbench/services/sessions/common/session.js';
import { buildFixCIPrompt, countRequiredChecks } from '../../../../workbench/contrib/sessions/browser/fixCIChecks.js';
import { IGitHubService } from '../../../../workbench/contrib/sessions/browser/github/githubService.js';
import { GitHubPullRequestCIModel } from '../../../../workbench/contrib/sessions/browser/github/models/githubPullRequestCIModel.js';
import { ISessionAgentMergeService, isPullRequestCIFixedByAgentMerge } from '../../../../workbench/contrib/sessions/browser/sessionAgentMerge.js';
import { GitHubPullRequestState } from '../../../../workbench/contrib/sessions/common/github/types.js';
import { getSessionPullRequests } from '../../../../workbench/contrib/sessions/common/github/sessionGitHubReferences.js';
import { ISessionCIFixModel, ISessionCIFixState } from '../../../../workbench/contrib/sessions/browser/views/sessionsListRenderers.js';

/**
 * Backs the per-session "Fix CI" row shown in the blocked-sessions dropdown for
 * sessions whose pull request has failing CI checks. Exposes a reactive summary
 * of the failing/pending check counts and, on demand, submits the `fix-ci`
 * prompt to the session's chat **in the background** — the session starts
 * working without being opened or made visible.
 *
 * While a fix is being submitted the session is reported via
 * {@link hiddenSessions} so the blocked-sessions list can drop it immediately;
 * by the time the submit resolves the session is in progress and so is no longer
 * blocked, keeping it out of the list without a flicker.
 */
export class BlockedSessionsCIFixModel extends Disposable implements ISessionCIFixModel {

	/** Cached CI-state observables, keyed by session, to keep references stable and GC-friendly. */
	private readonly _states = new WeakMap<ISession, IObservable<ISessionCIFixState | undefined>>();

	/**
	 * Session ids whose fix-CI submission is in flight. Doubles as the guard that
	 * stops repeated clicks submitting duplicate prompts, and as the set the
	 * blocked-sessions indicator hides while the background work runs.
	 */
	private readonly _hiddenSessions: ISettableObservable<ReadonlySet<string>> = observableValue(this, new Set());
	readonly hiddenSessions: IObservable<ReadonlySet<string>> = this._hiddenSessions;

	constructor(
		@IGitHubService private readonly _gitHubService: IGitHubService,
		@IChatService private readonly _chatService: IChatService,
		@ILogService private readonly _logService: ILogService,
		@ISessionAgentMergeService private readonly _sessionAgentMergeService: ISessionAgentMergeService,
	) {
		super();
	}

	getCIFix(session: ISession): IObservable<ISessionCIFixState | undefined> {
		let obs = this._states.get(session);
		if (!obs) {
			obs = derived(this, reader => {
				// `delayedStore` (released *after* the recompute) keeps these ref-counted,
				// shared models alive across a recompute; `store` would release the last
				// reference first and force an empty model plus a refetch every time.
				const required = this._findFailingCIModel(session, reader, reference => reader.delayedStore.add(reference))?.requiredChecks.read(reader);
				const counts = required ? countRequiredChecks(required) : undefined;
				return counts?.failed ? { failed: counts.failed, pending: counts.pending } : undefined;
			});
			this._states.set(session, obs);
		}
		return obs;
	}

	/**
	 * The CI model of the first of the session's pull requests (see {@link getSessionPullRequests}) whose required
	 * checks fail, among those whose failures block the session as `BlockedSessions` decides: open pull requests
	 * that are not drafts and whose CI Agent Merge does not fix. Once a fix has been requested for a pull request's
	 * current head commit, it is skipped until a new commit lands (mirrors the chat input CI banner).
	 */
	private _findFailingCIModel(session: ISession, reader: IReader | undefined, acquire: <T extends IDisposable>(reference: T) => T): GitHubPullRequestCIModel | undefined {
		for (const pullRequest of getSessionPullRequests(session, reader)) {
			const livePR = acquire(this._gitHubService.createPullRequestModelReference(pullRequest.owner, pullRequest.repo, pullRequest.number)).object.pullRequest.read(reader);
			if (!livePR || livePR.isDraft || livePR.state !== GitHubPullRequestState.Open || isPullRequestCIFixedByAgentMerge(session, pullRequest, this._sessionAgentMergeService, reader)) {
				continue;
			}
			const ciModel = acquire(this._gitHubService.createPullRequestCIModelReference(pullRequest.owner, pullRequest.repo, pullRequest.number, livePR.headSha)).object;
			if (!ciModel.fixRequested.read(reader) && ciModel.requiredChecks.read(reader)?.failed.length) {
				return ciModel;
			}
		}
		return undefined;
	}

	fixCI(session: ISession): void {
		if (this._hiddenSessions.get().has(session.sessionId)) {
			return;
		}
		this._setHidden(session.sessionId, true);
		this._fixCI(session)
			.catch(err => this._logService.error('[BlockedSessionsCIFixModel] Failed to fix CI checks', err))
			// Release the optimistic hide once the submit settles: by now the
			// request has been sent and the session is in progress, so the blocked
			// model no longer reports it as blocked and it stays out of the list.
			.finally(() => this._setHidden(session.sessionId, false));
	}

	private async _fixCI(session: ISession): Promise<void> {
		// Hold our own CI-model reference for the whole flow: the session drops out
		// of the blocked list as soon as we hide it, which releases the row's
		// reference, so we must keep the model alive to build the prompt and mark
		// the fix requested.
		const store = new DisposableStore();
		try {
			const ciModel = this._findFailingCIModel(session, undefined, reference => store.add(reference));
			if (!ciModel) {
				return;
			}

			const prompt = await buildFixCIPrompt(ciModel);
			if (!prompt) {
				return;
			}

			// Load the session's chat model in the background (without opening it in
			// the UI) and submit the prompt. `session.resource.scheme` is the agent
			// id used for routing (matching the agent-host skill-button flow); an
			// unknown scheme falls back to the default agent.
			const ref = await this._chatService.acquireOrLoadSession(session.resource, ChatAgentLocation.Chat, CancellationToken.None, 'BlockedSessionsCIFix');
			if (!ref) {
				this._logService.error('[BlockedSessionsCIFixModel] Cannot fix CI checks: failed to load session', session.resource.toString());
				return;
			}
			try {
				let result = await this._chatService.sendRequest(session.resource, prompt, { agentIdSilent: session.resource.scheme });
				if (ChatSendResult.isQueued(result)) {
					result = await result.deferred;
				}
				if (ChatSendResult.isSent(result)) {
					ciModel.markFixRequested();
				} else if (ChatSendResult.isRejected(result)) {
					this._logService.error('[BlockedSessionsCIFixModel] Fix CI request rejected', result.reason);
				}
			} finally {
				ref.dispose();
			}
		} finally {
			store.dispose();
		}
	}

	private _setHidden(sessionId: string, hidden: boolean): void {
		const current = this._hiddenSessions.get();
		if (current.has(sessionId) === hidden) {
			return;
		}
		const next = new Set(current);
		if (hidden) {
			next.add(sessionId);
		} else {
			next.delete(sessionId);
		}
		this._hiddenSessions.set(next, undefined);
	}
}
