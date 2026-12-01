/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../base/common/async.js';
import { toDisposable } from '../../../../base/common/lifecycle.js';
import { observableValue } from '../../../../base/common/observable.js';
import { upcastPartial } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import type { IAgent } from '../../common/agent.js';
import { AgentHostResumeSessionsAfterRestartConfigKey } from '../../common/agentHostSchema.js';
import { ActionType, type ChatAction } from '../../common/state/sessionActions.js';
import { buildChatUri, buildDefaultChatUri, buildSubagentChatUri, ChatOriginKind, createErrorResponsePart, SessionStatus, type ModelSelection } from '../../common/state/sessionState.js';
import { AgentConfigurationService } from '../../node/agentConfigurationService.js';
import type { IAgentHostProviderService } from '../../node/agentHostProviderService.js';
import { AgentHostStateManager, creationTimeChatStorageResource } from '../../node/agentHostStateManager.js';
import { AgentHostStorageService } from '../../node/agentHostStorageService.js';
import { AgentHostSystemWakeService } from '../../node/agentHostSystemWakeService.js';
import { AgentHostResumeAfterRestart, RESUME_AFTER_RESTART_CLIENT_ID, RESUME_AFTER_RESTART_STORAGE_KEY, type IStoredResumeAfterRestartChats } from '../../node/chatContributions/resumeAfterRestart/resumeAfterRestartService.js';
import { chatTurnComplete, chatTurnStarted } from '../common/chatActionBuilders.js';

