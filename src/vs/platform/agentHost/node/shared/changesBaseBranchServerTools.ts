/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import type { IAgentHostChangesetOperationService } from '../../common/agentHostChangesetOperationService.js';
import type { IAgentHostChangesetService } from '../../common/agentHostChangesetService.js';
import type { IAgentHostGitStateService } from '../../common/agentHostGitStateService.js';
import { buildBranchChangesetUri } from '../../common/changesetUri.js';
import { createSetBaseBranchMeta, LIST_BASE_BRANCHES_OPERATION_ID, readBaseBranchCandidatesResult, SET_BASE_BRANCH_OPERATION_ID } from '../../common/meta/agentBaseBranchOperationMeta.js';
import { ChangesetServerToolName } from '../../common/serverToolNames.js';
import type { InvokeChangesetOperationParams, InvokeChangesetOperationResult } from '../../common/state/protocol/channels-changeset/commands.js';
import { readSessionGitState, type URI as ProtocolURI } from '../../common/state/sessionState.js';
import { resolveBranchChangesetScopeForSource, resolveChangesetOwnerScope } from '../agentHostBranchChangesetScope.js';
import type { IAgentHostChatOwnershipService } from '../agentHostChatOwnershipService.js';
import type { AgentHostStateManager } from '../agentHostStateManager.js';
import type { IServerToolDisplay, IServerToolGroup } from './agentServerToolHost.js';

/** Host operations `set_changes_base_branch` needs. */
export interface IChangesBaseBranchToolAccessor {
	/** Whether `session` works in a folder, whose chats can have Branch Changes. */
	hasWorkingDirectory(session: ProtocolURI): boolean;
	/** The Branch Changes channel of `chat`, when its base branch can be changed. */
	getBranchChangeset(chat: ProtocolURI): ProtocolURI | undefined;
	/** The full ref of the branch the Branch Changes of `chat` compare against, when known. */
	getBaseBranchRef(chat: ProtocolURI): string | undefined;
	/** Runs a base branch operation as the Branch Changes base branch picker does. */
	invokeChangesetOperation(params: InvokeChangesetOperationParams): Promise<InvokeChangesetOperationResult>;
}

/** The services behind {@link IChangesBaseBranchToolAccessor} in the agent host. */
export function createChangesBaseBranchToolAccessor(
	stateManager: AgentHostStateManager,
	chatOwnership: IAgentHostChatOwnershipService,
	changesets: IAgentHostChangesetService,
	changesetOperations: IAgentHostChangesetOperationService,
	gitStateService: IAgentHostGitStateService,
): IChangesBaseBranchToolAccessor {
	const canSetBaseBranch = (channel: ProtocolURI) => stateManager.getChangesetState(channel)?.operations?.some(operation => operation.id === SET_BASE_BRANCH_OPERATION_ID) === true;
	return {
		hasWorkingDirectory: session => (stateManager.getSessionSummary(session)?.workingDirectories?.length ?? 0) > 0,
		getBranchChangeset: chat => {
			const channel = buildBranchChangesetUri(resolveBranchChangesetScopeForSource(stateManager, chat).ownerUri);
			// Nothing may observe the chat's Branch Changes, whose state can then have been evicted.
			if (!stateManager.getChangesetState(channel)) {
				changesets.registerStaticChangesets(chat);
			}
			if (!canSetBaseBranch(channel)) {
				changesetOperations.updateOperations(chat, channel);
			}
			return canSetBaseBranch(channel) ? channel : undefined;
		},
		getBaseBranchRef: chat => {
			// The chats of one folder share its Branch Changes, which compare against their owner's base: a peer's own Git state can still name an older one.
			const scope = resolveChangesetOwnerScope(stateManager, resolveBranchChangesetScopeForSource(stateManager, chat).ownerUri);
			const gitState = gitStateService.getSessionGitState?.(scope.sourceUri)
				?? (chatOwnership.isRegisteredDefaultChat(scope.sourceUri) ? readSessionGitState(stateManager.getSessionState(scope.sessionUri)?._meta) : undefined);
			return gitState?.baseBranchRef;
		},
		invokeChangesetOperation: params => changesetOperations.invokeChangesetOperation(params),
	};
}

/** The most branches a listing returns, most recently committed first. */
const maxListedBranches = 30;

const setChangesBaseBranchToolDescription = [
	'Change the base branch that this chat\'s Branch Changes compare against, or list the branches they can compare against.',
	'Use it when you work on a branch stacked on another branch, such as after creating a branch from a feature branch or opening a pull request whose base is not the default branch, so Branch Changes show only this branch\'s own changes: set it to the branch this branch is based on, or to the pull request\'s base branch.',
	'Without `ref`, nothing changes and it returns the current base, the default base and the most recently committed branches.',
	'Only Branch Changes and their base branch label change; no Git branch, commit or pull request is modified. The base is unavailable in a chat that works in several folders or in no Git repository.',
	'Setting the current base again changes nothing.',
].join(' ');

