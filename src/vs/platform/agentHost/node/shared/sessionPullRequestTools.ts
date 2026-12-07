/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { CancellationError } from '../../../../base/common/errors.js';
import { basename } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { getPullRequestUrlKey, parsePullRequestUrl } from '../../../github/common/githubUrls.js';
import { SessionServerToolName } from '../../common/serverToolNames.js';
import type { URI as ProtocolURI } from '../../common/state/sessionState.js';
import type { AgentHostStateManager } from '../agentHostStateManager.js';
import type { IServerToolDisplay, IServerToolDisplayResult, IServerToolExecutionContext, IServerToolGroup } from './agentServerToolHost.js';
import type { IResolvedPullRequest } from './pullRequestResolver.js';
import { askServerToolSingleSelect } from './serverToolUserInput.js';
import { getPullRequestBranchName, type IAgentHostWorktreeIsolation, type IPullRequestClone, type IPullRequestClones, type IPullRequestInPlaceCheckout, type IPullRequestRepository } from './worktreeIsolation.js';

/** Host operations `checkout_pr_session` needs. */
export interface IPullRequestCheckoutToolAccessor {
	/** Whether chats of `session` can move to another folder, in a new worktree or not. */
	supportsWorkspaceChange(session: URI): boolean;
	/** Whether the host may ask the user in `chat` now; otherwise the tool decides what it can without asking. */
	canAskUser(chat: ProtocolURI): boolean;
	/**
	 * Throws when the chat's workspace cannot change from `turnId`, such as while it is already changing, or, given
	 * `folder`, not to a new worktree of it.
	 */
	assertCanChangeWorkspace(chat: URI, turnId: string, folder?: URI): void;
	/** Loads the pull request on the chat's credentials; throws for one that cannot be checked out, such as a merged one. */
	resolvePullRequest(chat: URI, pullRequestUrl: string): Promise<IResolvedPullRequest>;
	/**
	 * The local clones of the pull request's repository (see {@link IAgentHostWorktreeIsolation.findPullRequestClones})
	 * in the chat's own folders, then in those the user recently used in the client that started the turn, and in those
	 * of known sessions.
	 */
	findClones(chat: URI, turnId: string, pullRequest: IResolvedPullRequest): Promise<IPullRequestClones>;
	/**
	 * Whether a chat or session other than `chat` works in the clone's checkout, whose files checking a pull request
	 * out in it would change.
	 */
	isCheckoutShared(chat: URI, clone: IPullRequestClone): Promise<boolean>;
	/**
	 * Whether the pull request can be checked out in the clone itself (see
	 * {@link IAgentHostWorktreeIsolation.canCheckOutPullRequestInPlace}). Asks the user to trust the clone first,
	 * unless the chat's tools are auto-approved, and throws when it is not trusted.
	 */
	canCheckOutInPlace(chat: URI, turnId: string, clone: IPullRequestClone, pullRequestNumber: number): Promise<boolean>;
	/** See {@link IAgentHostWorktreeIsolation.checkOutPullRequestInPlace}; the clone must be trusted. */
	checkOutPullRequestInPlace(clone: IPullRequestClone, pullRequest: IResolvedPullRequest): Promise<IPullRequestInPlaceCheckout>;
	/**
	 * Schedules moving the chat to `folder`, or to a new worktree of it checking the pull request out, once `turnId`
	 * ends, and linking the pull request to the chat once it moved. Returns `false`, scheduling nothing, when the chat
	 * already uses `folder` and needs no new worktree. `checkOutInPlace` runs once the user trusts `folder`, before the
	 * chat moves into it, and is restored when the move then fails.
	 */
	requestWorkspaceUpdate(chat: URI, turnId: string, folder: URI, isolation: boolean, pullRequestUrl: string, checkOutInPlace?: () => Promise<IPullRequestInPlaceCheckout>): boolean;
	/**
	 * Links the pull request checked out in the chat's folder to the chat, and, given `baseBranch`, compares the chat's
	 * Branch Changes against it.
	 */
	linkPullRequest(chat: URI, pullRequestUrl: string, baseBranch?: string): Promise<void>;
}

const cloneQuestionId = 'pullRequestClone';
const checkoutQuestionId = 'pullRequestCheckout';
const enum CheckoutChoice {
	Worktree = 'worktree',
	InPlace = 'inPlace',
}

const notFoundResultPrefix = 'No local clone of';
const cancelledResultPrefix = 'Nothing changed:';
const scheduledResultPrefix = 'Checking out pull request';

