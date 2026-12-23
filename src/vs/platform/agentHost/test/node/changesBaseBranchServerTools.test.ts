/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../base/common/uri.js';
import { mock } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { IAgentHostChangesetService } from '../../common/agentHostChangesetService.js';
import { BaseBranch, Branch, GitRefType, IAgentHostGitService } from '../../common/agentHostGitService.js';
import { IAgentHostGitStateService } from '../../common/agentHostGitStateService.js';
import { IAgentHostSessionStateStore } from '../../common/agentHostSessionStateStore.js';
import { buildBranchChangesetUri, buildUncommittedChangesetUri } from '../../common/changesetUri.js';
import { createBaseBranchCandidatesResult, LIST_BASE_BRANCHES_OPERATION_ID, readSetBaseBranchMeta } from '../../common/meta/agentBaseBranchOperationMeta.js';
import { ChangesetServerToolName } from '../../common/serverToolNames.js';
import { buildChatUri, buildDefaultChatUri, ISessionGitState, SessionStatus } from '../../common/state/sessionState.js';
import { IAgentConfigurationService } from '../../node/agentConfigurationService.js';
import { AgentHostBaseBranchOperationContribution } from '../../node/agentHostBaseBranchOperationProvider.js';
import { resolveBranchChangesetScopeForSource } from '../../node/agentHostBranchChangesetScope.js';
import { AgentHostChangesetOperationService } from '../../node/agentHostChangesetOperationService.js';
import { AgentHostChangesetSubscriptionService } from '../../node/agentHostChangesetSubscriptionService.js';
import { AgentHostFileEditCoordinator } from '../../node/agentHostFileEditCoordinator.js';
import { AgentHostStateManager, creationTimeChatStorageResource } from '../../node/agentHostStateManager.js';
import { AgentServerToolHost } from '../../node/shared/agentServerToolHost.js';
import { createChangesBaseBranchServerToolGroup, createChangesBaseBranchToolAccessor } from '../../node/shared/changesBaseBranchServerTools.js';
import { getServerToolDisplay } from '../../node/shared/serverToolGroups.js';
import { createTestChatOwnershipService } from './chatOwnershipTestUtils.js';

