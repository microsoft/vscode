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
import { buildChatUri, buildDefaultChatUri, CustomizationType, MessageKind, ResponsePartKind, SessionStatus, type Message, getTurnResponseParts } from '../../common/state/sessionState.js';
import { ActionType } from '../../common/state/sessionActions.js';
import { IAgentHostSessionStateStore } from '../../common/agentHostSessionStateStore.js';
import { AgentCommandCompletionProvider } from '../../node/localCommands/agentLocalCommand.js';
import { CompletionItemKind, type CreateTerminalParams } from '../../common/state/protocol/commands.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { URI } from '../../../../base/common/uri.js';
import { IAgentHostLocalTurns } from '../../node/agentHostLocalTurns.js';
import { IAgentHostPeerChatPersistenceService } from '../../node/agentHostPeerChatStore.js';
import { IAgentHostSessionTitleController } from '../../node/agentHostSessionTitleController.js';
import { AgentHostStateManager, IAgentHostStateManager, creationTimeChatStorageResource } from '../../node/agentHostStateManager.js';
import { IAgentHostTerminalManager } from '../../node/agentHostTerminalManager.js';
import { BangLocalCommand } from '../../node/localCommands/bangLocalCommand.js';
import { AgentHostLocalCommands, LocalChatCommandRegistry, type ILocalChatCommand, type ILocalChatCommandContext, type ILocalChatCommandHandling, type ILocalChatCommandRequest } from '../../node/localCommands/localChatCommand.js';
import { createTestChatOwnershipService } from './chatOwnershipTestUtils.js';
import { IAgentHostChatOwnershipService } from '../../node/agentHostChatOwnershipService.js';

