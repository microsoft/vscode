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
import { CheckoutOperationPreAction, checkoutOperationMeta } from '../../common/meta/agentCheckoutOperationMeta.js';
import { JsonRpcErrorCodes, ProtocolError } from '../../common/state/sessionProtocol.js';
import { buildChatUri, buildDefaultChatUri, SessionStatus } from '../../common/state/sessionState.js';
import { AgentHostCheckoutOperationHandler } from '../../node/agentHostCheckoutOperationHandler.js';
import { AgentHostStateManager, creationTimeChatStorageResource } from '../../node/agentHostStateManager.js';
import { TestAgentHostGitService } from '../common/testAgentHostGitService.js';

suite('AgentHostCheckoutOperationHandler', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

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

	test('checks out the head branch of a pull request, fetched from the remote of its repository, but not a local branch of its name that tracks another, and remembers it for the draft', async () => {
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
		]);
		const gitService = new class extends TestAgentHostGitService {
			override async getFetchRemotes(): Promise<readonly IGitRemote[]> {
				return [{ name: 'upstream', url: 'https://github.com/other/vscode.git' }, { name: 'origin', url: 'git@github.com:microsoft/vscode.git' }];
			}

			override async fetch(_resource: URI, branch: IRemoteBranch): Promise<void> {
				gitCalls.push(`fetch:${branch.ref}`);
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
		const conflictError = await invokeFailing('mine/other', 'https://github.com/microsoft/vscode/pull/47');
		const noRemoteError = await invokeFailing('feature/fork', 'https://github.com/someone/else/pull/44');
		await invoke('main');

		assert.deepStrictEqual({
			gitCalls,
			message: created.message,
			dirtyErrors,
			conflictError,
			noRemoteError,
			draftCheckouts,
		}, {
			gitCalls: [
				'fetch:refs/remotes/origin/feature/pr',
				'createBranch:feature/pr:refs/remotes/origin/feature/pr:true:undefined',
				'checkout:feature/pr',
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
				'checkout:main',
			],
			message: { markdown: 'Checked out branch `feature/pr`.' },
			dirtyErrors: [JsonRpcErrorCodes.InvalidParams, JsonRpcErrorCodes.InvalidParams],
			conflictError: { code: JsonRpcErrorCodes.InvalidParams, message: 'The local branch \'mine/other\' does not track the branch of pull request #47.', data: { reason: 'branchConflict' } },
			noRemoteError: { code: JsonRpcErrorCodes.InvalidParams, message: 'Pull request #44 belongs to someone/else, but the repository has no remote for it.', data: undefined },
			draftCheckouts: [
				{ pullRequestUrl: 'https://github.com/microsoft/vscode/pull/42', branchName: 'feature/pr' },
				{ pullRequestUrl: 'https://github.com/microsoft/vscode/pull/43', branchName: 'mine/existing' },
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
