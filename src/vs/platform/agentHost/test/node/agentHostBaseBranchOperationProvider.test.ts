/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { toDisposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { mock } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import type { IChangesetOperationHandler, IChangesetOperationRegistry } from '../../common/agentHostChangesetOperationService.js';
import { IAgentHostChangesetService, IRefreshBranchChangesetOptions } from '../../common/agentHostChangesetService.js';
import { BaseBranch, Branch, GitRefType, IRefQuery } from '../../common/agentHostGitService.js';
import { IAgentHostCredentialSource } from '../../common/agentHostCredentials.js';
import { IAgentHostGitStateService, IRefreshSessionGitStateOptions } from '../../common/agentHostGitStateService.js';
import { IAgentHostSessionStateStore } from '../../common/agentHostSessionStateStore.js';
import { getWorkingDirectoryScopeId } from '../../common/agentHostWorkingDirectories.js';
import { buildBranchChangesetUri, buildFolderChangesetOwnerUri, buildUncommittedChangesetUri, ChangesetKind } from '../../common/changesetUri.js';
import { createSetBaseBranchMeta, LIST_BASE_BRANCHES_OPERATION_ID, readBaseBranchCandidatesResult, SET_BASE_BRANCH_OPERATION_ID } from '../../common/meta/agentBaseBranchOperationMeta.js';
import { ActionType } from '../../common/state/sessionActions.js';
import { JsonRpcErrorCodes, ProtocolError } from '../../common/state/sessionProtocol.js';
import { buildChatUri, buildDefaultChatUri, ChangesetOperationScope, ChangesetOperationStatus, SessionStatus } from '../../common/state/sessionState.js';
import { AgentHostBaseBranchOperationContribution } from '../../node/agentHostBaseBranchOperationProvider.js';
import { resolveBranchChangesetScopeForSource } from '../../node/agentHostBranchChangesetScope.js';
import { AgentHostStateManager, creationTimeChatStorageResource } from '../../node/agentHostStateManager.js';
import { createTestChatOwnershipService } from './chatOwnershipTestUtils.js';
import { TestAgentHostGitService } from '../common/testAgentHostGitService.js';

const session = 'agent:/session';
const defaultChat = buildDefaultChatUri(session);
const sameFolderChat = buildChatUri(session, 'same-folder');
const otherFolderChat = buildChatUri(session, 'other-folder');
const repository = URI.file('/repo').toString();
const otherRepository = URI.file('/other').toString();

const branches: Branch[] = [
	{ kind: GitRefType.Head, ref: 'refs/heads/feature', name: 'feature' },
	{ kind: GitRefType.RemoteHead, ref: 'refs/remotes/origin/main', name: 'origin/main', remote: 'origin' },
	{ kind: GitRefType.Head, ref: 'refs/heads/main', name: 'main', upstream: { ref: 'refs/remotes/origin/main', name: 'origin/main', remote: 'origin' } },
	{ kind: GitRefType.RemoteHead, ref: 'refs/remotes/origin/release/1.90', name: 'origin/release/1.90', remote: 'origin' },
	{ kind: GitRefType.RemoteHead, ref: 'refs/remotes/upstream/fix', name: 'upstream/fix', remote: 'upstream' },
	{ kind: GitRefType.Head, ref: 'refs/heads/fix', name: 'fix' },
];

async function errorCode(promise: Promise<unknown>): Promise<number | undefined> {
	try {
		await promise;
	} catch (error) {
		return error instanceof ProtocolError ? error.code : -1;
	}
	return undefined;
}

suite('AgentHostBaseBranchOperationContribution', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function createHarness(defaultBranch: Branch | undefined = branches[2]) {
		const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		stateManager.createSession({
			resource: session,
			provider: 'copilot',
			title: 'Session',
			status: SessionStatus.Idle,
			createdAt: new Date(1).toISOString(),
			modifiedAt: new Date(1).toISOString(),
			workingDirectories: [repository],
			defaultChat,
		});
		stateManager.addChat(session, sameFolderChat, creationTimeChatStorageResource(session, sameFolderChat, defaultChat));
		stateManager.addChat(session, otherFolderChat, creationTimeChatStorageResource(session, otherFolderChat, defaultChat), { workingDirectories: [otherRepository] });

		const gitCalls: string[] = [];
		const gitService = new class extends TestAgentHostGitService {
			override async getRepositoryRoot(workingDirectory: URI): Promise<URI | undefined> {
				return workingDirectory;
			}
			override async getBranches(workingDirectory: URI, query?: IRefQuery): Promise<Branch[]> {
				gitCalls.push(`getBranches:${workingDirectory.toString()}:${query?.pattern}:${query?.sort}`);
				return branches;
			}
			override async getBranch(workingDirectory: URI, name: string): Promise<Branch | undefined> {
				gitCalls.push(`getBranch:${workingDirectory.toString()}:${name}`);
				// Like git, a short name resolves to a local branch before a remote one.
				const refs = name.startsWith('refs/') ? [name] : [`refs/heads/${name}`, `refs/remotes/${name}`];
				return refs.map(ref => branches.find(branch => branch.ref === ref)).find(branch => branch !== undefined);
			}
			override async getDefaultBranch2(): Promise<Branch | undefined> {
				return defaultBranch;
			}
		}();
		const chatRefreshes: { sessionKey: string; immediate?: boolean }[] = [];
		const publishedBases: { sessionKey: string; baseBranch: BaseBranch }[] = [];
		const gitStateService = new class extends mock<IAgentHostGitStateService>() {
			override async refreshSessionGitState(sessionKey: string, _source?: IAgentHostCredentialSource, options?: IRefreshSessionGitStateOptions): Promise<void> {
				chatRefreshes.push({ sessionKey, immediate: options?.immediate });
			}
			override async setSessionBaseBranch(sessionKey: string, baseBranch: BaseBranch): Promise<void> {
				publishedBases.push({ sessionKey, baseBranch });
			}
		}();
		const writes: { session: string; target: string; values: Readonly<Record<string, string | null>> }[] = [];
		const sessionStateStore = new class extends mock<IAgentHostSessionStateStore>() {
			override async writeMetadata(session: URI, resource: URI, values: Readonly<Record<string, string | null>>): Promise<void> {
				writes.push({ session: session.toString(), target: resource.toString(), values });
			}
		}();
		const branchRefreshes: { owner: string; options?: IRefreshBranchChangesetOptions }[] = [];
		const changesets = new class extends mock<IAgentHostChangesetService>() {
			override refreshBranchChangeset(owner: string, options?: IRefreshBranchChangesetOptions): void {
				branchRefreshes.push({ owner, options });
			}
		}();
		const contribution = disposables.add(new AgentHostBaseBranchOperationContribution(
			stateManager,
			createTestChatOwnershipService(stateManager),
			gitService,
			gitStateService,
			sessionStateStore,
			changesets,
			new NullLogService(),
		));

		const handlers = new Map<string, IChangesetOperationHandler>();
		const registry: IChangesetOperationRegistry = {
			registerChangesetOperationHandler: (operationId, handler) => {
				handlers.set(operationId, handler);
				return toDisposable(() => handlers.delete(operationId));
			},
			onDidChangeOperations: () => { },
		};
		disposables.add(contribution.registerHandlers(registry));

		const branchChangeset = (chat: string) => buildBranchChangesetUri(resolveBranchChangesetScopeForSource(stateManager, chat).ownerUri);
		const invoke = (operationId: string, chat: string, meta?: Record<string, unknown>) => handlers.get(operationId)!.invoke({ channel: branchChangeset(chat), operationId, _meta: meta }, CancellationToken.None);
		return { stateManager, contribution, gitCalls, chatRefreshes, publishedBases, writes, branchRefreshes, handlers, branchChangeset, invoke };
	}

	test('lists the local and remote branch refs of the changeset folder, most recently committed first, with the default ref', async () => {
		const h = createHarness();

		const result = await h.invoke(LIST_BASE_BRANCHES_OPERATION_ID, defaultChat);
		const withUnlistedDefault = await createHarness({ kind: GitRefType.RemoteHead, ref: 'refs/remotes/origin/gone', name: 'origin/gone', remote: 'origin' }).invoke(LIST_BASE_BRANCHES_OPERATION_ID, defaultChat);

		const refs = ['refs/heads/feature', 'refs/remotes/origin/main', 'refs/heads/main', 'refs/remotes/origin/release/1.90', 'refs/remotes/upstream/fix', 'refs/heads/fix'];
		assert.deepStrictEqual({ candidates: readBaseBranchCandidatesResult(result), withUnlistedDefault: readBaseBranchCandidatesResult(withUnlistedDefault), gitCalls: h.gitCalls }, {
			candidates: { refs, defaultRef: 'refs/remotes/origin/main' },
			withUnlistedDefault: { refs },
			gitCalls: [`getBranches:${repository}:refs/heads,refs/remotes:committerdate`],
		});
	});

	test('records the requested ref exactly for the changeset source, looking up that ref alone, then recomputes Branch Changes and publishes the base in the source\'s Git state before the other chats in the folder refresh theirs', async () => {
		const h = createHarness();

		const results = [
			await h.invoke(SET_BASE_BRANCH_OPERATION_ID, defaultChat, createSetBaseBranchMeta('refs/heads/main')),
			await h.invoke(SET_BASE_BRANCH_OPERATION_ID, otherFolderChat, createSetBaseBranchMeta('refs/remotes/upstream/fix')),
		];
		const errors = [
			await errorCode(h.invoke(SET_BASE_BRANCH_OPERATION_ID, defaultChat)),
			// A short name, which names a branch but is not its ref
			await errorCode(h.invoke(SET_BASE_BRANCH_OPERATION_ID, defaultChat, createSetBaseBranchMeta('main'))),
			await errorCode(h.invoke(SET_BASE_BRANCH_OPERATION_ID, defaultChat, createSetBaseBranchMeta('refs/heads/unknown'))),
			// A prefix of the refs of a remote's branches
			await errorCode(h.invoke(SET_BASE_BRANCH_OPERATION_ID, defaultChat, createSetBaseBranchMeta('refs/remotes/origin'))),
		];

		const changesGitState = { list: h.handlers.get(LIST_BASE_BRANCHES_OPERATION_ID)?.changesGitState, set: h.handlers.get(SET_BASE_BRANCH_OPERATION_ID)?.changesGitState };
		const owner = (chat: string) => resolveBranchChangesetScopeForSource(h.stateManager, chat).ownerUri;
		assert.deepStrictEqual({ results, errors, writes: h.writes, changesGitState, gitCalls: h.gitCalls, branchRefreshes: h.branchRefreshes, publishedBases: h.publishedBases, chatRefreshes: h.chatRefreshes }, {
			results: [{}, {}],
			errors: [JsonRpcErrorCodes.InvalidParams, JsonRpcErrorCodes.InvalidParams, JsonRpcErrorCodes.InvalidParams, JsonRpcErrorCodes.InvalidParams],
			writes: [
				{ session, target: session, values: { 'agentHost.diffBaseBranch': 'refs/heads/main' } },
				{ session, target: otherFolderChat, values: { 'agentHost.diffBaseBranch': 'refs/remotes/upstream/fix' } },
			],
			// The operation service refreshes the Git state of the changeset owner itself.
			changesGitState: { list: false, set: true },
			gitCalls: [
				`getBranch:${repository}:refs/heads/main`,
				`getBranch:${otherRepository}:refs/remotes/upstream/fix`,
				`getBranch:${repository}:main`,
				`getBranch:${repository}:refs/heads/unknown`,
				`getBranch:${repository}:refs/remotes/origin`,
			],
			branchRefreshes: [
				{ owner: owner(defaultChat), options: { baseBranchChanged: true } },
				{ owner: owner(otherFolderChat), options: { baseBranchChanged: true } },
			],
			publishedBases: [
				{ sessionKey: defaultChat, baseBranch: { kind: 'local', ref: 'refs/heads/main', branch: 'main' } },
				{ sessionKey: otherFolderChat, baseBranch: { kind: 'remote', ref: 'refs/remotes/upstream/fix', remote: 'upstream', branch: 'fix' } },
			],
			chatRefreshes: [{ sessionKey: sameFolderChat, immediate: true }],
		});
	});

	test('does not advertise the operations on a folder of a session of several folders on its own, whose selection would be recorded for its conversation\'s folder', () => {
		const h = createHarness();
		// A folder no chat works in on its own
		const docs = URI.file('/docs').toString();
		h.stateManager.dispatchServerAction(session, { type: ActionType.SessionWorkingDirectorySet, directory: docs });
		const ownerKey = buildFolderChangesetOwnerUri(session, getWorkingDirectoryScopeId([docs]));

		assert.strictEqual(h.contribution.getOperations({ sessionKey: session, ownerKey, changesetUri: buildBranchChangesetUri(ownerKey), changesetKind: ChangesetKind.Branch }), undefined);
	});

	test('does not record a base for a folder of the session on its own', async () => {
		const h = createHarness();
		const third = URI.file('/third').toString();
		h.stateManager.dispatchServerAction(session, { type: ActionType.SessionWorkingDirectorySet, directory: third });
		const changesetUri = buildBranchChangesetUri(buildFolderChangesetOwnerUri(session, getWorkingDirectoryScopeId([third])));

		const set = await h.handlers.get(SET_BASE_BRANCH_OPERATION_ID)!.invoke({ channel: changesetUri, operationId: SET_BASE_BRANCH_OPERATION_ID, _meta: createSetBaseBranchMeta(branches[0].ref) }, CancellationToken.None).then(() => 'recorded', () => 'refused');

		assert.deepStrictEqual({ set, writes: h.writes }, { set: 'refused', writes: [] });
	});

	test('advertises the operations on single-folder Branch Changes only where the diff reads the recorded base', () => {
		const h = createHarness();
		const operationIds = (changesetUri: string, changesetKind: ChangesetKind) =>
			h.contribution.getOperations({ sessionKey: session, changesetUri, changesetKind })?.map(operation => operation.id);

		const branchOperations = h.contribution.getOperations({ sessionKey: session, changesetUri: h.branchChangeset(defaultChat), changesetKind: ChangesetKind.Branch });
		const uncommitted = operationIds(buildUncommittedChangesetUri(defaultChat), ChangesetKind.Uncommitted);
		const multiRootChat = buildChatUri(session, 'multi-root');
		h.stateManager.addChat(session, multiRootChat, creationTimeChatStorageResource(session, multiRootChat, defaultChat), { workingDirectories: [repository, otherRepository] });
		const multiRoot = operationIds(h.branchChangeset(multiRootChat), ChangesetKind.Branch);
		h.stateManager.dispatchServerAction(defaultChat, { type: ActionType.ChatWorkingDirectorySet, directory: URI.file('/worktree').toString() });
		const defaultChatOutsideSessionFolder = operationIds(h.branchChangeset(defaultChat), ChangesetKind.Branch);
		const peerOutsideSessionFolder = operationIds(h.branchChangeset(otherFolderChat), ChangesetKind.Branch);

		assert.deepStrictEqual({ branchOperations, uncommitted, multiRoot, defaultChatOutsideSessionFolder, peerOutsideSessionFolder }, {
			branchOperations: [{
				id: LIST_BASE_BRANCHES_OPERATION_ID,
				label: 'List Base Branches',
				description: 'List the branches that Branch Changes can compare against.',
				group: 'base-branch',
				scopes: [ChangesetOperationScope.Changeset],
				status: ChangesetOperationStatus.Idle,
			}, {
				id: SET_BASE_BRANCH_OPERATION_ID,
				label: 'Change Base Branch',
				description: 'Compare Branch Changes against another branch.',
				group: 'base-branch',
				scopes: [ChangesetOperationScope.Changeset],
				status: ChangesetOperationStatus.Idle,
			}],
			uncommitted: undefined,
			multiRoot: undefined,
			defaultChatOutsideSessionFolder: undefined,
			peerOutsideSessionFolder: [LIST_BASE_BRANCHES_OPERATION_ID, SET_BASE_BRANCH_OPERATION_ID],
		});
	});
});
