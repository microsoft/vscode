/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../../base/common/lifecycle.js';
import { getPullRequestUrlKey } from '../../../../github/common/githubUrls.js';
import { createChatMementoKey, type IAgentHostChatContribution, type IAgentHostChatContributionContext, type IOutgoingTurn, type ISendContribution } from '../../../common/agentHostChatContributionsService.js';
import { SessionServerToolName } from '../../../common/serverToolNames.js';
import { readSessionArtifacts, SessionArtifactType } from '../../../common/sessionArtifacts.js';
import { MessageKind, readFolderGitHubState, type SessionSummaryMeta, type URI as ProtocolURI } from '../../../common/state/sessionState.js';
import { resolveGitHubStateFolder } from '../../agentHostBranchChangesetScope.js';
import { AgentHostStateManager, IAgentHostStateManager } from '../../agentHostStateManager.js';
import { createPullRequestCheckoutInstruction, findPullRequestMentions } from '../../shared/sessionPullRequestTools.js';

/** The pull requests, by URL key, the agent was already pointed at in the chat. */
const remindedPullRequestsMemento = createChatMementoKey<ReadonlySet<string>>('remindedPullRequests', () => new Set());

/**
 * Points the agent at `checkout_pr_session` when the user's message links or references a pull request the chat does
 * not have checked out, once per pull request and chat, so it checks the pull request out instead of only reading it
 * remotely.
 */
export class PullRequestCheckoutHintContribution extends Disposable implements IAgentHostChatContribution {
	static readonly id = 'pullRequestCheckoutHint';
	readonly order = 450;

	constructor(
		protected readonly _context: IAgentHostChatContributionContext,
		@IAgentHostStateManager private readonly _stateManager: AgentHostStateManager,
	) {
		super();
	}

	onOutgoingTurn(turn: IOutgoingTurn): ISendContribution | undefined {
		const state = this._stateManager.getSessionState(turn.session);
		if (turn.message.origin.kind !== MessageKind.User || !state?.serverTools?.some(tool => tool.name === SessionServerToolName.CheckoutPullRequestSession)) {
			return undefined;
		}
		const mentions = findPullRequestMentions(turn.message.text);
		if (!mentions.length) {
			return undefined;
		}
		const reminded = this._context.memento(remindedPullRequestsMemento, turn.chat);
		const known = new Set([...reminded.get(), ...this._chatPullRequests(turn.session, turn.chat, state._meta)]);
		const remind = mentions.filter(mention => !known.has(getPullRequestUrlKey(mention.url)));
		if (!remind.length) {
			return undefined;
		}
		reminded.set(new Set([...reminded.get(), ...remind.map(mention => getPullRequestUrlKey(mention.url))]), undefined);
		return { instructions: [createPullRequestCheckoutInstruction(remind.map(mention => mention.label))] };
	}

	/** The pull requests, by URL key, the chat already works on: those recorded as its artifacts, and those of its folder. */
	private _chatPullRequests(session: ProtocolURI, chat: ProtocolURI, meta: SessionSummaryMeta | undefined): string[] {
		const defaultChat = this._stateManager.getDefaultChat(session);
		const artifacts = readSessionArtifacts(meta)
			.filter(artifact => artifact.type === SessionArtifactType.PullRequest && artifact.isArtifact && (artifact.chat ?? defaultChat) === chat)
			.flatMap(artifact => artifact.link ?? []);
		const folder = readFolderGitHubState(meta, resolveGitHubStateFolder(this._stateManager, chat).folderKey)?.pullRequestUrls ?? [];
		return [...artifacts, ...folder].map(getPullRequestUrlKey);
	}
}
