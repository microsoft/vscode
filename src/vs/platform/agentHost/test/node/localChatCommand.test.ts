/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../base/common/async.js';
import { mock, upcastPartial } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { TestInstantiationService } from '../../../instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../log/common/log.js';
import { IAgentHostChatContributions, type ITurnEnd } from '../../common/agentHostChatContributionsService.js';
import { chatTurnStarted } from '../common/chatActionBuilders.js';
import { buildChatUri, buildDefaultChatUri, MessageKind, ResponsePartKind, SessionStatus } from '../../common/state/sessionState.js';
import { IAgentHostLocalTurns } from '../../node/agentHostLocalTurns.js';
import { IAgentHostPeerChatPersistenceService } from '../../node/agentHostPeerChatStore.js';
import { IAgentHostSessionTitleController } from '../../node/agentHostSessionTitleController.js';
import { AgentHostStateManager, IAgentHostStateManager, creationTimeChatStorageResource } from '../../node/agentHostStateManager.js';
import { IAgentHostTerminalManager } from '../../node/agentHostTerminalManager.js';
import { AgentHostLocalCommands, LocalChatCommandRegistry, type ILocalChatCommand, type ILocalChatCommandHandling, type ILocalChatCommandRequest } from '../../node/localCommands/localChatCommand.js';
import { createTestChatOwnershipService } from './chatOwnershipTestUtils.js';
import { IAgentHostChatOwnershipService } from '../../node/agentHostChatOwnershipService.js';
import { SandboxGrantsLocalCommand } from '../../node/localCommands/sandboxGrantsLocalCommand.js';
import { ISessionSandboxPathService } from '../../node/sessionSandboxPathService.js';

suite('AgentHostLocalCommands', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function createCommands(stateManager: AgentHostStateManager, turnEnd: (turn: ITurnEnd) => void): AgentHostLocalCommands {
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IAgentHostStateManager, stateManager);
		instantiationService.stub(IAgentHostChatOwnershipService, createTestChatOwnershipService(stateManager));
		instantiationService.stub(ILogService, new NullLogService());
		instantiationService.stub(IAgentHostChatContributions, upcastPartial<IAgentHostChatContributions>({ turnEnd }));
		instantiationService.stub(IAgentHostLocalTurns, upcastPartial<IAgentHostLocalTurns>({ findAnchorTurnId: () => undefined, record: () => { } }));
		instantiationService.stub(IAgentHostSessionTitleController, new class extends mock<IAgentHostSessionTitleController>() { }());
		instantiationService.stub(IAgentHostTerminalManager, new class extends mock<IAgentHostTerminalManager>() { }());
		instantiationService.stub(IAgentHostPeerChatPersistenceService, new class extends mock<IAgentHostPeerChatPersistenceService>() { }());
		return disposables.add(instantiationService.createInstance(AgentHostLocalCommands));
	}

	test('sandbox grants run locally for a user in a Copilot peer, using its recorded owner rather than its URI', async () => {
		const manager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const session = 'claude:/owning-session';
		const defaultChat = buildDefaultChatUri(session);
		const peer = buildChatUri('copilotcli:/old-owner', 'moved');
		const time = new Date(0).toISOString();
		manager.createSession({ resource: session, provider: 'claude', title: '', status: SessionStatus.Idle, createdAt: time, modifiedAt: time, defaultChat });
		manager.addChat(session, peer, creationTimeChatStorageResource(session, peer, defaultChat), { provider: 'copilotcli' });
		let ended = new DeferredPromise<void>();
		const commands = createCommands(manager, () => ended.complete());
		const path = 'C:\\private folder\\a`b';
		const calls: { owner: string; selection: { path: string } | 'all' }[] = [];
		disposables.add(commands.registerCommand(context => new SandboxGrantsLocalCommand(context, upcastPartial<ISessionSandboxPathService>({
			getSavedGrants: async () => ({ readonlyPaths: [path], readwritePaths: [], removedReadonlyPaths: [] }),
			forgetGrants: async (owner, selection) => { calls.push({ owner: owner.toString(), selection }); },
		}))));
		const request = { turnChannel: peer, turnId: 'list', origin: { kind: MessageKind.User }, text: '/sandbox grants' };
		assert.strictEqual(commands.tryHandle({ ...request, origin: { kind: MessageKind.Tool } }), undefined);
		assert.strictEqual(commands.tryHandle({ ...request, turnChannel: defaultChat }), undefined);
		manager.dispatchServerAction(peer, chatTurnStarted(request.turnId, request.text));
		assert.ok(commands.tryHandle(request));
		await ended.p;
		const part = manager.getSessionState(peer)?.turns.at(-1)?.responseParts[0];
		assert.ok(part?.kind === ResponsePartKind.Markdown && part.content.includes(JSON.stringify(path)));
		ended = new DeferredPromise<void>();
		const remove = { ...request, turnId: 'remove', text: `/sandbox grants remove ${JSON.stringify(path)}` };
		manager.dispatchServerAction(peer, chatTurnStarted(remove.turnId, remove.text));
		assert.ok(commands.tryHandle(remove));
		await ended.p;
		assert.deepStrictEqual(calls, [{ owner: session, selection: { path } }]);
	});

	test('a command whose chat is removed while it runs still ends its turn for the owner captured when it started', async () => {
		const release = new DeferredPromise<void>();
		class HoldingCommand implements ILocalChatCommand {
			readonly name = 'hold';
			readonly recordsLocalTurn = true;
			tryHandle(request: ILocalChatCommandRequest): ILocalChatCommandHandling | undefined {
				return request.text === '/hold' ? { run: () => release.p } : undefined;
			}
			dispose(): void { }
		}
		disposables.add(LocalChatCommandRegistry.register(HoldingCommand));
		const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const session = 'copilot:/local-command-owner';
		const chat = buildChatUri('copilot:/encoded', 'peer');
		stateManager.createSession({ resource: session, provider: 'copilot', title: 'Session', status: SessionStatus.Idle, createdAt: new Date(0).toISOString(), modifiedAt: new Date(0).toISOString(), defaultChat: buildDefaultChatUri(session) });
		stateManager.addChat(session, chat, creationTimeChatStorageResource(session, chat, buildDefaultChatUri(session)));
		stateManager.dispatchServerAction(chat, chatTurnStarted('turn-1', '/hold', new Date(0).toISOString()));
		const turnEnds: ITurnEnd[] = [];
		const commands = createCommands(stateManager, turn => turnEnds.push(turn));

		const handled = commands.tryHandle({ turnChannel: chat, turnId: 'turn-1', origin: { kind: MessageKind.User }, text: '/hold' });
		stateManager.removeChat(session, chat);
		await release.complete();
		await timeout(0);

		assert.deepStrictEqual({
			handled: !!handled,
			owner: stateManager.getChatOwner(chat),
			turnEnds: turnEnds.map(turn => ({ session: turn.session, channel: turn.channel, turnId: turn.turnId })),
		}, {
			handled: true,
			owner: undefined,
			turnEnds: [{ session, channel: chat, turnId: 'turn-1' }],
		});
	});
});