/** The `set_changes_base_branch` tool, offered to sessions that work in a folder. */
export function createChangesBaseBranchServerToolGroup(accessor?: IChangesBaseBranchToolAccessor): IServerToolGroup {
	return {
		definitions: [{
			name: ChangesetServerToolName.SetChangesBaseBranch,
			title: 'Change Base Branch',
			description: setChangesBaseBranchToolDescription,
			inputSchema: {
				type: 'object',
				properties: {
					ref: {
						type: 'string',
						description: 'The branch to compare against: a full ref such as refs/heads/feature or refs/remotes/origin/feature, or a branch name such as feature or origin/feature, which prefers a local branch. Omit to list the branches.',
					},
				},
			},
			annotations: { readOnlyHint: false },
			topLevelChatOnly: true,
			deferLoading: true,
		}],
		isEnabled: () => true,
		isEnabledForSession: (_tool, session) => accessor?.hasWorkingDirectory(session.toString()) === true,
		getDisplay: (_tool, args) => setBaseBranchDisplay(args),
		execute: (_stateManager, context, _tool, args) => setChangesBaseBranch(accessor, context.chatUri.toString(), args),
	};
}

async function setChangesBaseBranch(accessor: IChangesBaseBranchToolAccessor | undefined, chat: ProtocolURI, args: unknown): Promise<string> {
	const input = readRefArgument(args);
	if (!input) {
		throw new Error(`${ChangesetServerToolName.SetChangesBaseBranch} takes an optional 'ref': the branch to compare against, such as refs/heads/feature or origin/feature, and no other arguments.`);
	}
	const channel = accessor?.getBranchChangeset(chat);
	if (!accessor || !channel) {
		throw new Error(`The base branch of this chat's Branch Changes cannot be changed: it works in several folders, in no Git repository, or in a folder whose Git state is not known yet. Nothing changed.`);
	}
	const candidates = readBaseBranchCandidatesResult(await accessor.invokeChangesetOperation({ channel, operationId: LIST_BASE_BRANCHES_OPERATION_ID }));
	const current = accessor.getBaseBranchRef(chat);
	if (input.ref === undefined) {
		return JSON.stringify({
			baseBranch: current,
			defaultBaseBranch: candidates.defaultRef,
			branches: candidates.refs.slice(0, maxListedBranches),
			...(candidates.refs.length > maxListedBranches ? { omittedBranches: candidates.refs.length - maxListedBranches } : {}),
		});
	}
	const ref = resolveRef(input.ref, candidates.refs);
	if (!ref) {
		throw new Error(`'${input.ref}' is not a branch of this chat's repository, so nothing changed. Call ${ChangesetServerToolName.SetChangesBaseBranch} without 'ref' to list the branches.`);
	}
	if (ref === current) {
		return `Branch Changes already compare against ${ref}. Nothing changed.`;
	}
	await accessor.invokeChangesetOperation({ channel, operationId: SET_BASE_BRANCH_OPERATION_ID, _meta: createSetBaseBranchMeta(ref) });
	return current
		? `Branch Changes now compare against ${ref} instead of ${current}.`
		: `Branch Changes now compare against ${ref}.`;
}

/** The full ref `ref` names among `refs`: itself, else the local branch, else the remote branch of that name. */
function resolveRef(ref: string, refs: readonly string[]): string | undefined {
	return [ref, `refs/heads/${ref}`, `refs/remotes/${ref}`].find(candidate => refs.includes(candidate));
}

/** The `ref` of well-formed arguments, which has no other property; `ref` is `undefined` to list the branches. */
function readRefArgument(args: unknown): { readonly ref: string | undefined } | undefined {
	if (args === undefined || args === null) {
		return { ref: undefined };
	}
	if (typeof args !== 'object' || Array.isArray(args)) {
		return undefined;
	}
	const { ref, ...rest } = args as { ref?: unknown };
	if (Object.keys(rest).length > 0) {
		return undefined;
	}
	if (ref === undefined) {
		return { ref: undefined };
	}
	return typeof ref === 'string' && ref.trim() ? { ref: ref.trim() } : undefined;
}

function setBaseBranchDisplay(args: unknown): IServerToolDisplay {
	const ref = readRefArgument(args)?.ref;
	const name = ref?.replace(/^refs\/(?:heads|remotes)\//, '');
	return {
		displayName: localize('setChangesBaseBranch.name', "Change Base Branch"),
		invocationMessage: name
			? localize('setChangesBaseBranch.invocation', "Changing the base branch to {0}", name)
			: localize('setChangesBaseBranch.listInvocation', "Listing base branches"),
		pastTenseMessage: name
			? localize('setChangesBaseBranch.complete', "Changed the base branch to {0}", name)
			: localize('setChangesBaseBranch.listComplete', "Listed base branches"),
	};
}
