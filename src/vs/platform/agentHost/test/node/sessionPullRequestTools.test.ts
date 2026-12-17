/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { SessionServerToolName } from '../../common/serverToolNames.js';
import { ActionType } from '../../common/state/sessionActions.js';
import { buildDefaultChatUri, ChatInputAnswerState, ChatInputAnswerValueKind, ChatInputQuestionKind, ChatInputResponseKind, SessionStatus } from '../../common/state/sessionState.js';
import { AgentHostStateManager } from '../../node/agentHostStateManager.js';
import { AgentServerToolHost } from '../../node/shared/agentServerToolHost.js';
import { getServerToolDisplay } from '../../node/shared/serverToolGroups.js';
import { createPullRequestCheckoutToolGroup } from '../../node/shared/sessionPullRequestTools.js';
import type { IPullRequestClone, IPullRequestInPlaceCheckout } from '../../node/shared/worktreeIsolation.js';
import { chatTurnComplete, chatTurnStarted } from '../common/chatActionBuilders.js';

suite('Pull request checkout tool', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const toolName = SessionServerToolName.CheckoutPullRequestSession;
	const pullRequestUrl = 'https://github.com/microsoft/vscode/pull/123';
	const first = URI.file('/work/vscode');
	const second = URI.file('/work/vscode-2');

	interface IHarnessOptions {
		/** The clones found, in order. */
		readonly clones?: readonly URI[];
		/** The clone one of the chat's own folders is in. */
		readonly chatClone?: URI;
		/** The clones that can check the pull request out in place. */
		readonly inPlace?: readonly URI[];
		/** Whether other chats or sessions work in the clones; `share` in the harness changes it. */
		readonly shared?: boolean;
		readonly canAskUser?: boolean;
		readonly canChangeWorkspace?: boolean;
		/** Whether the chat can move to a new worktree of the chosen clone. */
		readonly worktreeAllowed?: boolean;
		readonly trusted?: boolean;
		/** What scheduling the move does: schedule it, or find the chat already there. */
		readonly move?: 'scheduled' | 'unchanged';
		readonly linkFails?: boolean;
		/** The turn ends while the tool looks for clones. */
		readonly endTurnWhileSearching?: boolean;
		/** The answers to the questions, in order: an option, or `skip` or `end turn` for the question. */
		readonly answers?: readonly string[];
	}

	function createHarness({ clones = [first, second], chatClone, inPlace = [second], shared = false, canAskUser = true, canChangeWorkspace = true, worktreeAllowed = true, trusted = true, move = 'scheduled', linkFails = false, endTurnWhileSearching = false, answers = [] }: IHarnessOptions = {}) {
		const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const session = 'copilotcli:/session';
		const chat = buildDefaultChatUri(session);
		stateManager.createSession({
			resource: session, provider: 'copilotcli', title: 'Review', status: SessionStatus.Idle,
			createdAt: new Date(0).toISOString(), modifiedAt: new Date(0).toISOString(), defaultChat: chat,
		});
		stateManager.dispatchServerAction(chat, chatTurnStarted('turn-1', 'Help me review the pull request'));
		const calls: string[] = [];
		const questions: { readonly title: string | undefined; readonly options: readonly string[] }[] = [];
		const checkOutsInPlace: (() => Promise<IPullRequestInPlaceCheckout>)[] = [];
		const pendingAnswers = [...answers];
		disposables.add(stateManager.onDidEmitEnvelope(({ channel, action }) => {
			if (action.type !== ActionType.ChatInputRequested) {
				return;
			}
			const question = action.request.questions![0];
			questions.push({ title: question.title, options: question.kind === ChatInputQuestionKind.SingleSelect ? question.options.map(option => option.label) : [] });
			const value = pendingAnswers.shift();
			queueMicrotask(() => stateManager.dispatchServerAction(channel, value === 'end turn'
				? chatTurnComplete('turn-1', 0)
				: value === 'skip' || value === undefined
					? { type: ActionType.ChatInputCompleted, requestId: action.request.id, response: ChatInputResponseKind.Cancel }
					: { type: ActionType.ChatInputCompleted, requestId: action.request.id, response: ChatInputResponseKind.Accept, answers: { [question.id]: { state: ChatInputAnswerState.Submitted, value: { kind: ChatInputAnswerValueKind.Selected, value } } } }));
		}));
		const toClone = (repositoryRoot: URI): IPullRequestClone => ({ repositoryRoot, remote: { name: 'origin', url: 'https://github.com/microsoft/vscode.git' } });
		const group = createPullRequestCheckoutToolGroup({
			supportsWorkspaceChange: () => true,
			canAskUser: () => canAskUser,
			assertCanChangeWorkspace: (_chat, _turnId, folder) => {
				if (!canChangeWorkspace) {
					throw new Error('A workspace conversion is already pending for this session.');
				}
				if (folder && !worktreeAllowed) {
					throw new Error(`This chat's workspace cannot be changed to a new worktree of ${folder.fsPath}.`);
				}
			},
			resolvePullRequest: async (_chat, url) => {
				calls.push(`resolve ${url}`);
				return { url, webHost: 'github.com', owner: 'microsoft', repo: 'vscode', number: 123, headRef: 'feature', baseRef: 'main' };
			},
			findClones: async () => {
				if (endTurnWhileSearching) {
					stateManager.dispatchServerAction(chat, chatTurnComplete('turn-1', 0));
				}
				return { clones: clones.map(toClone), chatClone: chatClone && toClone(chatClone) };
			},
			isCheckoutShared: async () => shared,
			canCheckOutInPlace: async (_chat, _turnId, candidate) => {
				calls.push(`trust ${candidate.repositoryRoot.fsPath}`);
				if (!trusted) {
					throw new Error(`Workspace trust was not granted for '${candidate.repositoryRoot.fsPath}'`);
				}
				calls.push(`inspect ${candidate.repositoryRoot.fsPath}`);
				return inPlace.some(root => root.path === candidate.repositoryRoot.path);
			},
			checkOutPullRequestInPlace: async candidate => {
				calls.push(`check out in ${candidate.repositoryRoot.fsPath}`);
				return { branchName: 'pr-123', baseBranch: 'refs/remotes/origin/main', restore: async () => { } };
			},
			requestWorkspaceUpdate: (_chat, turnId, folder, isolation, url, checkOutInPlace) => {
				calls.push(`move to ${isolation ? 'a worktree of ' : ''}${folder.fsPath} for ${url} after ${turnId}${checkOutInPlace ? ', checking it out there first' : ''}`);
				if (checkOutInPlace) {
					checkOutsInPlace.push(checkOutInPlace);
				}
				return move === 'scheduled';
			},
			linkPullRequest: async (_chat, url, baseBranch) => {
				calls.push(`link ${url} against ${baseBranch}`);
				if (linkFails) {
					throw new Error('The session is gone.');
				}
			},
		});
		const run = async (args: unknown = { pullRequest: pullRequestUrl }) => {
			try {
				return await group.execute(stateManager, { sessionUri: session, chatUri: chat, turnId: 'turn-1' }, toolName, args);
			} catch (error) {
				return `Error: ${error instanceof Error ? error.message : String(error)}`;
			}
		};
		const display = (result: string) => getServerToolDisplay(toolName, { pullRequest: pullRequestUrl }, { success: true, text: result })?.pastTenseMessage;
		const share = () => { shared = true; };
		return { calls, questions, checkOutsInPlace, run, display, share };
	}

	test('is deferred, confirmed and offered only where the chat can change its workspace', () => {
		const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const session = 'copilotcli:/session';
		stateManager.createSession({
			resource: session, provider: 'copilotcli', title: 'Review', status: SessionStatus.Idle,
			createdAt: new Date(0).toISOString(), modifiedAt: new Date(0).toISOString(), defaultChat: buildDefaultChatUri(session),
		});
		let supported = true;
		const unused = () => { throw new Error('unused'); };
		const host = new AgentServerToolHost(stateManager, [createPullRequestCheckoutToolGroup({
			supportsWorkspaceChange: () => supported,
			canAskUser: () => true,
			assertCanChangeWorkspace: unused,
			resolvePullRequest: unused,
			findClones: unused,
			isCheckoutShared: unused,
			canCheckOutInPlace: unused,
			checkOutPullRequestInPlace: unused,
			requestWorkspaceUpdate: unused,
			linkPullRequest: unused,
		})]);
		const offered = host.getDefinitionsForSession(session).map(({ name, deferLoading }) => ({ name, deferLoading }));
		const confirms = host.requiresConfirmation(buildDefaultChatUri(session), toolName);
		supported = false;
		assert.deepStrictEqual({
			offered,
			unsupported: host.getDefinitionsForSession(session),
			confirms,
		}, {
			offered: [{ name: toolName, deferLoading: true }],
			unsupported: [],
			confirms: true,
		});
	});

	test('tells the agent when no local clone of the repository is found, changing nothing', async () => {
		const { run, calls, questions, display } = createHarness({ clones: [] });
		const result = await run();
		assert.deepStrictEqual({ calls, questions, display: display(result) }, {
			calls: [`resolve ${pullRequestUrl}`],
			questions: [],
			display: 'Repository not found locally',
		});
		assert.match(result, /No local clone of microsoft\/vscode was found.*Tell the user that the repository could not be found locally/);
	});

	test('moves the chat to a new worktree of the only clone without asking when it cannot be checked out in place', async () => {
		const { run, calls, questions, display } = createHarness({ clones: [first], inPlace: [] });
		const result = await run({ pullRequest: 'microsoft/vscode#123' });
		assert.deepStrictEqual({ calls, questions, display: display(result) }, {
			calls: [`resolve ${pullRequestUrl}`, `trust ${first.fsPath}`, `inspect ${first.fsPath}`, `move to a worktree of ${first.fsPath} for ${pullRequestUrl} after turn-1`],
			questions: [],
			display: 'Requested checking out pull request microsoft/vscode#123',
		});
		assert.match(result, /new worktree of .* is scheduled\. End this turn now/);
	});

	test('asks which clone to use, inspects the trusted clone, and checks it out in place once the chat moves', async () => {
		const { run, calls, questions, checkOutsInPlace, display } = createHarness({ answers: ['1', 'inPlace'] });
		const result = await run({ pullRequest: `${pullRequestUrl}/files` });
		const scheduled = [...calls];
		await checkOutsInPlace[0]();
		assert.deepStrictEqual({ scheduled, checkedOut: calls.slice(scheduled.length), questions, display: display(result) }, {
			scheduled: [`resolve ${pullRequestUrl}`, `trust ${second.fsPath}`, `inspect ${second.fsPath}`, `move to ${second.fsPath} for ${pullRequestUrl} after turn-1, checking it out there first`],
			checkedOut: [`check out in ${second.fsPath}`],
			questions: [
				{ title: 'Choose a Local Clone', options: ['vscode', 'vscode-2'] },
				{ title: 'Check Out Pull Request microsoft/vscode#123', options: ['New Worktree', 'Check Out in vscode-2'] },
			],
			display: 'Requested checking out pull request microsoft/vscode#123',
		});
		assert.match(result, /on the new branch 'pr-123', and moving this chat there, is scheduled\. End this turn now/);
	});

	test('uses the clone the chat works in without asking which clone, though others match too', async () => {
		const notInPlace = createHarness({ chatClone: first });
		await notInPlace.run();
		const inPlaceCapable = createHarness({ chatClone: second, answers: ['worktree'] });
		await inPlaceCapable.run();
		assert.deepStrictEqual({
			notInPlace: { calls: notInPlace.calls, questions: notInPlace.questions },
			inPlaceCapable: { calls: inPlaceCapable.calls, questions: inPlaceCapable.questions.map(question => question.title) },
		}, {
			notInPlace: { calls: [`resolve ${pullRequestUrl}`, `trust ${first.fsPath}`, `inspect ${first.fsPath}`, `move to a worktree of ${first.fsPath} for ${pullRequestUrl} after turn-1`], questions: [] },
			// Only how to check the pull request out is asked
			inPlaceCapable: { calls: [`resolve ${pullRequestUrl}`, `trust ${second.fsPath}`, `inspect ${second.fsPath}`, `move to a worktree of ${second.fsPath} for ${pullRequestUrl} after turn-1`], questions: ['Check Out Pull Request microsoft/vscode#123'] },
		});
	});

	test('checks out at once and links the pull request when the chat already uses the clone, also when linking fails', async () => {
		const linked = createHarness({ clones: [first], inPlace: [first], move: 'unchanged', answers: ['inPlace'] });
		const linkedResult = await linked.run();
		const unlinked = createHarness({ clones: [first], inPlace: [first], move: 'unchanged', linkFails: true, answers: ['inPlace'] });
		const unlinkedResult = await unlinked.run();
		const expectedCalls = [`resolve ${pullRequestUrl}`, `trust ${first.fsPath}`, `inspect ${first.fsPath}`, `move to ${first.fsPath} for ${pullRequestUrl} after turn-1, checking it out there first`, `check out in ${first.fsPath}`, `link ${pullRequestUrl} against refs/remotes/origin/main`];
		assert.deepStrictEqual({ linked: linked.calls, unlinked: unlinked.calls, linkedDisplay: linked.display(linkedResult) }, {
			linked: expectedCalls,
			unlinked: expectedCalls,
			linkedDisplay: 'Checked out pull request microsoft/vscode#123',
		});
		assert.match(linkedResult, /this chat's folder, on the new branch 'pr-123'\. Continue the user's task here\.$/);
		assert.match(unlinkedResult, /on the new branch 'pr-123'\. Continue the user's task here\. Linking the pull request to this chat failed: The session is gone\.$/);
	});

	test('does not check out in a clone others work in, neither offering it nor once the chat moves', async () => {
		const sharedClone = createHarness({ clones: [first], inPlace: [first], shared: true });
		await sharedClone.run();
		const sharedLater = createHarness({ answers: ['1', 'inPlace'] });
		await sharedLater.run();
		sharedLater.share();
		const checkOutError = await sharedLater.checkOutsInPlace[0]().then(() => undefined, (error: Error) => error.message);
		assert.deepStrictEqual({ sharedClone: { calls: sharedClone.calls, questions: sharedClone.questions }, sharedLater: { calls: sharedLater.calls, checkOutError } }, {
			// Not even trust is asked, as it is only needed to inspect the clone for checking out in place
			sharedClone: { calls: [`resolve ${pullRequestUrl}`, `move to a worktree of ${first.fsPath} for ${pullRequestUrl} after turn-1`], questions: [] },
			sharedLater: {
				calls: [`resolve ${pullRequestUrl}`, `trust ${second.fsPath}`, `inspect ${second.fsPath}`, `move to ${second.fsPath} for ${pullRequestUrl} after turn-1, checking it out there first`],
				checkOutError: `Pull request microsoft/vscode#123 was not checked out in ${second.fsPath}, because another chat or session now works there. Check it out again to use a new worktree.`,
			},
		});
	});

	test('refuses before asking about or reading a clone when the chat cannot change its workspace, cannot move to a worktree of the clone, or the clone is not trusted', async () => {
		const results: Record<string, unknown> = {};
		for (const [name, options] of Object.entries({
			unchangeable: { canChangeWorkspace: false },
			noWorktree: { chatClone: second, worktreeAllowed: false },
			untrusted: { chatClone: second, trusted: false },
		} satisfies Record<string, IHarnessOptions>)) {
			const harness = createHarness(options);
			results[name] = { result: await harness.run(), calls: harness.calls, questions: harness.questions.length };
		}
		assert.deepStrictEqual(results, {
			unchangeable: { result: 'Error: A workspace conversion is already pending for this session.', calls: [], questions: 0 },
			noWorktree: { result: `Error: This chat's workspace cannot be changed to a new worktree of ${second.fsPath}.`, calls: [`resolve ${pullRequestUrl}`], questions: 0 },
			untrusted: { result: `Error: Workspace trust was not granted for '${second.fsPath}'`, calls: [`resolve ${pullRequestUrl}`, `trust ${second.fsPath}`], questions: 0 },
		});
	});

	test('changes nothing when the user skips a question, and asks nothing when the user cannot be asked', async () => {
		const skipped = createHarness({ answers: ['skip'] });
		const skippedResult = await skipped.run();
		const inPlaceWithoutAsking = createHarness({ clones: [first], inPlace: [first], canAskUser: false });
		await inPlaceWithoutAsking.run();
		const severalWithoutAsking = createHarness({ canAskUser: false });
		const severalResult = await severalWithoutAsking.run();
		assert.deepStrictEqual({
			skipped: skipped.calls,
			skippedDisplay: skipped.display(skippedResult),
			inPlaceWithoutAsking: { calls: inPlaceWithoutAsking.calls, questions: inPlaceWithoutAsking.questions },
			severalWithoutAsking: { calls: severalWithoutAsking.calls, questions: severalWithoutAsking.questions },
		}, {
			skipped: [`resolve ${pullRequestUrl}`],
			skippedDisplay: 'Pull request not checked out',
			inPlaceWithoutAsking: { calls: [`resolve ${pullRequestUrl}`, `move to a worktree of ${first.fsPath} for ${pullRequestUrl} after turn-1`], questions: [] },
			severalWithoutAsking: { calls: [`resolve ${pullRequestUrl}`], questions: [] },
		});
		assert.match(skippedResult, /^Nothing changed: the user did not choose a local clone/);
		assert.match(severalResult, /^Error: Several local clones of microsoft\/vscode were found.*cannot be asked/);
	});

	test('is cancelled, changing nothing, when the turn ends before or while a question is asked', async () => {
		const endedWhileSearching = createHarness({ endTurnWhileSearching: true });
		const endedWhileSearchingResult = await endedWhileSearching.run();
		const endedWhileAsking = createHarness({ chatClone: second, answers: ['end turn'] });
		const endedWhileAskingResult = await endedWhileAsking.run();
		assert.deepStrictEqual({
			endedWhileSearching: { calls: endedWhileSearching.calls, questions: endedWhileSearching.questions.length, result: endedWhileSearchingResult },
			endedWhileAsking: { calls: endedWhileAsking.calls, questions: endedWhileAsking.questions.length, result: endedWhileAskingResult },
		}, {
			endedWhileSearching: { calls: [`resolve ${pullRequestUrl}`], questions: 0, result: 'Error: Canceled' },
			endedWhileAsking: { calls: [`resolve ${pullRequestUrl}`, `trust ${second.fsPath}`, `inspect ${second.fsPath}`], questions: 1, result: 'Error: Canceled' },
		});
	});

	test('rejects input that names no pull request', async () => {
		const { run, calls } = createHarness();
		const results = [
			await run({ pullRequest: 'https://github.com/microsoft/vscode/issues/123' }),
			await run({ pullRequest: 'https://github.com/microsoft/vscode/pull/0' }),
			await run({ pullRequest: 'http://github.com/microsoft/vscode/pull/123' }),
			await run({ pullRequest: 'microsoft/vscode' }),
			await run({ pullRequest: pullRequestUrl, folder: '/work/vscode' }),
			await run({}),
		];
		assert.deepStrictEqual({ calls, rejected: results.every(result => result.startsWith(`Error: ${toolName} takes 'pullRequest'`)) }, { calls: [], rejected: true });
	});
});