suite('Changes Base Branch Server Tools', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const sessionUri = 'copilot:/stack';
	const chatUri = buildDefaultChatUri(sessionUri);
	const channel = 'branch-changeset';

	function createHarness(options: { readonly hasWorkingDirectory?: boolean; readonly available?: boolean; readonly refs?: readonly string[]; readonly baseBranchRef?: string } = {}) {
		const stateManager = store.add(new AgentHostStateManager(new NullLogService()));
		stateManager.createSession({
			resource: sessionUri,
			provider: 'copilot',
			title: 'Stack',
			status: SessionStatus.Idle,
			createdAt: new Date(0).toISOString(),
			modifiedAt: new Date(0).toISOString(),
			defaultChat: chatUri,
		});
		const refs = options.refs ?? ['refs/heads/feature-b', 'refs/heads/feature-a', 'refs/remotes/origin/feature-a', 'refs/heads/main', 'refs/remotes/origin/main'];
		let baseBranchRef = options.baseBranchRef ?? 'refs/remotes/origin/main';
		const setRefs: string[] = [];
		const host = new AgentServerToolHost(stateManager, [createChangesBaseBranchServerToolGroup({
			hasWorkingDirectory: () => options.hasWorkingDirectory ?? true,
			getBranchChangeset: chat => chat === chatUri && (options.available ?? true) ? channel : undefined,
			getBaseBranchRef: () => baseBranchRef,
			invokeChangesetOperation: async params => {
				assert.strictEqual(params.channel, channel);
				if (params.operationId === LIST_BASE_BRANCHES_OPERATION_ID) {
					return createBaseBranchCandidatesResult({ refs, defaultRef: 'refs/remotes/origin/main' });
				}
				baseBranchRef = readSetBaseBranchMeta(params)!;
				setRefs.push(baseBranchRef);
				return {};
			},
		})]);
		return {
			setRefs,
			offered: () => host.getDefinitionsForSession(sessionUri).map(definition => definition.name),
			execute: async (args?: unknown) => host.executeTool(chatUri, ChangesetServerToolName.SetChangesBaseBranch, args),
		};
	}

	test('is offered to sessions that work in a folder', () => {
		assert.deepStrictEqual({
			folder: createHarness().offered(),
			noFolder: createHarness({ hasWorkingDirectory: false }).offered(),
		}, {
			folder: [ChangesetServerToolName.SetChangesBaseBranch],
			noFolder: [],
		});
	});

	test('lists the current and default bases and the most recent branches without changing anything', async () => {
		const refs = Array.from({ length: 32 }, (_, index) => `refs/heads/branch-${index}`);
		const harness = createHarness({ refs });
		assert.deepStrictEqual({ result: JSON.parse(await harness.execute()), setRefs: harness.setRefs }, {
			result: {
				baseBranch: 'refs/remotes/origin/main',
				defaultBaseBranch: 'refs/remotes/origin/main',
				branches: refs.slice(0, 30),
				omittedBranches: 2,
			},
			setRefs: [],
		});
	});

	test('sets a full ref or a branch name, preferring the local branch, and skips the current base', async () => {
		const harness = createHarness();
		const results = [
			await harness.execute({ ref: 'feature-a' }),
			await harness.execute({ ref: 'origin/feature-a' }),
			await harness.execute({ ref: 'refs/remotes/origin/feature-a' }),
		];
		assert.deepStrictEqual({ results, setRefs: harness.setRefs }, {
			results: [
				'Branch Changes now compare against refs/heads/feature-a instead of refs/remotes/origin/main.',
				'Branch Changes now compare against refs/remotes/origin/feature-a instead of refs/heads/feature-a.',
				'Branch Changes already compare against refs/remotes/origin/feature-a. Nothing changed.',
			],
			setRefs: ['refs/heads/feature-a', 'refs/remotes/origin/feature-a'],
		});
	});

	test('changes nothing for an unknown branch, invalid arguments or a chat whose base cannot change', async () => {
		const harness = createHarness();
		await assert.rejects(() => harness.execute({ ref: 'missing' }), /'missing' is not a branch of this chat's repository, so nothing changed\./);
		await assert.rejects(() => harness.execute({ ref: 'main', force: true }), /takes an optional 'ref'/);
		await assert.rejects(() => createHarness({ available: false }).execute({ ref: 'main' }), /cannot be changed: it works in several folders/);
		assert.deepStrictEqual(harness.setRefs, []);
	});

	const repository = URI.file('/repo').toString();
	const otherRepository = URI.file('/other').toString();
	const branches: Branch[] = [
		{ kind: GitRefType.Head, ref: 'refs/heads/feature-b', name: 'feature-b' },
		{ kind: GitRefType.Head, ref: 'refs/heads/feature-a', name: 'feature-a' },
		{ kind: GitRefType.RemoteHead, ref: 'refs/remotes/origin/main', name: 'origin/main', remote: 'origin' },
	];

	/** The tool on the host's own accessor, operation service and base branch operations, over a fake repository. */
	function createHostHarness(options: { readonly gitStateKnown?: boolean } = {}) {
		// Only the chat's Branch and Uncommitted Changes fit, so any other changeset evicts one.
		const stateManager = store.add(new AgentHostStateManager(new NullLogService(), { changesetStateRetention: { softLimit: 2 } }));
		stateManager.createSession({
			resource: sessionUri,
			provider: 'copilot',
			title: 'Stack',
			status: SessionStatus.Idle,
			createdAt: new Date(0).toISOString(),
			modifiedAt: new Date(0).toISOString(),
			workingDirectories: [repository],
			defaultChat: chatUri,
		});
		const chatOwnership = createTestChatOwnershipService(stateManager);
		const gitService = new class extends mock<IAgentHostGitService>() {
			override async getRepositoryRoot(workingDirectory: URI): Promise<URI | undefined> {
				return workingDirectory;
			}
			override async getBranches(): Promise<Branch[]> {
				return branches;
			}
			override async getBranch(_workingDirectory: URI, name: string): Promise<Branch | undefined> {
				return branches.find(branch => branch.ref === name);
			}
			override async getDefaultBranch2(): Promise<Branch | undefined> {
				return branches[2];
			}
		}();
		let baseBranchRef = 'refs/remotes/origin/main';
		// The Git state of chats whose own refresh has not happened yet.
		const staleBaseBranchRefs = new Map<string, string>();
		const gitStateService = new class extends mock<IAgentHostGitStateService>() {
			override getSessionGitState = (sessionKey: string): ISessionGitState | undefined => options.gitStateKnown === false ? undefined : { branchName: 'feature-b', baseBranchRef: staleBaseBranchRefs.get(sessionKey) ?? baseBranchRef };
			override async refreshSessionGitState(): Promise<void> { }
			override async setSessionBaseBranch(_sessionKey: string, baseBranch: BaseBranch): Promise<void> {
				baseBranchRef = baseBranch.ref;
			}
		}();
		const writes: Readonly<Record<string, string | null>>[] = [];
		const sessionStateStore = new class extends mock<IAgentHostSessionStateStore>() {
			override async writeMetadata(_session: URI, _resource: URI, values: Readonly<Record<string, string | null>>): Promise<void> {
				writes.push(values);
			}
		}();
		const registrations: string[] = [];
		const changesets = new class extends mock<IAgentHostChangesetService>() {
			// Registers a chat's static changesets as `AgentHostChangesetService` does.
			override registerStaticChangesets(chat: string): void {
				registrations.push(chat);
				stateManager.registerChangeset(buildBranchChangesetUri(resolveBranchChangesetScopeForSource(stateManager, chat).ownerUri));
				stateManager.registerChangeset(buildUncommittedChangesetUri(chat));
			}
			override refreshBranchChangeset(): void { }
		}();
		const configurationService = new class extends mock<IAgentConfigurationService>() {
			override getEffectiveWorkingDirectories(): string[] | undefined {
				return [repository];
			}
		}();
		const changesetOperations = store.add(new AgentHostChangesetOperationService(
			stateManager,
			gitStateService,
			store.add(new AgentHostChangesetSubscriptionService()),
			configurationService,
			chatOwnership,
			store.add(new AgentHostFileEditCoordinator()),
			new NullLogService(),
		));
		store.add(changesetOperations.registerContribution(store.add(new AgentHostBaseBranchOperationContribution(stateManager, chatOwnership, gitService, gitStateService, sessionStateStore, changesets, new NullLogService()))));
		const host = new AgentServerToolHost(stateManager, [createChangesBaseBranchServerToolGroup(createChangesBaseBranchToolAccessor(stateManager, chatOwnership, changesets, changesetOperations, gitStateService))]);
		return {
			stateManager,
			writes,
			registrations,
			staleBaseBranchRefs,
			execute: async (chat: string, args?: unknown) => host.executeTool(chat, ChangesetServerToolName.SetChangesBaseBranch, args),
		};
	}

	test('lists and sets the base of Branch Changes that nothing observes, also after their state was evicted', async () => {
		const h = createHostHarness();
		const channel = buildBranchChangesetUri(resolveBranchChangesetScopeForSource(h.stateManager, chatUri).ownerUri);

		const listed = JSON.parse(await h.execute(chatUri));
		h.stateManager.registerChangeset(buildUncommittedChangesetUri(buildChatUri(sessionUri, 'other-1')));
		h.stateManager.registerChangeset(buildUncommittedChangesetUri(buildChatUri(sessionUri, 'other-2')));
		const evicted = h.stateManager.getChangesetState(channel) === undefined;
		const set = await h.execute(chatUri, { ref: 'feature-a' });

		assert.deepStrictEqual({ listed, evicted, set, registrations: h.registrations, writes: h.writes }, {
			listed: {
				baseBranch: 'refs/remotes/origin/main',
				defaultBaseBranch: 'refs/remotes/origin/main',
				branches: branches.map(branch => branch.ref),
			},
			evicted: true,
			set: 'Branch Changes now compare against refs/heads/feature-a instead of refs/remotes/origin/main.',
			registrations: [chatUri, chatUri],
			writes: [{ 'agentHost.diffBaseBranch': 'refs/heads/feature-a' }],
		});
	});

	test('compares a chat\'s request against the base of the Branch Changes it shares, not its own stale Git state', async () => {
		const h = createHostHarness();
		const peerChat = buildChatUri(sessionUri, 'peer');
		h.stateManager.addChat(sessionUri, peerChat, creationTimeChatStorageResource(sessionUri, peerChat, chatUri));
		// The base moved on from origin/main before the peer's Git state was refreshed.
		await h.execute(chatUri, { ref: 'feature-a' });
		h.staleBaseBranchRefs.set(peerChat, 'refs/remotes/origin/main');

		const listed = JSON.parse(await h.execute(peerChat));
		const set = await h.execute(peerChat, { ref: 'origin/main' });

		assert.deepStrictEqual({ baseBranch: listed.baseBranch, set, writes: h.writes }, {
			baseBranch: 'refs/heads/feature-a',
			set: 'Branch Changes now compare against refs/remotes/origin/main instead of refs/heads/feature-a.',
			writes: [{ 'agentHost.diffBaseBranch': 'refs/heads/feature-a' }, { 'agentHost.diffBaseBranch': 'refs/remotes/origin/main' }],
		});
	});

	test('changes nothing in a chat of several folders or whose Git state is not known', async () => {
		const h = createHostHarness();
		const multiRootChat = buildChatUri(sessionUri, 'multi-root');
		h.stateManager.addChat(sessionUri, multiRootChat, creationTimeChatStorageResource(sessionUri, multiRootChat, chatUri), { workingDirectories: [repository, otherRepository] });
		const unknownGitState = createHostHarness({ gitStateKnown: false });
		const outcome = (promise: Promise<string>) => promise.then(result => result, (error: Error) => error.message);
		const unavailable = 'The base branch of this chat\'s Branch Changes cannot be changed: it works in several folders, in no Git repository, or in a folder whose Git state is not known yet. Nothing changed.';

		assert.deepStrictEqual({
			multiRoot: await outcome(h.execute(multiRootChat, { ref: 'feature-a' })),
			unknownGitState: await outcome(unknownGitState.execute(chatUri, { ref: 'feature-a' })),
			writes: [...h.writes, ...unknownGitState.writes],
		}, {
			multiRoot: unavailable,
			unknownGitState: unavailable,
			writes: [],
		});
	});

	test('displays the branch name, also under a transport prefix', () => {
		assert.deepStrictEqual({
			set: getServerToolDisplay(`mcp__vscode__${ChangesetServerToolName.SetChangesBaseBranch}`, { ref: 'refs/remotes/origin/feature-a' }),
			list: getServerToolDisplay(ChangesetServerToolName.SetChangesBaseBranch, {}),
		}, {
			set: {
				displayName: 'Change Base Branch',
				invocationMessage: 'Changing the base branch to origin/feature-a',
				pastTenseMessage: 'Changed the base branch to origin/feature-a',
			},
			list: {
				displayName: 'Change Base Branch',
				invocationMessage: 'Listing base branches',
				pastTenseMessage: 'Listed base branches',
			},
		});
	});
});
