/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { createBaseBranchCandidatesResult, LIST_BASE_BRANCHES_OPERATION_ID, readSetBaseBranchMeta } from '../../common/meta/agentBaseBranchOperationMeta.js';
import { ChangesetServerToolName } from '../../common/serverToolNames.js';
import { buildDefaultChatUri, SessionStatus } from '../../common/state/sessionState.js';
import { AgentHostStateManager } from '../../node/agentHostStateManager.js';
import { AgentServerToolHost } from '../../node/shared/agentServerToolHost.js';
import { createChangesBaseBranchServerToolGroup } from '../../node/shared/changesBaseBranchServerTools.js';
import { getServerToolDisplay } from '../../node/shared/serverToolGroups.js';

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
