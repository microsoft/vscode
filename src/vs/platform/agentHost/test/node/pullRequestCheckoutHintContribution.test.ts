/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { InstantiationService } from '../../../instantiation/common/instantiationService.js';
import { ServiceCollection } from '../../../instantiation/common/serviceCollection.js';
import { ILogService, NullLogService } from '../../../log/common/log.js';
import { IAgentHostChatContributions } from '../../common/agentHostChatContributionsService.js';
import { SessionServerToolName } from '../../common/serverToolNames.js';
import { SessionArtifactType, withSessionArtifacts } from '../../common/sessionArtifacts.js';
import { ActionType } from '../../common/state/sessionActions.js';
import { buildChatUri, buildDefaultChatUri, MessageKind, SessionStatus, withSessionGitHubState } from '../../common/state/sessionState.js';
import { AgentHostChatContributions } from '../../node/agentHostChatContributionsService.js';
import { AgentHostStateManager, creationTimeChatStorageResource, IAgentHostStateManager } from '../../node/agentHostStateManager.js';
import { PullRequestCheckoutHintContribution } from '../../node/chatContributions/pullRequestCheckoutHint/pullRequestCheckoutHintContribution.js';
import { createPullRequestCheckoutInstruction } from '../../node/shared/sessionPullRequestTools.js';

suite('PullRequestCheckoutHintContribution', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const session = 'copilot:/pull-request-checkout-hint';
	const defaultChat = buildDefaultChatUri(session);
	const peerChat = buildChatUri(session, 'peer');

	function setup(offerTool = true) {
		const log = new NullLogService();
		const state = store.add(new AgentHostStateManager(log));
		state.createSession({
			resource: session, provider: 'test', title: 'Test', status: SessionStatus.IsRead,
			createdAt: '2026-12-03T00:00:00.000Z', modifiedAt: '2026-12-03T00:00:00.000Z',
			workingDirectories: ['file:///repo'], defaultChat,
		});
		state.addChat(session, peerChat, creationTimeChatStorageResource(session, peerChat, defaultChat), {});
		state.dispatchServerAction(session, {
			type: ActionType.SessionServerToolsChanged,
			tools: offerTool ? [{ name: SessionServerToolName.CheckoutPullRequestSession, description: 'Check out', inputSchema: { type: 'object' } }] : [],
		});
		const instantiation = store.add(new InstantiationService(new ServiceCollection([ILogService, log], [IAgentHostStateManager, state]), true));
		const contributions: IAgentHostChatContributions = store.add(new AgentHostChatContributions(log, instantiation));
		store.add(contributions.registerContribution(PullRequestCheckoutHintContribution));
		let turnId = 0;
		const send = async (text: string, chat = defaultChat, kind = MessageKind.User) => (await contributions.outgoingTurn({
			session, chat, turnId: `${turnId++}`, message: { text, origin: { kind } },
		})).instructions;
		return { state, send };
	}

	test('points at checkout_pr_session once per pull request and chat', async () => {
		const { send } = setup();
		const results = [
			await send('Review [owner/repo#1](https://github.com/owner/repo/pull/1), other/repo#5, [owner/repo#6](https://ghe.example.com/owner/repo/pull/6) and https://www.github.com/Owner/Repo/pull/2/files, not [owner/repo#3](https://github.com/owner/repo/issues/3) or src/file.ts#L10.'),
			await send('Again https://github.com/OWNER/repo/pull/1 and https://github.com/other/repo/pull/5, and also owner/repo#4.'),
			await send('Again https://github.com/owner/repo/pull/4'),
			await send('In the peer chat owner/repo#1', peerChat),
		];
		assert.deepStrictEqual(results, [
			[createPullRequestCheckoutInstruction(['https://github.com/owner/repo/pull/1', 'other/repo#5', 'https://ghe.example.com/owner/repo/pull/6', 'https://github.com/Owner/Repo/pull/2'])],
			[createPullRequestCheckoutInstruction(['owner/repo#4'])],
			undefined,
			[createPullRequestCheckoutInstruction(['owner/repo#1'])],
		]);
	});

	test('skips messages not from the user, sessions without the tool, and pull requests the chat already works on', async () => {
		const url = 'https://github.com/owner/repo/pull/1';
		const linked = setup();
		linked.state.setSessionMeta(session, withSessionGitHubState(withSessionArtifacts(undefined, [
			{ id: 'linked', chat: peerChat, type: SessionArtifactType.PullRequest, label: url, isArtifact: true, link: url },
		]), 'file:///repo', { pullRequestUrls: ['https://github.com/owner/repo/pull/7'] }));
		assert.deepStrictEqual({
			notFromUser: await setup().send(url, defaultChat, MessageKind.SystemNotification),
			noTool: await setup(false).send(url),
			linkedToChat: await linked.send('owner/repo#1', peerChat),
			linkedToOtherChat: await linked.send('owner/repo#1'),
			checkedOutInFolder: await linked.send('owner/repo#7'),
		}, {
			notFromUser: undefined,
			noTool: undefined,
			linkedToChat: undefined,
			linkedToOtherChat: [createPullRequestCheckoutInstruction(['owner/repo#1'])],
			checkedOutInFolder: undefined,
		});
	});
});
