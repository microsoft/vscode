/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { URI } from '../../../../base/common/uri.js';
import { upcastPartial } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { Branch, CheckoutBlockedByLocalChangesError, GitRefType, IGitRemote, IRemoteBranch } from '../../common/agentHostGitService.js';
import { IAgentHostGitStateService, IDraftPullRequestCheckout } from '../../common/agentHostGitStateService.js';
import { buildUncommittedChangesetUri } from '../../common/changesetUri.js';
import { CheckoutOperationPreAction, checkoutOperationMeta, createBranchOperationMeta } from '../../common/meta/agentCheckoutOperationMeta.js';
import { JsonRpcErrorCodes, ProtocolError } from '../../common/state/sessionProtocol.js';
import { buildChatUri, buildDefaultChatUri, SessionStatus } from '../../common/state/sessionState.js';
import { AgentHostCheckoutOperationHandler } from '../../node/agentHostCheckoutOperationHandler.js';
import { AgentHostStateManager, creationTimeChatStorageResource } from '../../node/agentHostStateManager.js';
import type { IAgentHostPullRequestResolver, IResolvedPullRequest } from '../../node/shared/pullRequestResolver.js';
import { TestAgentHostGitService } from '../common/testAgentHostGitService.js';

suite('AgentHostCheckoutOperationHandler', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('creates and checks out a branch from the selected base', async () => {
		const session = 'agent:/session';
		const workingDirectory = URI.file('/repo');
		const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		stateManager.createSession({
			resource: session, provider: 'copilot', title: 'Session', status: SessionStatus.Idle,
			createdAt: new Date(1).toISOString(), modifiedAt: new Date(1).toISOString(),
			workingDirectories: [workingDirectory.toString()], defaultChat: buildDefaultChatUri(session),
		});
		const calls: object[] = [];
		const git = new class extends TestAgentHostGitService {
			override async branchExists(_root: URI, name: string) { return name === 'main'; }
			override async createBranch(root: URI, name: string, options?: { readonly checkout?: boolean; readonly startPoint?: string }) {
				calls.push({ root: root.toString(), name, options });
			}
		}();
		const handler = new AgentHostCheckoutOperationHandler(
			key => stateManager.getSessionState(key), git, new NullLogService(), stateManager,
			upcastPartial<IAgentHostGitStateService>({}),
			upcastPartial<IAgentHostPullRequestResolver>({}),
		);
		const invoke = (name: string) => handler.invoke({
			channel: buildUncommittedChangesetUri(session), operationId: AgentHostCheckoutOperationHandler.OPERATION_CHECKOUT,
			_meta: createBranchOperationMeta(name, 'main'),
		}, CancellationToken.None);
		await invoke('feature/new');
		await assert.rejects(invoke('main'), /already exists/);
		await assert.rejects(invoke('-option'), /Enter a branch name/);
		await assert.rejects(handler.invoke({
			channel: buildUncommittedChangesetUri(session), operationId: AgentHostCheckoutOperationHandler.OPERATION_CHECKOUT,
			_meta: { ...checkoutOperationMeta('main'), 'vscode.createBranch': null },
		}, CancellationToken.None), /Enter a branch name/);
		assert.deepStrictEqual(calls, [
			{ root: workingDirectory.toString(), name: 'feature/new', options: { checkout: true, startPoint: 'main' } },
		]);
	});

	test('checks out the selected branch without probing the working directory', async () => {
		const session = URI.parse('agent:/session');
		const workingDirectory = URI.file('/repo');
		const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		stateManager.createSession({
			resource: session.toString(),
			provider: 'copilot',
			title: 'Session',
			status: SessionStatus.Idle,
			createdAt: new Date(1).toISOString(),
			modifiedAt: new Date(1).toISOString(),
			workingDirectories: [workingDirectory.toString()],
			defaultChat: buildDefaultChatUri(session.toString()),
		});
		const peer = buildChatUri(session.toString(), 'peer');
		const peerWorkingDirectory = URI.file('/peer-repo');
		stateManager.addChat(session.toString(), peer, creationTimeChatStorageResource(session.toString(), peer, buildDefaultChatUri(session.toString())), { workingDirectories: [peerWorkingDirectory.toString()] });
		const gitCalls: string[] = [];
		const gitService = new class extends TestAgentHostGitService {
			override async hasUncommittedChanges(resource: URI): Promise<boolean> {
				gitCalls.push(`hasUncommittedChanges:${resource.toString()}`);
				return true;
			}

			override async branchExists(resource: URI, branchName: string): Promise<boolean> {
				gitCalls.push(`branchExists:${resource.toString()}:${branchName}`);
				return branchName === 'dev';
			}

			override async checkout(resource: URI, treeish: string): Promise<void> {
				gitCalls.push(`checkout:${resource.toString()}:${treeish}`);
			}
		}();
		const handler = new AgentHostCheckoutOperationHandler(
			sessionKey => stateManager.getSessionState(sessionKey),
			gitService,
			new NullLogService(),
			stateManager,
			upcastPartial<IAgentHostGitStateService>({}),
			upcastPartial<IAgentHostPullRequestResolver>({}),
		);

		const result = await handler.invoke({
			channel: buildUncommittedChangesetUri(peer),
			operationId: AgentHostCheckoutOperationHandler.OPERATION_CHECKOUT,
			_meta: checkoutOperationMeta('dev'),
		}, CancellationToken.None);
		let optionError: ProtocolError | undefined;
		try {
			await handler.invoke({
				channel: buildUncommittedChangesetUri(session.toString()),
				operationId: AgentHostCheckoutOperationHandler.OPERATION_CHECKOUT,
				_meta: checkoutOperationMeta('-Bmain'),
			}, CancellationToken.None);
		} catch (error) {
			optionError = error as ProtocolError;
		}
		let missingBranchError: ProtocolError | undefined;
		try {
			await handler.invoke({
				channel: buildUncommittedChangesetUri(session.toString()),
				operationId: AgentHostCheckoutOperationHandler.OPERATION_CHECKOUT,
				_meta: checkoutOperationMeta('missing'),
			}, CancellationToken.None);
		} catch (error) {
			missingBranchError = error as ProtocolError;
		}

		assert.deepStrictEqual({
			gitCalls,
			message: result.message,
			optionErrorCode: optionError?.code,
			missingBranchErrorCode: missingBranchError?.code,
		}, {
			gitCalls: [
				`branchExists:${peerWorkingDirectory.toString()}:dev`,
				`checkout:${peerWorkingDirectory.toString()}:dev`,
				`branchExists:${workingDirectory.toString()}:missing`,
			],
			message: { markdown: 'Checked out branch `dev`.' },
			optionErrorCode: JsonRpcErrorCodes.InvalidParams,
			missingBranchErrorCode: JsonRpcErrorCodes.InvalidParams,
		});
	});

	test('requires and performs a pre-checkout action after checkout fails for a dirty working directory', async () => {
		const session = URI.parse('agent:/session');
		const workingDirectory = URI.file('/repo');
		const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		stateManager.createSession({
			resource: session.toString(),
			provider: 'copilot',
			title: 'Session',
			status: SessionStatus.Idle,
			createdAt: new Date(1).toISOString(),
			modifiedAt: new Date(1).toISOString(),
			workingDirectories: [workingDirectory.toString()],
			defaultChat: buildDefaultChatUri(session.toString()),
		});
		const gitCalls: string[] = [];
		const gitService = new class extends TestAgentHostGitService {
			dirty = true;

			override async branchExists(resource: URI, branchName: string): Promise<boolean> {
				gitCalls.push(`branchExists:${resource.toString()}:${branchName}`);
				return true;
			}

			override async createStash(resource: URI, options?: { readonly message?: string; readonly includeUntracked?: boolean; readonly staged?: boolean }): Promise<void> {
				gitCalls.push(`createStash:${resource.toString()}:${options?.message}:${options?.includeUntracked}:${options?.staged}`);
				this.dirty = false;
			}

			override async commitAll(resource: URI, message: string): Promise<void> {
				gitCalls.push(`commitAll:${resource.toString()}:${message}`);
				this.dirty = false;
			}

			override async checkout(resource: URI, treeish: string): Promise<void> {
				gitCalls.push(`checkout:${resource.toString()}:${treeish}`);
				if (this.dirty) {
					throw new CheckoutBlockedByLocalChangesError('Local changes would be overwritten by checkout.');
				}
			}
		}();
		const handler = new AgentHostCheckoutOperationHandler(
			sessionKey => stateManager.getSessionState(sessionKey),
			gitService,
			new NullLogService(),
			stateManager,
			upcastPartial<IAgentHostGitStateService>({}),
			upcastPartial<IAgentHostPullRequestResolver>({}),
		);
		const invoke = (preCheckoutAction?: CheckoutOperationPreAction) => handler.invoke({
			channel: buildUncommittedChangesetUri(session.toString()),
			operationId: AgentHostCheckoutOperationHandler.OPERATION_CHECKOUT,
			_meta: checkoutOperationMeta('dev', preCheckoutAction),
		}, CancellationToken.None);

		let dirtyError: ProtocolError | undefined;
		try {
			await invoke();
		} catch (error) {
			dirtyError = error as ProtocolError;
		}
		const stashResult = await invoke(CheckoutOperationPreAction.Stash);
		gitService.dirty = true;
		const commitResult = await invoke(CheckoutOperationPreAction.Commit);

		assert.deepStrictEqual({
			dirtyError: {
				code: dirtyError?.code,
				data: dirtyError?.data,
			},
			gitCalls,
			messages: [stashResult.message, commitResult.message],
		}, {
			dirtyError: {
				code: JsonRpcErrorCodes.InvalidParams,
				data: { reason: 'dirtyWorkingTree' },
			},
			gitCalls: [
				`branchExists:${workingDirectory.toString()}:dev`,
				`checkout:${workingDirectory.toString()}:dev`,
				`branchExists:${workingDirectory.toString()}:dev`,
				`createStash:${workingDirectory.toString()}:WIP: Changes before checking out dev:true:undefined`,
				`checkout:${workingDirectory.toString()}:dev`,
				`branchExists:${workingDirectory.toString()}:dev`,
				`commitAll:${workingDirectory.toString()}:WIP: Save changes before checking out dev`,
				`checkout:${workingDirectory.toString()}:dev`,
			],
			messages: [
				{ markdown: 'Checked out branch `dev`.' },
				{ markdown: 'Checked out branch `dev`.' },
			],
		});
	});

	test('checks out the head branch of a pull request, fetched from the remote of its repository with the branch it targets, moving a local branch of its name up to it, but not one that tracks another or has commits of its own, and remembers it for the draft', async () => {
		const session = URI.parse('agent:/session');
		const workingDirectory = URI.file('/repo');
		const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		stateManager.createSession({
			resource: session.toString(),
			provider: 'copilot',
			title: 'Session',
			status: SessionStatus.Idle,
			createdAt: new Date(1).toISOString(),
			modifiedAt: new Date(1).toISOString(),
			workingDirectories: [workingDirectory.toString()],
			defaultChat: buildDefaultChatUri(session.toString()),
		});
		const gitCalls: string[] = [];
		// The local branches, with the branch each tracks
		const localBranches = new Map<string, string | undefined>([
			['main', undefined],
			['mine/existing', 'refs/remotes/origin/mine/existing'],
			['mine/dirty', 'refs/remotes/origin/mine/dirty'],
			['mine/other', 'refs/remotes/upstream/mine/other'],
			['mine/behind', 'refs/remotes/origin/mine/behind'],
			['mine/ahead', 'refs/remotes/origin/mine/ahead'],
		]);
		// The local branches that are not on the commit of the branch they track
		const differentCommits = new Set(['refs/heads/mine/behind', 'refs/heads/mine/ahead']);
		const gitService = new class extends TestAgentHostGitService {
			override async getFetchRemotes(): Promise<readonly IGitRemote[]> {
				return [{ name: 'upstream', url: 'https://github.com/other/vscode.git' }, { name: 'origin', url: 'git@github.com:microsoft/vscode.git' }];
			}

			override async fetch(_resource: URI, branch: IRemoteBranch): Promise<void> {
				gitCalls.push(`fetch:${branch.ref}`);
			}

			override async revParse(_resource: URI, expression: string): Promise<string | undefined> {
				return differentCommits.has(expression) ? 'local' : 'head';
			}

			override async fastForwardBranch(_resource: URI, branchName: string, target: string): Promise<boolean> {
				gitCalls.push(`fastForwardBranch:${branchName}:${target}`);
				return branchName === 'mine/behind';
			}

			override async branchExists(_resource: URI, branchName: string): Promise<boolean> {
				return localBranches.has(branchName);
			}

			override async getBranch(_resource: URI, ref: string): Promise<Branch | undefined> {
				const name = ref.substring('refs/heads/'.length);
				const upstream = localBranches.get(name);
				return localBranches.has(name) ? { ref, name, kind: GitRefType.Head, upstream: upstream === undefined ? undefined : { ref: upstream, name: upstream, remote: '' } } : undefined;
			}

			override async createBranch(_resource: URI, branchName: string, options?: { readonly checkout?: boolean; readonly startPoint?: string; readonly track?: boolean }): Promise<void> {
				gitCalls.push(`createBranch:${branchName}:${options?.startPoint}:${options?.track}:${options?.checkout}`);
				localBranches.set(branchName, options?.startPoint);
			}

			override async deleteRefs(_resource: URI, refs: readonly string[]): Promise<void> {
				gitCalls.push(`deleteRefs:${refs.join(',')}`);
			}

			override async checkout(_resource: URI, treeish: string): Promise<void> {
				gitCalls.push(`checkout:${treeish}`);
				if (treeish.endsWith('/dirty')) {
					throw new CheckoutBlockedByLocalChangesError('Local changes would be overwritten by checkout.');
				}
			}
		}();
		const draftCheckouts: (IDraftPullRequestCheckout | undefined)[] = [];
		const handler = new AgentHostCheckoutOperationHandler(
			sessionKey => stateManager.getSessionState(sessionKey),
			gitService,
			new NullLogService(),
			stateManager,
			upcastPartial<IAgentHostGitStateService>({ setDraftPullRequestCheckout: (sessionKey, checkout) => draftCheckouts.push(sessionKey === session.toString() ? checkout : undefined) }),
			// Only pull request #42 can be loaded from GitHub; the others compare against the default branch
			upcastPartial<IAgentHostPullRequestResolver>({ resolve: async url => url.endsWith('/42') ? upcastPartial<IResolvedPullRequest>({ baseRef: 'release' }) : Promise.reject(new Error('Not found')) }),
		);
		const invoke = (treeish: string, pullRequestUrl?: string) => handler.invoke({
			channel: buildUncommittedChangesetUri(session.toString()),
			operationId: AgentHostCheckoutOperationHandler.OPERATION_CHECKOUT,
			_meta: checkoutOperationMeta(treeish, undefined, pullRequestUrl),
		}, CancellationToken.None);
		const invokeFailing = async (treeish: string, pullRequestUrl: string) => {
			try {
				await invoke(treeish, pullRequestUrl);
				return undefined;
			} catch (error) {
				return { code: (error as ProtocolError).code, message: (error as ProtocolError).message, data: (error as ProtocolError).data };
			}
		};

		const created = await invoke('feature/pr', 'https://github.com/microsoft/vscode/pull/42');
		await invoke('mine/existing', 'https://github.com/microsoft/vscode/pull/43');
		const dirtyErrors = [
			(await invokeFailing('feature/dirty', 'https://github.com/microsoft/vscode/pull/45'))?.code,
			(await invokeFailing('mine/dirty', 'https://github.com/microsoft/vscode/pull/46'))?.code,
		];
		const conflictErrors = [
			await invokeFailing('mine/other', 'https://github.com/microsoft/vscode/pull/47'),
			await invoke('mine/behind', 'https://github.com/microsoft/vscode/pull/48').then(() => undefined),
			await invokeFailing('mine/ahead', 'https://github.com/microsoft/vscode/pull/49'),
		];
		const noRemoteError = await invokeFailing('feature/fork', 'https://github.com/someone/else/pull/44');
		await invoke('main');

		const conflict = (branch: string, pullRequest: number) => ({ code: JsonRpcErrorCodes.InvalidParams, message: `The local branch '${branch}' differs from the branch of pull request #${pullRequest}.`, data: { reason: 'branchConflict' } });
		assert.deepStrictEqual({
			gitCalls,
			message: created.message,
			dirtyErrors,
			conflictErrors,
			noRemoteError,
			draftCheckouts,
		}, {
			gitCalls: [
				'fetch:refs/remotes/origin/feature/pr',
				'createBranch:feature/pr:refs/remotes/origin/feature/pr:true:undefined',
				'checkout:feature/pr',
				'fetch:refs/remotes/origin/release',
				'fetch:refs/remotes/origin/mine/existing',
				'checkout:mine/existing',
				// Local changes blocked the checkout before it switched branches: the branch created for it goes, an existing one stays
				'fetch:refs/remotes/origin/feature/dirty',
				'createBranch:feature/dirty:refs/remotes/origin/feature/dirty:true:undefined',
				'checkout:feature/dirty',
				'deleteRefs:refs/heads/feature/dirty',
				'fetch:refs/remotes/origin/mine/dirty',
				'checkout:mine/dirty',
				// Nothing is fetched or checked out for a local branch of the head branch's name that tracks another branch
				'fetch:refs/remotes/origin/mine/behind',
				'fastForwardBranch:mine/behind:refs/remotes/origin/mine/behind',
				'checkout:mine/behind',
				// Nor checked out when it cannot move up to the fetched one
				'fetch:refs/remotes/origin/mine/ahead',
				'fastForwardBranch:mine/ahead:refs/remotes/origin/mine/ahead',
				'checkout:main',
			],
			message: { markdown: 'Checked out branch `feature/pr`.' },
			dirtyErrors: [JsonRpcErrorCodes.InvalidParams, JsonRpcErrorCodes.InvalidParams],
			conflictErrors: [conflict('mine/other', 47), undefined, conflict('mine/ahead', 49)],
			noRemoteError: { code: JsonRpcErrorCodes.InvalidParams, message: 'Pull request #44 belongs to someone/else, but the repository has no remote for it.', data: undefined },
			draftCheckouts: [
				{ pullRequestUrl: 'https://github.com/microsoft/vscode/pull/42', branchName: 'feature/pr', baseBranch: 'refs/remotes/origin/release' },
				{ pullRequestUrl: 'https://github.com/microsoft/vscode/pull/43', branchName: 'mine/existing', baseBranch: undefined },
				{ pullRequestUrl: 'https://github.com/microsoft/vscode/pull/48', branchName: 'mine/behind', baseBranch: undefined },
				undefined,
			],
		});
	});

	test('does not classify unrelated checkout failures as dirty working tree conflicts', async () => {
		const session = URI.parse('agent:/session');
		const workingDirectory = URI.file('/repo');
		const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		stateManager.createSession({
			resource: session.toString(),
			provider: 'copilot',
			title: 'Session',
			status: SessionStatus.Idle,
			createdAt: new Date(1).toISOString(),
			modifiedAt: new Date(1).toISOString(),
			workingDirectories: [workingDirectory.toString()],
			defaultChat: buildDefaultChatUri(session.toString()),
		});
		const gitService = new class extends TestAgentHostGitService {
			override async branchExists(): Promise<boolean> {
				return true;
			}

			override async checkout(): Promise<void> {
				throw new Error('Branch \'dev\' is already checked out in another worktree.');
			}
		}();
		const handler = new AgentHostCheckoutOperationHandler(
			sessionKey => stateManager.getSessionState(sessionKey),
			gitService,
			new NullLogService(),
			stateManager,
			upcastPartial<IAgentHostGitStateService>({}),
			upcastPartial<IAgentHostPullRequestResolver>({}),
		);

		let checkoutError: ProtocolError | undefined;
		try {
			await handler.invoke({
				channel: buildUncommittedChangesetUri(session.toString()),
				operationId: AgentHostCheckoutOperationHandler.OPERATION_CHECKOUT,
				_meta: checkoutOperationMeta('dev'),
			}, CancellationToken.None);
		} catch (error) {
			checkoutError = error as ProtocolError;
		}

		assert.deepStrictEqual({
			code: checkoutError?.code,
			data: checkoutError?.data,
			message: checkoutError?.message,
		}, {
			code: JsonRpcErrorCodes.InternalError,
			data: undefined,
			message: 'Failed to check out \'dev\': Branch \'dev\' is already checked out in another worktree.',
		});
	});
});