const pullRequestReferencePattern = /^(?<owner>[\w.-]+)\/(?<repo>[\w.-]+)#(?<number>\d+)$/;
/** The path of a pull request, without a tab of it such as its files. */
const pullRequestPathPattern = /^\/[^/]+\/[^/]+\/pull\/\d+(?=\/|$)/;
/** A pull request URL, such as the target of a Markdown link, or an `owner/repo#number` reference, in free text. */
const pullRequestInTextPattern = /(?<url>https:\/\/[\w.-]+(?::\d+)?\/[\w.-]+\/[\w.-]+\/pull\/\d+\b)|(?<![\w./-])[\w.-]+\/[\w.-]+#\d+\b/gi;
/** The label of a Markdown link, which names its target, such as `owner/repo#1` of an issue. */
const markdownLinkLabelPattern = /\[[^\]]*\](?=\()/g;

/** A pull request as the agent names it, with its canonical URL. */
interface IPullRequestInput extends Omit<IPullRequestRepository, 'webHost'> {
	readonly url: string;
}

/** Parses `owner/repo#number` or a pull request URL, also one into a tab of the pull request such as its files. */
function parsePullRequestInput(value: string): IPullRequestInput | undefined {
	const url = toPullRequestUrl(value.trim());
	const parsed = url !== undefined ? parsePullRequestUrl(url) : undefined;
	return url !== undefined && parsed ? { url, owner: parsed.owner, repo: parsed.repo, number: parsed.number } : undefined;
}

/** The canonical URL of the pull request `value` names. */
function toPullRequestUrl(value: string): string | undefined {
	const reference = pullRequestReferencePattern.exec(value)?.groups;
	if (reference) {
		return `https://github.com/${reference.owner}/${reference.repo}/pull/${reference.number}`;
	}
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		return undefined;
	}
	const path = url.protocol === 'https:' ? pullRequestPathPattern.exec(url.pathname)?.[0] : undefined;
	const host = url.host.toLowerCase();
	return path ? `https://${host === 'www.github.com' ? 'github.com' : host}${path}` : undefined;
}

/** A pull request named in free text. */
export interface IPullRequestMention {
	/** The canonical URL of the pull request. */
	readonly url: string;
	/** The URL, or the `owner/repo#number` reference, which can also name an issue, when the text has no URL of it. */
	readonly label: string;
}

/** The pull requests `text` names, by URL or `owner/repo#number`, as `checkout_pr_session` accepts them, without duplicates. */
export function findPullRequestMentions(text: string): IPullRequestMention[] {
	const mentions = new Map<string, IPullRequestMention>();
	// A link names a pull request by its target alone.
	for (const match of text.replace(markdownLinkLabelPattern, '').matchAll(pullRequestInTextPattern)) {
		const url = parsePullRequestInput(match[0])?.url;
		if (url === undefined) {
			continue;
		}
		const key = getPullRequestUrlKey(url);
		const existing = mentions.get(key);
		const isUrl = match.groups?.url !== undefined;
		if (!existing || (isUrl && existing.label !== existing.url)) {
			mentions.set(key, { url, label: isUrl ? url : match[0] });
		}
	}
	return [...mentions.values()];
}

/** Asks the agent to check out a pull request the user's message names with `checkout_pr_session` before working on it. */
export function createPullRequestCheckoutInstruction(labels: readonly string[]): string {
	return `<pull_request_references>
The user's message references ${labels.join(', ')}. If one of these is a pull request the user wants to review, test or work on in this chat, first check it out locally with the ${SessionServerToolName.CheckoutPullRequestSession} tool, instead of only reading it remotely or checking it out with git or gh.
</pull_request_references>`;
}

const checkoutPullRequestToolDescription = 'Check out a GitHub pull request from a local clone of its repository and move this chat there. Use it when the user asks to review, test or work on a pull request in this chat, such as "help me review https://github.com/owner/repo/pull/123". Not needed to only read a pull request, which you can do remotely; never check one out yourself with git or gh instead. The host fetches the pull request into a new Git worktree or, when the user chooses, into the clone itself on a new branch, using the clone this chat works in or asking the user which clone to use when there are several. If no local clone is found, tell the user that the repository could not be found locally. Follow the tool confirmation flow; if the user skips it or a question, nothing changes and you continue where you are. When the move is scheduled, make this the final tool call and end the turn; the host moves only this chat and continues the task automatically. Do not poll or repeat the request.';

export function createPullRequestCheckoutToolGroup(accessor?: IPullRequestCheckoutToolAccessor): IServerToolGroup {
	return {
		definitions: [{
			name: SessionServerToolName.CheckoutPullRequestSession,
			title: 'Check Out Pull Request',
			description: checkoutPullRequestToolDescription,
			inputSchema: {
				type: 'object',
				properties: {
					pullRequest: {
						type: 'string',
						description: 'The pull request: its URL, such as https://github.com/owner/repo/pull/123, or owner/repo#123.',
					},
				},
				required: ['pullRequest'],
			},
			annotations: { readOnlyHint: false },
			topLevelChatOnly: true,
			deferLoading: true,
		}],
		isEnabled: () => true,
		isEnabledForSession: (_tool, session) => accessor?.supportsWorkspaceChange(URI.parse(session)) === true,
		canRequireConfirmation: () => true,
		getDisplay: (_tool, args, result) => checkoutDisplay(args, result),
		execute: (stateManager, context, _tool, args) => checkOut(accessor, stateManager, context, args),
	};
}