suite('AgentHostResumeAfterRestart', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const logService = new NullLogService();

	function createHost(options: { readonly enabled: boolean; readonly ready?: boolean; readonly chatModel?: ModelSelection; readonly stored?: IStoredResumeAfterRestartChats; readonly acquireGate?: Promise<void> }) {
		const stateManager = disposables.add(new AgentHostStateManager(logService));
		const configurationService = disposables.add(new AgentConfigurationService(stateManager, logService));
		configurationService.updateRootConfig({ [AgentHostResumeSessionsAfterRestartConfigKey]: options.enabled });
		const storageService = disposables.add(new AgentHostStorageService(undefined, logService));
		if (options.stored) {
			storageService.set(RESUME_AFTER_RESTART_STORAGE_KEY, options.stored);
		}
		const ready = observableValue('ready', options.ready ?? false);
		const agents: IAgent[] = [
			upcastPartial<IAgent>({ id: 'copilotcli', chats: upcastPartial<IAgent['chats']>({ resumeTurn: async () => { } }), isReadyForAutomation: (_model, reader) => ready.read(reader) }),
			upcastPartial<IAgent>({ id: 'other', chats: upcastPartial<IAgent['chats']>({}) }),
		];
		const providerService = upcastPartial<IAgentHostProviderService>({
			agents: observableValue('agents', agents),
			getProvider: provider => agents.find(agent => agent.id === provider),
		});
		const acquired: string[] = [];
		const dispatched: { readonly chat: string; readonly action: ChatAction; readonly clientId: string }[] = [];
		const service = disposables.add(new AgentHostResumeAfterRestart({
			acquireChat: async (chat, clientId) => {
				acquired.push(`${clientId} ${chat.toString()}`);
				await options.acquireGate;
				return toDisposable(() => { });
			},
			dispatchAction: (chat, action, clientId, clientSeq) => {
				dispatched.push({ chat, action, clientId });
				stateManager.dispatchClientAction(chat, action, { clientId, clientSeq });
			},
			getChatModel: () => options.chatModel,
		}, stateManager, configurationService, providerService, disposables.add(new AgentHostSystemWakeService(logService)), storageService, logService));
		return { service, stateManager, storageService, ready, acquired, dispatched };
	}

	function addSession(stateManager: AgentHostStateManager, session: string, provider: string): string {
		const defaultChat = buildDefaultChatUri(session);
		stateManager.createSession({
			resource: session,
			provider,
			title: session,
			status: SessionStatus.IsRead,
			createdAt: '2025-01-01T00:00:00.000Z',
			modifiedAt: '2025-01-01T00:00:00.000Z',
			defaultChat,
		});
		return defaultChat;
	}

	test('records the chats working at shutdown with the model they run on, only while enabled', () => {
		const results = [false, true].map(enabled => {
			const { service, stateManager, storageService } = createHost({ enabled, ready: true, chatModel: { id: 'provider-model' } });
			const working = addSession(stateManager, 'agent-host-session://working', 'copilotcli');
			stateManager.dispatchServerAction(working, chatTurnStarted('working-turn', 'Keep working'));
			const subagent = buildSubagentChatUri('agent-host-session://working', 'tool-call');
			stateManager.addChat('agent-host-session://working', subagent, creationTimeChatStorageResource('agent-host-session://working', subagent, working), {
				origin: { kind: ChatOriginKind.Tool, chat: working, toolCallId: 'tool-call' },
			});
			stateManager.dispatchServerAction(subagent, chatTurnStarted('subagent-turn', 'Subtask'));
			const idle = addSession(stateManager, 'agent-host-session://idle', 'copilotcli');
			stateManager.dispatchServerAction(idle, chatTurnStarted('idle-turn', 'Done'));
			stateManager.dispatchServerAction(idle, chatTurnComplete('idle-turn', 1));

			// The subagent's turn continues with the turn of the chat that spawned it.
			const willResume = service.willResumeWorkingChats(['working-turn', 'subagent-turn']);
			// A request a client sent that has not reached the host yet.
			const willResumeUnsentRequest = service.willResumeWorkingChats(['working-turn', 'unsent-turn']);
			service.recordWorkingChats();
			return { enabled, willResume, willResumeUnsentRequest, stored: storageService.get(RESUME_AFTER_RESTART_STORAGE_KEY) };
		});

		assert.deepStrictEqual(results, [
			{ enabled: false, willResume: false, willResumeUnsentRequest: false, stored: undefined },
			{
				enabled: true, willResume: true, willResumeUnsentRequest: false, stored: {
					version: 1,
					chats: [{ session: 'agent-host-session://working', chat: buildDefaultChatUri('agent-host-session://working'), provider: 'copilotcli', model: { id: 'provider-model' } }],
				}
			},
		]);
	});

	test('does not record, and keeps the quit confirmation for, working chats that would not resume', () => {
		// A Copilot session whose peer chat runs on an agent that cannot resume turns.
		const peerHost = createHost({ enabled: true, ready: true });
		const working = addSession(peerHost.stateManager, 'agent-host-session://working', 'copilotcli');
		peerHost.stateManager.dispatchServerAction(working, chatTurnStarted('working-turn', 'Keep working'));
		const peer = buildChatUri('agent-host-session://working', 'peer');
		peerHost.stateManager.addChat('agent-host-session://working', peer, creationTimeChatStorageResource('agent-host-session://working', peer, working), { provider: 'other' });
		peerHost.stateManager.dispatchServerAction(peer, chatTurnStarted('peer-turn', 'Keep working'));
		// A chat its agent cannot run unattended, such as for an account the agent does not automate.
		const notReadyHost = createHost({ enabled: true, ready: false });
		addSession(notReadyHost.stateManager, 'agent-host-session://not-ready', 'copilotcli');
		notReadyHost.stateManager.dispatchServerAction(buildDefaultChatUri('agent-host-session://not-ready'), chatTurnStarted('not-ready-turn', 'Keep working'));

		const results = [peerHost, notReadyHost].map(({ service, storageService }) => {
			const willResume = service.willResumeWorkingChats([]);
			service.recordWorkingChats();
			return { willResume, stored: storageService.get(RESUME_AFTER_RESTART_STORAGE_KEY) };
		});

		assert.deepStrictEqual(results, [
			{ willResume: false, stored: { version: 1, chats: [{ session: 'agent-host-session://working', chat: working, provider: 'copilotcli' }] } },
			{ willResume: false, stored: undefined },
		]);
	});

	test('resumes interrupted turns once the provider is ready, and takes the record only once', async () => {
		const interrupted = buildDefaultChatUri('agent-host-session://interrupted');
		const continued = buildDefaultChatUri('agent-host-session://continued');
		const { stateManager, storageService, ready, acquired, dispatched } = createHost({
			enabled: true,
			stored: {
				version: 1, chats: [
					{ session: 'agent-host-session://interrupted', chat: interrupted, provider: 'copilotcli' },
					{ session: 'agent-host-session://continued', chat: continued, provider: 'copilotcli' },
				]
			},
		});
		addSession(stateManager, 'agent-host-session://interrupted', 'copilotcli');
		stateManager.dispatchServerAction(interrupted, chatTurnStarted('restored-turn', 'Keep working'));
		stateManager.dispatchServerAction(interrupted, {
			type: ActionType.ChatError,
			turnId: 'restored-turn',
			duration: 1,
			part: createErrorResponsePart({ errorType: 'executionInterrupted', message: 'Interrupted' }, true),
		});
		// The user already continued this chat before the provider became ready.
		addSession(stateManager, 'agent-host-session://continued', 'copilotcli');
		stateManager.dispatchServerAction(continued, chatTurnStarted('newer-turn', 'Something else'));
		stateManager.dispatchServerAction(continued, chatTurnComplete('newer-turn', 1));

		const beforeReady = { stored: storageService.get(RESUME_AFTER_RESTART_STORAGE_KEY), acquired: [...acquired] };
		ready.set(true, undefined);
		await timeout(0);

		assert.deepStrictEqual({
			beforeReady,
			acquired,
			dispatched,
			activeTurn: stateManager.getChatState(interrupted)?.activeTurn?.id,
		}, {
			beforeReady: { stored: undefined, acquired: [] },
			acquired: [`${RESUME_AFTER_RESTART_CLIENT_ID} ${interrupted}`, `${RESUME_AFTER_RESTART_CLIENT_ID} ${continued}`],
			dispatched: [{ chat: interrupted, action: { type: ActionType.ChatTurnResume, turnId: 'restored-turn' }, clientId: RESUME_AFTER_RESTART_CLIENT_ID }],
			activeTurn: 'restored-turn',
		});
	});

	test('records chats still waiting for or in the middle of their resume again at the next shutdown', async () => {
		const chat = buildDefaultChatUri('agent-host-session://waiting');
		const stored: IStoredResumeAfterRestartChats = { version: 1, chats: [{ session: 'agent-host-session://waiting', chat, provider: 'copilotcli' }] };
		const acquireGate = new DeferredPromise<void>();
		const { service, storageService, ready, acquired } = createHost({ enabled: true, stored, acquireGate: acquireGate.p });
		await timeout(0);

		service.recordWorkingChats();
		const waiting = { stored: storageService.get(RESUME_AFTER_RESTART_STORAGE_KEY), acquired: acquired.length };
		storageService.delete(RESUME_AFTER_RESTART_STORAGE_KEY);
		ready.set(true, undefined);
		service.recordWorkingChats();
		const resuming = { stored: storageService.get(RESUME_AFTER_RESTART_STORAGE_KEY), acquired: acquired.length };
		acquireGate.complete();
		await timeout(0);

		assert.deepStrictEqual({ waiting, resuming }, { waiting: { stored, acquired: 0 }, resuming: { stored, acquired: 1 } });
	});
});