suite('AgentHostLocalCommands', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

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
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IAgentHostStateManager, stateManager);
		instantiationService.stub(IAgentHostChatOwnershipService, createTestChatOwnershipService(stateManager));
		instantiationService.stub(ILogService, new NullLogService());
		instantiationService.stub(IAgentHostChatContributions, upcastPartial<IAgentHostChatContributions>({ turnEnd: turn => turnEnds.push(turn) }));
		instantiationService.stub(IAgentHostLocalTurns, upcastPartial<IAgentHostLocalTurns>({ findAnchorTurnId: () => undefined, record: () => { } }));
		instantiationService.stub(IAgentHostSessionTitleController, new class extends mock<IAgentHostSessionTitleController>() { }());
		instantiationService.stub(IAgentHostTerminalManager, new class extends mock<IAgentHostTerminalManager>() { }());
		instantiationService.stub(IAgentHostPeerChatPersistenceService, new class extends mock<IAgentHostPeerChatPersistenceService>() { }());
		instantiationService.stub(IAgentHostSessionStateStore, new class extends mock<IAgentHostSessionStateStore>() { }());
		const commands = disposables.add(instantiationService.createInstance(AgentHostLocalCommands));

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

	suite('/agent', () => {
		const reviewer = { uri: 'file:///plugin/reviewer.agent.md', name: 'Code Reviewer' };

		function setup(provider: string) {
			const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
			const session = `${provider}:/agent-command`;
			const chat = buildChatUri(`${provider}:/encoded`, 'peer');
			stateManager.createSession({ resource: session, provider, title: 'Session', status: SessionStatus.Idle, createdAt: new Date(0).toISOString(), modifiedAt: new Date(0).toISOString(), defaultChat: buildDefaultChatUri(session) });
			stateManager.addChat(session, chat, creationTimeChatStorageResource(session, chat, buildDefaultChatUri(session)));
			stateManager.dispatchServerAction(session, { type: ActionType.SessionReady });
			const agent = (name: string, uri: string, userInvocable?: boolean) => ({ type: CustomizationType.Agent, id: uri, uri, name, ...(userInvocable === false ? { _meta: { userInvocable } } : {}) } as const);
			stateManager.dispatchServerAction(session, {
				type: ActionType.SessionCustomizationsChanged, customizations: [{
					type: CustomizationType.Plugin, id: 'file:///plugin', uri: 'file:///plugin', name: 'Plugin',
					children: [agent(reviewer.name, reviewer.uri), agent('Hidden', 'file:///plugin/hidden.agent.md', false), agent('Twin', 'file:///plugin/a.agent.md'), agent('twin', 'file:///plugin/b.agent.md')],
				}],
			});
			const persisted: (Message | undefined)[] = [];
			const instantiationService = disposables.add(new TestInstantiationService());
			instantiationService.stub(IAgentHostStateManager, stateManager);
			instantiationService.stub(IAgentHostChatOwnershipService, createTestChatOwnershipService(stateManager));
			instantiationService.stub(ILogService, new NullLogService());
			instantiationService.stub(IAgentHostChatContributions, upcastPartial<IAgentHostChatContributions>({ turnEnd: () => { } }));
			instantiationService.stub(IAgentHostLocalTurns, upcastPartial<IAgentHostLocalTurns>({ findAnchorTurnId: () => undefined, record: () => { } }));
			instantiationService.stub(IAgentHostSessionTitleController, new class extends mock<IAgentHostSessionTitleController>() { }());
			instantiationService.stub(IAgentHostTerminalManager, new class extends mock<IAgentHostTerminalManager>() { }());
			instantiationService.stub(IAgentHostPeerChatPersistenceService, new class extends mock<IAgentHostPeerChatPersistenceService>() { }());
			instantiationService.stub(IAgentHostSessionStateStore, upcastPartial<IAgentHostSessionStateStore>({
				chatRows: upcastPartial<IAgentHostSessionStateStore['chatRows']>({ setDraft: async (_session, _chat, draft) => { persisted.push(draft); } }),
			}));
			const commands = disposables.add(instantiationService.createInstance(AgentHostLocalCommands));
			let turns = 0;
			const send = async (text: string) => {
				const turnId = `turn-${++turns}`;
				stateManager.dispatchServerAction(chat, chatTurnStarted(turnId, text, new Date(0).toISOString()));
				const handled = !!commands.tryHandle({ turnChannel: chat, turnId, origin: { kind: MessageKind.User }, text });
				await timeout(0);
				const reply = getTurnResponseParts(stateManager.getChatState(chat)?.turns.find(turn => turn.id === turnId))?.map(part => part.kind === ResponsePartKind.Markdown ? part.content : '').join('');
				return { handled, reply, agent: stateManager.getChatState(chat)?.draft?.agent?.uri };
			};
			return { stateManager, session, chat, persisted, send };
		}

		test('selects a named agent in the addressed chat\'s draft, keeping the rest of it, and replies', async () => {
			const { stateManager, chat, persisted, send } = setup('copilotcli');
			const draft: Message = { text: 'keep this', origin: { kind: MessageKind.User }, model: { id: 'model' } };
			stateManager.dispatchServerAction(chat, { type: ActionType.ChatDraftChanged, draft });

			const results = [
				await send('/agent code reviewer'),
				await send('/agent unknown'),
				await send('/agent hidden'),
				await send('/agent twin'),
				await send('/agent'),
				await send('/agent Agent'),
			];

			assert.deepStrictEqual({ results, draft: stateManager.getChatState(chat)?.draft, persisted }, {
				results: [
					{ handled: true, reply: 'Selected agent: Code Reviewer', agent: reviewer.uri },
					{ handled: true, reply: 'No selectable agent is named \'unknown\'.', agent: reviewer.uri },
					{ handled: true, reply: 'No selectable agent is named \'hidden\'.', agent: reviewer.uri },
					{ handled: true, reply: 'More than one agent is named \'twin\'. Use the agent picker to choose one.', agent: reviewer.uri },
					{ handled: true, reply: 'Available agents: Code Reviewer, twin, Twin. Use `/agent <name>` to select one, or `/agent Agent` for the default agent.', agent: reviewer.uri },
					{ handled: true, reply: 'Selected the default agent.', agent: undefined },
				],
				draft,
				persisted: [{ ...draft, agent: { uri: reviewer.uri } }, draft],
			});
		});

		test('leaves /agent of another harness to its agent', async () => {
			const { send } = setup('claude');
			assert.deepStrictEqual(await send('/agent code reviewer'), { handled: false, reply: undefined, agent: undefined });
		});
		test('completes /agent, then the agent names, in Copilot chats only', async () => {
			const complete = async (provider: string, text: string) => {
				const { stateManager, session } = setup(provider);
				const items = await new AgentCommandCompletionProvider(channel => stateManager.getSessionState(channel)).provideCompletionItems(
					{ kind: CompletionItemKind.UserMessage, channel: session, text, offset: text.length }, { session, chat: undefined }, CancellationToken.None);
				return items.map(item => ({ insertText: item.insertText, range: [item.rangeStart, item.rangeEnd], meta: item.attachment._meta }));
			};

			assert.deepStrictEqual({
				command: await complete('copilotcli', '/ag'),
				names: (await complete('copilotcli', '/agent ')).map(item => item.insertText),
				filtered: await complete('copilotcli', '/agent tw'),
				otherCommand: await complete('copilotcli', '/ren'),
				otherHarness: await complete('claude', '/ag'),
			}, {
				command: [{ insertText: '/agent ', range: [0, 3], meta: { command: 'agent', description: 'Select the agent for the next request', retriggerSuggestions: true } }],
				// Hidden agents are not offered.
				names: ['Agent', 'Code Reviewer', 'twin', 'Twin'],
				filtered: [
					{ insertText: 'twin', range: [7, 9], meta: { command: 'agent', submitOnAccept: true } },
					{ insertText: 'Twin', range: [7, 9], meta: { command: 'agent', submitOnAccept: true } },
				],
				otherCommand: [],
				otherHarness: [],
			});
		});
	});

	test('BangLocalCommand mints ahp-terminal URIs', async () => {
		const createdChannels: string[] = [];
		const session = 'copilot:/bang-session';
		const chat = buildDefaultChatUri(session);
		const command = disposables.add(new BangLocalCommand(upcastPartial<ILocalChatCommandContext>({
			dispatch: () => { },
			getOwner: () => session,
			getState: () => undefined,
			logService: new NullLogService(),
			terminalManager: new class extends mock<IAgentHostTerminalManager>() {
				override async getDefaultShell(): Promise<string> { return '/bin/bash'; }
				override async createTerminal(params: CreateTerminalParams): Promise<void> {
					createdChannels.push(params.channel);
					throw new Error('stop before executing');
				}
			}(),
		})));

		const handling = command.tryHandle({ turnChannel: chat, turnId: 'turn-1', origin: { kind: MessageKind.User }, text: '!echo hi' });
		assert.ok(handling);
		await handling.run();

		assert.deepStrictEqual(createdChannels.map(channel => ({ scheme: URI.parse(channel).scheme, authority: URI.parse(channel).authority })), [
			{ scheme: 'ahp-terminal', authority: 'bang' },
		]);
	});
});