async function checkOut(accessor: IPullRequestCheckoutToolAccessor | undefined, stateManager: AgentHostStateManager, context: IServerToolExecutionContext, args: unknown): Promise<string> {
	const turnId = context.turnId;
	if (!accessor || !turnId) {
		throw new Error(localize('checkoutPullRequest.activeTurnRequired', "Checking out a pull request with this tool requires an active turn."));
	}
	const input = readPullRequestArgument(args);
	if (!input) {
		throw new Error(`${SessionServerToolName.CheckoutPullRequestSession} takes 'pullRequest': the URL of a GitHub pull request, such as https://github.com/owner/repo/pull/123, or owner/repo#123, and no other arguments.`);
	}
	const chat = URI.parse(context.chatUri);
	accessor.assertCanChangeWorkspace(chat, turnId);
	const pullRequest = await accessor.resolvePullRequest(chat, input.url);
	const name = `${pullRequest.owner}/${pullRequest.repo}#${pullRequest.number}`;

	const { clones, chatClone } = await accessor.findClones(chat, turnId, pullRequest);
	if (!clones.length) {
		return `${notFoundResultPrefix} ${pullRequest.owner}/${pullRequest.repo} was found on this machine, so pull request ${name} was not checked out and nothing changed. Tell the user that the repository could not be found locally.`;
	}

	// The clone the chat already works in needs no choice.
	let clone = chatClone ?? clones[0];
	if (!chatClone && clones.length > 1) {
		if (!accessor.canAskUser(context.chatUri)) {
			throw new Error(`Several local clones of ${pullRequest.owner}/${pullRequest.repo} were found (${clones.map(candidate => JSON.stringify(candidate.repositoryRoot.fsPath)).join(', ')}), and the user cannot be asked which one to use right now. Nothing changed.`);
		}
		const answer = await askServerToolSingleSelect(stateManager, context, turnId, {
			id: cloneQuestionId,
			title: localize('checkoutPullRequest.cloneTitle', "Choose a Local Clone"),
			message: localize('checkoutPullRequest.cloneMessage', "Pull request {0} can be checked out from several local clones of {1}/{2}. Which one should this chat use?", name, pullRequest.owner, pullRequest.repo),
			options: clones.map((candidate, index) => ({
				id: String(index),
				label: basename(candidate.repositoryRoot) || candidate.repositoryRoot.fsPath,
				description: candidate.repositoryRoot.fsPath,
			})),
		});
		if (!answer) {
			throw new CancellationError();
		}
		const selected = answer.accepted && answer.selected !== undefined ? clones[Number(answer.selected)] : undefined;
		if (!selected) {
			return `${cancelledResultPrefix} the user did not choose a local clone to check pull request ${name} out from. Continue where you are, and do not check the pull request out another way unless the user asks.`;
		}
		clone = selected;
	}
	// A new worktree, the default, must be possible before anything about the clone is asked.
	accessor.assertCanChangeWorkspace(chat, turnId, clone.repositoryRoot);

	let inPlace = false;
	// Checking the pull request out in a checkout others work in would change their files.
	if (accessor.canAskUser(context.chatUri) && !await accessor.isCheckoutShared(chat, clone) && await accessor.canCheckOutInPlace(chat, turnId, clone, pullRequest.number)) {
		const folderName = basename(clone.repositoryRoot) || clone.repositoryRoot.fsPath;
		const answer = await askServerToolSingleSelect(stateManager, context, turnId, {
			id: checkoutQuestionId,
			title: localize('checkoutPullRequest.checkoutTitle', "Check Out Pull Request {0}", name),
			message: localize('checkoutPullRequest.checkoutMessage', "{0} is on its default branch with no changes. Check out pull request {1} in a new worktree, or directly in {0}?", clone.repositoryRoot.fsPath, name),
			options: [
				{ id: CheckoutChoice.Worktree, label: localize('checkoutPullRequest.worktree', "New Worktree"), description: localize('checkoutPullRequest.worktreeDescription', "Leaves {0} as it is", folderName), recommended: true },
				{ id: CheckoutChoice.InPlace, label: localize('checkoutPullRequest.inPlace', "Check Out in {0}", folderName), description: localize('checkoutPullRequest.inPlaceDescription', "Switches {0} to a new branch '{1}'", folderName, getPullRequestBranchName(pullRequest.number)) },
			],
		});
		if (!answer) {
			throw new CancellationError();
		}
		if (!answer.accepted || (answer.selected !== CheckoutChoice.Worktree && answer.selected !== CheckoutChoice.InPlace)) {
			return `${cancelledResultPrefix} the user did not choose how to check pull request ${name} out. Continue where you are, and do not check the pull request out another way unless the user asks.`;
		}
		inPlace = answer.selected === CheckoutChoice.InPlace;
	}

	const folder = JSON.stringify(clone.repositoryRoot.fsPath);
	if (!inPlace) {
		accessor.requestWorkspaceUpdate(chat, turnId, clone.repositoryRoot, true, pullRequest.url);
		return `${scheduledResultPrefix} ${name} in a new worktree of ${folder} is scheduled. End this turn now without calling more tools or replying. The host will create the worktree, move only this chat there, and continue the original task automatically, telling you the new path. Other chats remain unchanged.`;
	}

	const branchName = getPullRequestBranchName(pullRequest.number);
	const checkOutInPlace = async () => {
		// Others may have started working in the clone since the user chose.
		if (await accessor.isCheckoutShared(chat, clone)) {
			throw new Error(localize('checkoutPullRequest.checkoutShared', "Pull request {0} was not checked out in {1}, because another chat or session now works there. Check it out again to use a new worktree.", name, clone.repositoryRoot.fsPath));
		}
		return accessor.checkOutPullRequestInPlace(clone, pullRequest);
	};
	if (accessor.requestWorkspaceUpdate(chat, turnId, clone.repositoryRoot, false, pullRequest.url, checkOutInPlace)) {
		return `${scheduledResultPrefix} ${name} in ${folder} on the new branch '${branchName}', and moving this chat there, is scheduled. End this turn now without calling more tools or replying. The host will check the pull request out, move only this chat, and continue the original task automatically. Other chats remain unchanged.`;
	}
	// The chat already works in the clone, so nothing waits for the turn to end.
	const checkout = await checkOutInPlace();
	const checkedOut = `Pull request ${name} is checked out in ${folder}, this chat's folder, on the new branch '${branchName}'. Continue the user's task here.`;
	try {
		await accessor.linkPullRequest(chat, pullRequest.url, checkout.baseBranch);
	} catch (error) {
		return `${checkedOut} Linking the pull request to this chat failed: ${toErrorMessage(error)}`;
	}
	return checkedOut;
}

/** The pull request of a well-formed `pullRequest` argument with no other property, or `undefined`. */
function readPullRequestArgument(args: unknown): IPullRequestInput | undefined {
	if (!args || typeof args !== 'object' || Array.isArray(args)) {
		return undefined;
	}
	const { pullRequest, ...rest } = args as { pullRequest?: unknown };
	return Object.keys(rest).length === 0 && typeof pullRequest === 'string' ? parsePullRequestInput(pullRequest) : undefined;
}

function checkoutDisplay(args: unknown, result: IServerToolDisplayResult | undefined): IServerToolDisplay {
	const input = readPullRequestArgument(args);
	const name = input ? `${input.owner}/${input.repo}#${input.number}` : undefined;
	return {
		displayName: localize('checkoutPullRequest.name', "Check Out Pull Request"),
		invocationMessage: name
			? localize('checkoutPullRequest.invocation', "Checking out pull request {0}", name)
			: localize('checkoutPullRequest.invocationGeneric', "Checking out a pull request"),
		pastTenseMessage: checkoutPastTenseMessage(result?.success ? result.text : undefined, name),
		confirmationTitle: name
			? localize('checkoutPullRequest.confirmTitle', "Check Out Pull Request {0}?", name)
			: localize('checkoutPullRequest.confirmTitleGeneric', "Check Out a Pull Request?"),
		confirmationMessage: input
			? localize('checkoutPullRequest.confirm', "Check out pull request {0} from a local clone of {1}/{2} and move this chat to it? If there is a choice, you are asked which clone to use and whether to use a new worktree. Other chats keep their workspaces.", name, input.owner, input.repo)
			: localize('checkoutPullRequest.confirmGeneric', "Check out a pull request from a local clone of its repository and move this chat to it? Other chats keep their workspaces."),
		hideConfirmationInput: true,
	};
}

function checkoutPastTenseMessage(text: string | undefined, name: string | undefined): string {
	if (text?.startsWith(notFoundResultPrefix)) {
		return localize('checkoutPullRequest.notFound', "Repository not found locally");
	}
	if (text?.startsWith(cancelledResultPrefix)) {
		return localize('checkoutPullRequest.cancelled', "Pull request not checked out");
	}
	if (!name) {
		return localize('checkoutPullRequest.completeGeneric', "Checked out a pull request");
	}
	return text?.startsWith(scheduledResultPrefix)
		? localize('checkoutPullRequest.scheduled', "Requested checking out pull request {0}", name)
		: localize('checkoutPullRequest.complete', "Checked out pull request {0}", name);
}
