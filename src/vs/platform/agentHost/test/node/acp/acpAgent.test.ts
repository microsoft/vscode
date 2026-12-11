/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import { DeferredPromise, timeout } from '../../../../../base/common/async.js';
import { Event } from '../../../../../base/common/event.js';
import { join } from '../../../../../base/common/path.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { NullLogService } from '../../../../log/common/log.js';
import { AgentPermissionKind, type AgentSignal, type IAgentDiscoveredChat } from '../../../common/agent.js';
import { deriveLegacyDefaultChat } from '../../../common/agentHostLegacyDefaultChat.js';
import { readAgentModelGroupId } from '../../../common/agentModelSource.js';
import { ActionType } from '../../../common/state/sessionActions.js';
import { AcpAgent, choosePermissionOption, describeAuthRequired, modelsFromConfigOptions } from '../../../node/acp/acpAgent.js';
import { AgentConfigurationService, type IAgentConfigurationService } from '../../../node/agentConfigurationService.js';
import type { IAgentHostCustomizationEnablementService } from '../../../node/agentHostCustomizationEnablementService.js';
import { AgentHostStateManager } from '../../../node/agentHostStateManager.js';
import { FakeAcpAgentProcess } from './acpTestUtils.js';

const chat = URI.parse('ahp-chat://chat-1/session');
const session = URI.parse('acp-test:/session-1');

const modelOption = {
	id: 'model',
	name: 'Model',
	category: 'model',
	type: 'select',
	currentValue: 'qwen3-coder',
	options: [{ value: 'qwen3-coder', name: 'Qwen3 Coder' }, { value: 'qwen3-max', name: 'Qwen3 Max' }],
};

suite('AcpAgent', () => {

	let agentProcess: FakeAcpAgentProcess;
	let agent: AcpAgent;
	let signals: AgentSignal[];
	let launches: number;
	let workspace: string;
	let configValues: Record<string, unknown>;

	setup(async () => {
		workspace = await fs.promises.realpath(await fs.promises.mkdtemp(join(os.tmpdir(), 'acp-agent-test-')));
		agentProcess = new FakeAcpAgentProcess();
		agentProcess.handlers.set('session/new', () => ({ sessionId: 'native-1', configOptions: [modelOption] }));
		launches = 0;
		configValues = {};
		agent = new AcpAgent({ id: 'qwen', displayName: 'Qwen Code', command: 'qwen', args: ['--acp'] }, () => {
			launches++;
			return agentProcess.transport;
		}, new NullLogService(), upcastPartial<IAgentConfigurationService>({
			getRootValue: () => undefined,
			getChatConfigValues: () => configValues,
			updateChatConfig: (_target, patch) => Object.assign(configValues, patch),
			refreshChatConfig: (_target, resolve) => { configValues = resolve({ schema: { type: 'object', properties: {} }, values: configValues }).values; },
		}), upcastPartial<IAgentHostCustomizationEnablementService>({ getWorkingDirectoryState: () => ({ kind: 'workspaceless' }) }));
		signals = [];
		agent.onDidChatProgress(s => signals.push(s));
	});

	teardown(async () => {
		agent.dispose();
		agentProcess.dispose();
		await fs.promises.rm(workspace, { recursive: true, force: true });
	});

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	async function createChat() {
		return agent.chats.createChat(chat, session, { workingDirectories: [URI.file(workspace)] });
	}

	/** Resolves once a signal matching `predicate` has been emitted, including before the call. */
	function untilSignal(predicate: (signal: AgentSignal) => boolean): Promise<unknown> {
		return signals.some(predicate) ? Promise.resolve() : Event.toPromise(Event.filter(agent.onDidChatProgress, predicate));
	}

	function actionTypes(): string[] {
		return signals.map(s => s.kind === 'action' ? s.action.type : s.kind);
	}

	test('describes itself with an acp-prefixed provider id', () => {
		assert.strictEqual(agent.id, 'acp-qwen');
		assert.deepStrictEqual(agent.getDescriptor(), { provider: 'acp-qwen', displayName: 'Qwen Code', description: 'Qwen Code (Agent Client Protocol)' });
	});

	test('offers the agent default model before any session exists', () => {
		assert.deepStrictEqual(agent.models.get().map(m => [m.provider, m.id]), [['acp-qwen', 'acp:default']]);
		assert.strictEqual(launches, 0);
	});

	test('creates a native session in the working directory and publishes models', async () => {
		const result = await createChat();
		assert.deepStrictEqual(agentProcess.received.map(m => m.method), ['initialize', 'session/new']);
		assert.deepStrictEqual(agentProcess.received[1].params, { cwd: workspace, mcpServers: [] });
		assert.deepStrictEqual(JSON.parse(result!.providerData!), { sessionId: 'native-1', cwd: workspace, defaultModelId: 'qwen3-coder' });
		assert.deepStrictEqual(agent.models.get().map(m => m.id), ['acp:default', 'qwen3-coder', 'qwen3-max']);
		assert.strictEqual(launches, 1);
	});

	test('streams a prompt turn and completes it with the host turn id', async () => {
		agentProcess.handlers.set('session/prompt', async (params, process) => {
			process.notify('session/update', { sessionId: params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Hi' } } });
			await timeout(0);
			return { stopReason: 'end_turn' };
		});
		await createChat();
		await agent.chats.sendMessage(chat, 'hello', undefined, undefined, 'turn-1');
		const prompt = await agentProcess.nextMessage('session/prompt');
		assert.deepStrictEqual(prompt, { sessionId: 'native-1', prompt: [{ type: 'text', text: 'hello' }] });
		await untilSignal(s => s.kind === 'action' && s.action.type === ActionType.ChatTurnComplete);
		assert.deepStrictEqual(actionTypes(), [ActionType.ChatResponsePart, ActionType.ChatTurnComplete]);
		for (const signal of signals) {
			assert.ok(signal.kind === 'action' && signal.resource.toString() === chat.toString());
			assert.strictEqual((signal.action as { turnId: string }).turnId, 'turn-1');
		}
	});

	test('routes permission requests through the host and answers with the matching option', async () => {
		const answered = new DeferredPromise<unknown>();
		agentProcess.handlers.set('session/prompt', async (params, process) => {
			// The input announced before the request is shown to the user without being repeated in it.
			process.notify('session/update', { sessionId: params.sessionId, update: { sessionUpdate: 'tool_call', toolCallId: 'call-1', title: 'Write a.ts', kind: 'edit', rawInput: { path: 'a.ts', content: 'x' } } });
			answered.complete(await process.request('session/request_permission', {
				sessionId: params.sessionId,
				toolCall: { toolCallId: 'call-1', title: 'Write a.ts', kind: 'edit' },
				options: [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }, { optionId: 'no', name: 'Reject', kind: 'reject_once' }],
			}));
			return { stopReason: 'end_turn' };
		});
		await createChat();
		await agent.chats.sendMessage(chat, 'edit', undefined, undefined, 'turn-1');
		await untilSignal(s => s.kind === 'pending_confirmation');
		const pending = signals.find(s => s.kind === 'pending_confirmation')!;
		assert.ok(pending.kind === 'pending_confirmation');
		assert.notStrictEqual(pending.state.toolCallId, 'call-1');
		assert.strictEqual(pending.permissionKind, AgentPermissionKind.Write);
		assert.strictEqual(pending.state.toolInput, JSON.stringify({ path: 'a.ts', content: 'x' }, undefined, 2));
		agent.respondToPermissionRequest(pending.state.toolCallId, true);
		assert.deepStrictEqual(await answered.p, { outcome: { outcome: 'selected', optionId: 'yes' } });
	});

	for (const disposeFirst of [false, true]) {
		test(`routes identical native permission IDs when the first chat is ${disposeFirst ? 'disposed' : 'approved'}`, async () => {
			const other = URI.parse('ahp-chat://chat-2/session');
			let nextSession = 0;
			agentProcess.handlers.set('session/new', () => ({ sessionId: String(++nextSession) }));
			const done = new DeferredPromise<void>();
			agentProcess.handlers.set('session/prompt', async () => { await done.p; return { stopReason: 'end_turn' }; });
			await createChat();
			await agent.chats.createChat(other, session);
			await agent.chats.sendMessage(chat, 'first', undefined, undefined, 'one');
			await agent.chats.sendMessage(other, 'second', undefined, undefined, 'two');
			const request = (sessionId: string) => agentProcess.request('session/request_permission', {
				sessionId, toolCall: { toolCallId: 'call-1', kind: 'edit' },
				options: [{ optionId: sessionId + '-allow', name: 'Allow', kind: 'allow_once' }, { optionId: sessionId + '-deny', name: 'Reject', kind: 'reject_once' }],
			});
			const first = request('1');
			const second = request('2');
			await untilSignal(s => s.kind === 'pending_confirmation' && s.chat.toString() === other.toString());
			const confirmations = signals.filter(s => s.kind === 'pending_confirmation');
			assert.strictEqual(confirmations.length, 2);
			assert.notStrictEqual(confirmations[0].state.toolCallId, confirmations[1].state.toolCallId);
			if (disposeFirst) {
				agentProcess.handlers.set('session/close', () => ({}));
				await agent.chats.disposeChat(chat, session);
			}
			agent.respondToPermissionRequest(confirmations[1].state.toolCallId, false);
			agent.respondToPermissionRequest(confirmations[0].state.toolCallId, true);
			assert.deepStrictEqual(await second, { outcome: { outcome: 'selected', optionId: '2-deny' } });
			assert.deepStrictEqual(await first, { outcome: disposeFirst ? { outcome: 'cancelled' } : { outcome: 'selected', optionId: '1-allow' } });
			await done.complete();
		});
	}

	test('abort cancels the turn and outstanding permission prompts', async () => {
		const answered = new DeferredPromise<unknown>();
		agentProcess.handlers.set('session/prompt', async (params, process) => {
			answered.complete(await process.request('session/request_permission', {
				sessionId: params.sessionId,
				toolCall: { toolCallId: 'call-1', title: 'Run tests', kind: 'execute' },
				options: [{ optionId: 'yes', name: 'Allow', kind: 'allow_once' }],
			}));
			await process.nextMessage('session/cancel');
			return { stopReason: 'cancelled' };
		});
		await createChat();
		await agent.chats.sendMessage(chat, 'run', undefined, undefined, 'turn-1');
		await untilSignal(s => s.kind === 'pending_confirmation');
		await agent.chats.abort(chat, session);
		assert.deepStrictEqual(await answered.p, { outcome: { outcome: 'cancelled' } });
		await untilSignal(s => s.kind === 'action' && s.action.type === ActionType.ChatTurnCancelled);
	});

	test('does not offer client file system or terminal access', async () => {
		await createChat();
		assert.deepStrictEqual((agentProcess.received[0].params as { clientCapabilities: unknown }).clientCapabilities, { fs: { readTextFile: false, writeTextFile: false }, terminal: false });
		const read = await agentProcess.request('fs/read_text_file', { sessionId: 'native-1', path: join(workspace, 'a.txt') });
		assert.strictEqual((read as { error: { code: number } }).error.code, -32601);
	});

	test('restores a chat by resuming its native session', async () => {
		agentProcess.handlers.set('session/resume', () => ({ configOptions: [modelOption] }));
		await agent.materializeChat(chat, session, JSON.stringify({ sessionId: 'native-7', cwd: workspace }));
		assert.deepStrictEqual(agentProcess.received.map(m => m.method), ['initialize', 'session/resume']);
		assert.deepStrictEqual(agentProcess.received[1].params, { sessionId: 'native-7', cwd: workspace, mcpServers: [] });
	});

	test('switches models through the model config option', async () => {
		agentProcess.handlers.set('session/set_config_option', params => ({ configOptions: [{ ...modelOption, currentValue: params.value }] }));
		await createChat();
		await agent.chats.changeModel(chat, { id: 'qwen3-max' }, session);
		assert.deepStrictEqual(agentProcess.received.at(-1), { method: 'session/set_config_option', params: { sessionId: 'native-1', configId: 'model', value: 'qwen3-max' } });
		const sent = agentProcess.received.length;
		await agent.chats.changeModel(chat, { id: 'default' }, session);
		assert.deepStrictEqual(agentProcess.received.at(-1)?.params, { sessionId: 'native-1', configId: 'model', value: 'qwen3-coder' });
		await assert.rejects(agent.chats.changeModel(chat, { id: 'unknown-model' }, session), /does not offer model/);
		assert.strictEqual(agentProcess.received.length, sent + 1);
	});

	/** A catalog in which the peer reuses ids the host reserves, as Claude's ACP adapter does with `default`. */
	function offerModels(current: string, values: readonly string[]): void {
		const option = { ...modelOption, currentValue: current, options: values.map(value => ({ value, name: `Model ${value}` })) };
		agentProcess.handlers.set('session/new', () => ({ sessionId: 'native-1', configOptions: [option] }));
		agentProcess.handlers.set('session/set_config_option', params => ({ configOptions: [{ ...option, currentValue: params.value }] }));
	}

	function lastSetModel(): unknown {
		return (agentProcess.received.filter(m => m.method === 'session/set_config_option').at(-1)?.params as { value?: unknown } | undefined)?.value;
	}

	const reservedIds = ['default', 'auto', 'model-router:x', 'acp:default'];

	test('offers every model once, even when the peer reuses a host-reserved id or repeats one', async () => {
		offerModels('model-a', ['model-a', ...reservedIds, 'model-a']);
		await createChat();
		const ids = agent.models.get().map(m => m.id);
		assert.strictEqual(new Set(ids).size, ids.length);
		assert.strictEqual(ids.length, 1 + 5);
	});

	for (const id of reservedIds) {
		test(`sends a peer model named ${id} to the peer unchanged`, async () => {
			offerModels('model-a', ['model-a', id]);
			await createChat();
			const selected = agent.models.get().find(m => m.id !== 'model-a' && m.name === `Model ${id}`);
			assert.ok(selected);
			await agent.chats.changeModel(chat, { id: selected.id }, session);
			assert.strictEqual(lastSetModel(), id);
		});
	}

	test('still maps Agent Default to the starting model when the peer also offers a model named default', async () => {
		offerModels('model-a', ['model-a', 'default']);
		await createChat();
		const peerDefault = agent.models.get().find(m => m.name === 'Model default');
		assert.ok(peerDefault);
		await agent.chats.changeModel(chat, { id: peerDefault.id }, session);
		assert.strictEqual(lastSetModel(), 'default');
		const agentDefault = agent.models.get().find(m => m.name === 'Agent Default');
		assert.ok(agentDefault);
		await agent.chats.changeModel(chat, { id: agentDefault.id }, session);
		assert.strictEqual(lastSetModel(), 'model-a');
	});

	test('reports the restored model of a chat by an id the catalog offers', async () => {
		offerModels('default', ['default', 'model-a']);
		await createChat();
		const metadata = await agent.getChatMetadata(chat, session);
		assert.ok(agent.models.get().some(m => m.id === metadata?.model?.id && m.name === 'Model default'));
	});

	test('negotiates a grouped, opaque mode before each prompt without changing the model', async () => {
		const option = {
			id: 'workflow', name: 'Workflow', category: 'mode', type: 'select', currentValue: 'w',
			options: [{ group: 'all', name: 'All', options: [{ value: 'w', name: 'Write' }, { value: 'r', name: 'Research' }] }],
		};
		agentProcess.handlers.set('session/new', () => ({
			sessionId: 'native-1', configOptions: [modelOption, option],
			modes: { currentModeId: 'wrong', availableModes: [{ id: 'wrong', name: 'Legacy' }] }
		}));
		agentProcess.handlers.set('session/set_config_option', params => ({ configOptions: [modelOption, { ...option, currentValue: params.value }] }));
		agentProcess.handlers.set('session/prompt', () => ({ stopReason: 'end_turn' }));
		await agent.chats.createChat(chat, session, { config: { acpMode: 'r' } });
		const negotiated = agent.getBoundChatConfig(chat, undefined)!;
		assert.deepStrictEqual(negotiated.schema.properties.acpMode.enumLabels, ['Write', 'Research']);
		assert.strictEqual(negotiated.values.acpMode, 'r');
		assert.deepStrictEqual((await agent.resolveChatConfig({})).schema.properties, {});
		configValues.acpMode = 'r';
		await agent.chats.sendMessage(chat, 'first', undefined, undefined, 'first');
		await untilSignal(s => s.kind === 'action' && s.action.type === ActionType.ChatTurnComplete);
		configValues.acpMode = 'w';
		await agent.chats.sendMessage(chat, 'second', undefined, undefined, 'second');
		await agentProcess.nextMessage('session/prompt');
		assert.deepStrictEqual(agentProcess.received.map(({ method }) => method),
			['initialize', 'session/new', 'session/set_config_option', 'session/prompt', 'session/set_config_option', 'session/prompt']);
		assert.deepStrictEqual(agentProcess.received.filter(m => m.method === 'session/set_config_option').map(m => m.params), [
			{ sessionId: 'native-1', configId: 'workflow', value: 'r' }, { sessionId: 'native-1', configId: 'workflow', value: 'w' },
		]);
	});

	test('draft semantic hints label the picker without submitting a mode the user did not select', async () => {
		const hints = [{ id: 'w', name: 'Write', role: 'interactive' }, { id: 'r', name: 'Research', role: 'plan' }] as const;
		const provider = new AcpAgent({ id: 'example', command: 'wrapper', modes: hints }, () => agentProcess.transport, new NullLogService(),
			upcastPartial<IAgentConfigurationService>({ getRootValue: () => undefined }), upcastPartial<IAgentHostCustomizationEnablementService>({ getWorkingDirectoryState: () => ({ kind: 'workspaceless' }) }));
		try {
			const draft = await provider.resolveChatConfig({});
			assert.deepStrictEqual(draft.schema.properties.mode.enumLabels, ['Write', 'Research']);
			assert.strictEqual(draft.schema.properties.mode.default, 'interactive');
			assert.deepStrictEqual(draft.values, {});
			assert.strictEqual((await provider.resolveChatConfig({ config: { mode: 'plan' } })).values.mode, 'plan');
			agentProcess.handlers.set('session/new', () => ({ sessionId: 'native-r', modes: { currentModeId: 'r', availableModes: hints } }));
			await provider.chats.createChat(chat, session, { config: draft.values });
			assert.strictEqual(provider.getBoundChatConfig(chat, draft)?.values.mode, 'plan');
			assert.deepStrictEqual(agentProcess.received.map(call => call.method), ['initialize', 'session/new']);
		} finally {
			provider.dispose();
		}
	});

	test('id and name hints offer native modes without assuming semantic roles or selecting the first hint', async () => {
		const modes = [{ id: 'audit-2', name: 'Review changes' }, { id: 'make-1', name: 'Make changes' }];
		const provider = disposables.add(new AcpAgent({ id: 'example', command: 'wrapper', modes }, () => agentProcess.transport, new NullLogService(),
			upcastPartial<IAgentConfigurationService>({ getRootValue: () => undefined }), upcastPartial<IAgentHostCustomizationEnablementService>({ getWorkingDirectoryState: () => ({ kind: 'workspaceless' }) })));
		const draft = await provider.resolveChatConfig({});
		assert.deepStrictEqual({ keys: Object.keys(draft.schema.properties), labels: draft.schema.properties.acpMode.enumLabels, values: draft.values }, {
			keys: ['acpMode'], labels: ['Review changes', 'Make changes'], values: {},
		});
		assert.deepStrictEqual((await provider.resolveChatConfig({ config: { acpMode: 'make-1' } })).values, { acpMode: 'make-1' });
	});

	test('a rejected or unconfirmed mode never sends the prompt or changes the confirmed value', async () => {
		const option = { ...modelOption, id: 'workflow', category: 'mode' };
		agentProcess.handlers.set('session/new', () => ({ sessionId: 'native-1', configOptions: [option] }));
		await createChat();
		configValues.acpMode = 'qwen3-max';
		agentProcess.handlers.set('session/set_config_option', () => { throw new Error('mode locked'); });
		await assert.rejects(agent.chats.sendMessage(chat, 'unsafe', undefined, undefined, 'one'), /mode locked/);
		agentProcess.handlers.set('session/set_config_option', () => ({ configOptions: [option] }));
		await assert.rejects(agent.chats.sendMessage(chat, 'retry', undefined, undefined, 'two'), /did not confirm/);
		assert.strictEqual(agent.getBoundChatConfig(chat, undefined)?.values.acpMode, 'qwen3-coder');
		assert.ok(!agentProcess.received.some(m => m.method === 'session/prompt'));
	});

	for (const legacy of [false, true]) {
		test(`cancels a stalled ${legacy ? 'legacy' : 'config-backed'} mode setter and allows the next turn`, async () => {
			const option = { ...modelOption, id: 'workflow', category: 'mode' };
			const ack = new DeferredPromise<void>();
			const method = legacy ? 'session/set_mode' : 'session/set_config_option';
			agentProcess.handlers.set('session/new', () => ({
				sessionId: 'native-1', ...(legacy ? { modes: { currentModeId: option.currentValue, availableModes: option.options.map(o => ({ id: o.value, name: o.name })) } } : { configOptions: [option] }),
			}));
			agentProcess.handlers.set(method, async () => { await ack.p; return { configOptions: [{ ...option, currentValue: 'qwen3-max' }] }; });
			await createChat();
			configValues.acpMode = 'qwen3-max';
			const sending = agent.chats.sendMessage(chat, 'cancel me', undefined, undefined, 'cancelled-mode');
			await agentProcess.nextMessage(method);
			await agent.chats.abort(chat, session);
			await sending;
			assert.ok(!agentProcess.received.some(m => m.method === 'session/prompt'));
			assert.ok(signals.some(s => s.kind === 'action' && s.action.type === ActionType.ChatTurnCancelled));
			configValues.acpMode = option.currentValue;
			agentProcess.handlers.set(method, () => ({ configOptions: [option] }));
			agentProcess.handlers.set('session/prompt', () => ({ stopReason: 'end_turn' }));
			await agent.chats.sendMessage(chat, 'retry', undefined, undefined, 'next');
			assert.strictEqual(agentProcess.received.filter(m => m.method === method).length, 2);
			await ack.complete();
			await timeout(0);
			assert.strictEqual(agent.getBoundChatConfig(chat, undefined)?.values.acpMode, option.currentValue);
			assert.strictEqual(agentProcess.received.filter(m => m.method === 'session/prompt').length, 1);
		});
	}

	test('legacy mode updates between turns follow the native chat without echoing a setter', async () => {
		agentProcess.handlers.set('session/new', () => ({ sessionId: 'native-1', modes: { currentModeId: 'x', availableModes: [{ id: 'x', name: 'X' }, { id: 'y', name: 'Y' }] } }));
		agentProcess.handlers.set('session/set_mode', () => ({}));
		await agent.chats.createChat(chat, session, { config: { acpMode: 'y' } });
		assert.deepStrictEqual(agentProcess.received.at(-1), { method: 'session/set_mode', params: { sessionId: 'native-1', modeId: 'y' } });
		agentProcess.notify('session/update', { sessionId: 'native-1', update: { sessionUpdate: 'current_mode_update', currentModeId: 'x' } });
		await timeout(0);
		assert.strictEqual(configValues.acpMode, 'x');
		assert.strictEqual(agentProcess.received.filter(m => m.method === 'session/set_mode').length, 1);
	});

	test('a live catalog refresh preserves an available unsent choice but follows the peer when no choice is pending', async () => {
		const option = { ...modelOption, id: 'workflow', category: 'mode' };
		agentProcess.handlers.set('session/new', () => ({ sessionId: 'native-1', configOptions: [option] }));
		await createChat();
		const choices = [...option.options, { value: 'review', name: 'Review' }];
		async function publish(options: typeof option[]) {
			agentProcess.notify('session/update', { sessionId: 'native-1', update: { sessionUpdate: 'config_option_update', configOptions: options } });
			await timeout(0);
		}
		configValues.acpMode = 'qwen3-max';
		await publish([{ ...option, options: choices }]);
		assert.strictEqual(configValues.acpMode, 'qwen3-max');
		agentProcess.handlers.set('session/set_config_option', params => ({ configOptions: [{ ...option, options: choices, currentValue: params.value }] }));
		agentProcess.handlers.set('session/prompt', () => ({ stopReason: 'end_turn' }));
		await agent.chats.sendMessage(chat, 'use my choice', undefined, undefined, 'turn');
		await untilSignal(s => s.kind === 'action' && s.action.type === ActionType.ChatTurnComplete);
		assert.deepStrictEqual(agentProcess.received.slice(-2).map(m => m.method), ['session/set_config_option', 'session/prompt']);
		assert.deepStrictEqual(agentProcess.received.at(-2)?.params, { sessionId: 'native-1', configId: 'workflow', value: 'qwen3-max' });
		await publish([{ ...option, options: option.options }]);
		assert.strictEqual(configValues.acpMode, option.currentValue);
		configValues.acpMode = 'qwen3-max';
		await publish([{ ...option, options: [option.options[0]] }]);
		assert.strictEqual(configValues.acpMode, option.currentValue);
		await publish([]);
		assert.strictEqual(configValues.acpMode, undefined);
	});

	test('model-only catalogs retain a legacy setter; removing a config-backed mode retires its setter', async () => {
		const choices = [{ id: 'read', name: 'Read' }, { id: 'write', name: 'Write' }];
		agentProcess.handlers.set('session/new', () => ({ sessionId: 'native-1', modes: { currentModeId: 'read', availableModes: choices } }));
		agentProcess.handlers.set('session/set_mode', () => ({}));
		agentProcess.handlers.set('session/prompt', () => ({ stopReason: 'end_turn' }));
		await createChat();
		const publish = async (configOptions: typeof modelOption[]) => {
			agentProcess.notify('session/update', { sessionId: 'native-1', update: { sessionUpdate: 'config_option_update', configOptions } });
			await timeout(0);
		};
		await publish([modelOption]);
		configValues.acpMode = 'write';
		await agent.chats.sendMessage(chat, 'legacy', undefined, undefined, 'one');
		await untilSignal(s => s.kind === 'action' && s.action.type === ActionType.ChatTurnComplete);
		assert.deepStrictEqual(agentProcess.received.at(-2)?.params, { sessionId: 'native-1', modeId: 'write' });
		await publish([{ ...modelOption, id: 'workflow', category: 'mode' }]);
		await publish([modelOption]);
		assert.strictEqual(agent.getBoundChatConfig(chat, undefined)?.schema.properties.acpMode, undefined);
		await agent.chats.sendMessage(chat, 'no mode', undefined, undefined, 'two');
		await agentProcess.nextMessage('session/prompt');
		assert.deepStrictEqual(agentProcess.received.map(m => m.method), ['initialize', 'session/new', 'session/set_mode', 'session/prompt', 'session/prompt']);
	});

	test('setter replies alone publish catalogs, preserve a newer selection and retire vanished modes', async () => {
		const option = { ...modelOption, id: 'workflow', category: 'mode' };
		const choices = [...option.options, { value: 'review', name: 'Review' }];
		agentProcess.handlers.set('session/new', () => ({ sessionId: 'native-1', configOptions: [modelOption, option] }));
		agentProcess.handlers.set('session/prompt', () => ({ stopReason: 'end_turn' }));
		const reply = new DeferredPromise<void>();
		agentProcess.handlers.set('session/set_config_option', async params => {
			await reply.p;
			return { configOptions: [modelOption, { ...option, options: choices, currentValue: params.value }] };
		});
		await createChat();
		configValues.acpMode = 'qwen3-max';
		const sending = agent.chats.sendMessage(chat, 'submitted choice', undefined, undefined, 'one');
		await agentProcess.nextMessage('session/set_config_option');
		configValues.acpMode = 'review';
		await reply.complete();
		await sending;
		await untilSignal(s => s.kind === 'action' && s.action.type === ActionType.ChatTurnComplete);
		assert.strictEqual(configValues.acpMode, 'review');
		assert.deepStrictEqual(agent.getBoundChatConfig(chat, undefined)?.schema.properties.acpMode.enum, choices.map(c => c.value));
		agentProcess.handlers.set('session/set_config_option', params => ({ configOptions: [{ ...modelOption, currentValue: params.value }] }));
		await agent.chats.changeModel(chat, { id: 'qwen3-max' }, session);
		assert.strictEqual(configValues.acpMode, undefined);
		assert.strictEqual(agent.getBoundChatConfig(chat, undefined)?.schema.properties.acpMode, undefined);
		assert.deepStrictEqual(agentProcess.received.map(m => m.method), ['initialize', 'session/new', 'session/set_config_option', 'session/prompt', 'session/set_config_option']);
	});

	test('unsupported peers neither advertise modes nor create a fallback fork', async () => {
		await createChat();
		assert.deepStrictEqual(agent.getBoundChatConfig(chat, undefined)?.schema.properties, {});
		const created = agentProcess.received.length;
		await assert.rejects(agent.chats.createChat(URI.parse('ahp-chat://child'), session, { fork: { source: chat, turnId: 'first' } }), /selected-turn forks/);
		assert.strictEqual(agentProcess.received.length, created);
	});

	test('provisional creation applies the submitted mode even when the next choice changes during session/new', async () => {
		let pending = true;
		const gate = new DeferredPromise<void>();
		const modes = { currentModeId: 'review', availableModes: ['plan', 'build', 'review'].map(id => ({ id, name: id })) };
		agentProcess.handlers.set('session/new', async () => { await gate.p; return { sessionId: 'lazy', modes }; });
		agentProcess.handlers.set('session/set_mode', () => ({}));
		agentProcess.handlers.set('session/prompt', () => ({ stopReason: 'end_turn' }));
		const log = new NullLogService();
		const state = new AgentHostStateManager(log);
		const configuration = new AgentConfigurationService(state, log);
		configuration.updateRootConfig({ mcpServers: { fixture: { type: 'stdio', command: 'fixture' } } });
		const provider = new AcpAgent({ id: 'lazy', command: 'fixture' }, () => agentProcess.transport, log, upcastPartial<IAgentConfigurationService>({
			getRootValue: configuration.getRootValue.bind(configuration),
			getChatConfigValues: () => configValues,
			refreshChatConfig: (_target, resolve) => { configValues = resolve({ schema: { type: 'object', properties: {} }, values: configValues }).values; },
		}), upcastPartial<IAgentHostCustomizationEnablementService>({
			initializeSession: async () => { },
			resolve: () => pending ? { kind: 'pending', reason: 'workingDirectory' } : { kind: 'resolved', enabled: false, enablement: [], workingDirectory: { kind: 'workspaceless' } },
		}));
		try {
			assert.ok((await provider.chats.createChat(chat, session))?.provisional);
			pending = false;
			configValues.acpMode = 'plan';
			const sending = provider.chats.sendMessage(chat, 'first', undefined, undefined, 'one');
			await agentProcess.nextMessage('session/new');
			configValues.acpMode = 'build';
			await assert.rejects(provider.chats.sendMessage(chat, 'overlap', undefined, undefined, 'other'), /previous turn/);
			await gate.complete();
			await sending;
			await agentProcess.nextMessage('session/prompt');
			await timeout(0);
			assert.strictEqual(configValues.acpMode, 'build');
			await provider.chats.sendMessage(chat, 'second', undefined, undefined, 'two');
			await agentProcess.nextMessage('session/prompt');
			assert.deepStrictEqual(agentProcess.received.filter(c => c.method === 'session/set_mode').map(c => c.params), [
				{ sessionId: 'lazy', modeId: 'plan' }, { sessionId: 'lazy', modeId: 'build' },
			]);
		} finally {
			provider.dispose();
			configuration.dispose();
			state.dispose();
		}
	});

	test('disposing a provisional chat during native creation cannot close its replacement', async () => {
		const gate = new DeferredPromise<void>();
		const log = new NullLogService();
		const state = new AgentHostStateManager(log);
		const configuration = new AgentConfigurationService(state, log);
		configuration.updateRootConfig({ mcpServers: { fixture: { type: 'stdio', command: 'fixture' } } });
		let pending = true;
		const provider = new AcpAgent({ id: 'lazy', command: 'fixture' }, () => agentProcess.transport, log, configuration, upcastPartial<IAgentHostCustomizationEnablementService>({
			initializeSession: async () => { },
			resolve: () => pending ? { kind: 'pending', reason: 'workingDirectory' } : { kind: 'resolved', enabled: false, enablement: [], workingDirectory: { kind: 'workspaceless' } },
		}));
		try {
			await provider.chats.createChat(chat, session);
			pending = false;
			agentProcess.handlers.set('session/new', async () => { await gate.p; return { sessionId: 'old' }; });
			agentProcess.handlers.set('session/close', () => ({}));
			const first = provider.chats.sendMessage(chat, 'disposed', undefined, undefined, 'one');
			await agentProcess.nextMessage('session/new');
			await provider.chats.disposeChat(chat, session);
			agentProcess.handlers.set('session/new', () => ({ sessionId: 'replacement' }));
			await provider.chats.createChat(chat, session);
			await gate.complete();
			await first;
			agentProcess.handlers.set('session/prompt', () => ({ stopReason: 'end_turn' }));
			await provider.chats.sendMessage(chat, 'live', undefined, undefined, 'two');
			assert.deepStrictEqual(await agentProcess.nextMessage('session/close'), { sessionId: 'old' });
			assert.deepStrictEqual(await agentProcess.nextMessage('session/prompt'), { sessionId: 'replacement', prompt: [{ type: 'text', text: 'live' }] });
		} finally {
			provider.dispose();
			configuration.dispose();
			state.dispose();
		}
	});

	test('disabling an MCP server resumes the same session on a peer never given that server', async () => {
		const log = new NullLogService();
		const state = new AgentHostStateManager(log);
		const config = new AgentConfigurationService(state, log);
		config.updateRootConfig({ mcpServers: { fixture: { type: 'stdio', command: 'fixture' } } });
		let enabled = true;
		const enablement = upcastPartial<IAgentHostCustomizationEnablementService>({
			initializeSession: async () => { },
			resolve: () => ({ kind: 'resolved', enabled, enablement: [], workingDirectory: { kind: 'workspaceless' } }),
		});
		const dedicated = new FakeAcpAgentProcess();
		const choices = [{ id: 'read', name: 'Research' }, { id: 'write', name: 'Implement' }];
		dedicated.handlers.set('session/new', () => ({ sessionId: 'mcp-chat', modes: { currentModeId: 'read', availableModes: choices } }));
		agentProcess.handlers.set('session/resume', () => ({ modes: { currentModeId: 'write', availableModes: choices } }));
		agentProcess.handlers.set('session/set_mode', () => ({}));
		agentProcess.handlers.set('session/prompt', () => ({ stopReason: 'end_turn' }));
		const peers = [agentProcess, dedicated];
		let desired: Record<string, unknown> = { acpMode: 'read' };
		const provider = new AcpAgent({ id: 'fixture', command: 'fixture' }, () => peers.shift()!.transport, log, upcastPartial<IAgentConfigurationService>({
			getRootValue: config.getRootValue.bind(config), getChatConfigValues: () => desired,
			refreshChatConfig: (_target, resolve) => { desired = resolve({ schema: { type: 'object', properties: {} }, values: desired }).values; },
		}), enablement);
		try {
			await provider.chats.createChat(chat, session, { workingDirectories: [URI.file(workspace)] });
			assert.deepStrictEqual(await dedicated.nextMessage('session/new'), { cwd: workspace, mcpServers: [{ name: 'fixture', command: 'fixture', args: [], env: [] }] });
			const [declaration] = await provider.getChatCustomizations(chat, session);
			assert.strictEqual(declaration.name, 'fixture');
			assert.strictEqual(declaration.id, 'mcpServers#fixture');
			enabled = false;
			// The host reconciles the model before calling sendMessage. Resume returns the peer's different default.
			await provider.chats.changeModel(chat, { id: 'default' }, session);
			assert.deepStrictEqual(desired, { acpMode: 'read' });
			await provider.chats.sendMessage(chat, 'hi', undefined, undefined, 'turn');
			assert.deepStrictEqual(await agentProcess.nextMessage('session/resume'), { sessionId: 'mcp-chat', cwd: workspace, mcpServers: [] });
			assert.deepStrictEqual(agentProcess.received.map(m => m.method), ['initialize', 'session/resume', 'session/set_mode', 'session/prompt']);
		} finally {
			await provider.shutdown();
			provider.dispose();
			dedicated.dispose();
			config.dispose();
			state.dispose();
		}
	});

	test('closes the native session when setup after session/new fails', async () => {
		agentProcess.handlers.set('session/set_config_option', () => { throw new Error('model unavailable'); });
		agentProcess.handlers.set('session/close', () => ({}));
		await assert.rejects(agent.chats.createChat(chat, session, { workingDirectories: [URI.file(workspace)], model: { id: 'qwen3-max' } }), /model unavailable/);
		assert.deepStrictEqual(agentProcess.received.at(-1), { method: 'session/close', params: { sessionId: 'native-1' } });
		assert.strictEqual(await agent.getChatMetadata(chat), undefined);
	});

	test('forgets a chat whose restore failed so it can be retried', async () => {
		agentProcess.handlers.set('session/resume', () => { throw new Error('gone'); });
		await assert.rejects(agent.materializeChat(chat, session, JSON.stringify({ sessionId: 'native-7', cwd: workspace })), /gone/);
		agentProcess.handlers.set('session/resume', () => ({}));
		await agent.materializeChat(chat, session, JSON.stringify({ sessionId: 'native-7', cwd: workspace }));
		assert.ok(await agent.getChatMetadata(chat));
	});

	test('explains authentication errors with the agent auth methods', async () => {
		agentProcess.handlers.set('initialize', () => ({ protocolVersion: 1, authMethods: [{ id: 'login', name: 'Login', description: 'Run `example auth login`' }] }));
		agentProcess.handlers.set('session/new', () => { throw Object.assign(new Error('Authentication required'), { code: -32000 }); });
		await assert.rejects(createChat(), /Qwen Code needs you to sign in: Run `example auth login`/);
	});

	test('reports agents that fail to start', async () => {
		agentProcess.handlers.delete('initialize');
		const exited = agentProcess.nextMessage('initialize').then(() => agentProcess.exit(null));
		await assert.rejects(createChat(), /Failed to start Qwen Code \(`qwen`\)/);
		await exited;
	});

	test('fails the running turn when the agent process exits', async () => {
		agentProcess.handlers.set('session/prompt', () => new Promise(() => { /* never answers */ }));
		await createChat();
		await agent.chats.sendMessage(chat, 'hello', undefined, undefined, 'turn-1');
		await agentProcess.nextMessage('session/prompt');
		agentProcess.exit(1);
		await untilSignal(s => s.kind === 'action' && s.action.type === ActionType.ChatError);
	});

	test('discovers external sessions from session/list with cursor pagination', async () => {
		const cursors: (string | undefined)[] = [];
		agentProcess.handlers.set('session/list', params => {
			cursors.push(params.cursor as string | undefined);
			return params.cursor
				? { sessions: [{ sessionId: 'ext-2', cwd: workspace, updatedAt: '2026-11-06T09:00:00.000Z' }] }
				: { sessions: [{ sessionId: 'ext-1', cwd: workspace, title: 'First', updatedAt: '2026-11-07T10:00:00.000Z' }], nextCursor: 'page-2' };
		});
		const batches: (readonly IAgentDiscoveredChat[])[] = [];
		const listener = agent.onDidDiscoverChats(chats => batches.push(chats));
		try {
			await agent.startChatDiscovery();
			assert.deepStrictEqual(cursors, [undefined, 'page-2']);
			assert.strictEqual(batches.length, 1);
			assert.deepStrictEqual(batches[0].map(entry => ({
				chat: entry.chat.toString(),
				startTime: entry.startTime,
				modifiedTime: entry.modifiedTime,
				...(entry.summary !== undefined ? { summary: entry.summary } : {}),
				workingDirectories: entry.workingDirectories?.map(directory => directory.toString()),
				session: entry.session.toString(),
				external: entry.external,
			})), [
				{
					chat: URI.parse(deriveLegacyDefaultChat(URI.parse('acp-qwen:/ext-1'))).toString(),
					startTime: Date.parse('2026-11-07T10:00:00.000Z'),
					modifiedTime: Date.parse('2026-11-07T10:00:00.000Z'),
					summary: 'First',
					workingDirectories: [URI.file(workspace).toString()],
					session: 'acp-qwen:/ext-1',
					external: true,
				},
				{
					chat: URI.parse(deriveLegacyDefaultChat(URI.parse('acp-qwen:/ext-2'))).toString(),
					startTime: Date.parse('2026-11-06T09:00:00.000Z'),
					modifiedTime: Date.parse('2026-11-06T09:00:00.000Z'),
					workingDirectories: [URI.file(workspace).toString()],
					session: 'acp-qwen:/ext-2',
					external: true,
				},
			]);
		} finally {
			listener.dispose();
		}
	});

	test('leaves discovery silent when the agent does not advertise session/list', async () => {
		agentProcess.handlers.set('initialize', () => ({ protocolVersion: 1, agentCapabilities: { loadSession: true } }));
		let fired = false;
		const listener = agent.onDidDiscoverChats(() => fired = true);
		try {
			await agent.startChatDiscovery();
			assert.strictEqual(fired, false);
			assert.ok(!agentProcess.received.some(m => m.method === 'session/list'));
		} finally {
			listener.dispose();
		}
	});

	test('lists host-created sessions under their host session, not the agent id', async () => {
		agentProcess.handlers.set('session/list', () => ({ sessions: [{ sessionId: 'native-1', cwd: workspace, updatedAt: '2026-11-07T10:00:00.000Z' }] }));
		await createChat();
		const batches: (readonly IAgentDiscoveredChat[])[] = [];
		const listener = agent.onDidDiscoverChats(chats => batches.push(chats));
		try {
			await agent.startChatDiscovery();
			assert.strictEqual(batches.length, 1);
			assert.deepStrictEqual(batches[0], [{
				chat: URI.parse(deriveLegacyDefaultChat(session)),
				startTime: Date.parse('2026-11-07T10:00:00.000Z'),
				modifiedTime: Date.parse('2026-11-07T10:00:00.000Z'),
				workingDirectories: [URI.file(workspace)],
				session,
				external: false,
			}]);
		} finally {
			listener.dispose();
		}
	});

	test('restores a discovered session from the agent session list and persists its provider data', async () => {
		agentProcess.handlers.set('session/resume', () => ({ configOptions: [modelOption] }));
		agentProcess.handlers.set('session/list', () => ({ sessions: [{ sessionId: 'ext-1', cwd: workspace }] }));
		const externalSession = URI.parse('acp-qwen:/ext-1');
		const externalChat = URI.parse(deriveLegacyDefaultChat(externalSession));
		const result = await agent.materializeChat(externalChat, externalSession, undefined);
		assert.deepStrictEqual(agentProcess.received.map(m => m.method), ['initialize', 'session/list', 'session/resume']);
		assert.deepStrictEqual(agentProcess.received.at(-1)!.params, { sessionId: 'ext-1', cwd: workspace, mcpServers: [] });
		assert.deepStrictEqual(result, { providerData: JSON.stringify({ sessionId: 'ext-1', cwd: workspace, defaultModelId: 'qwen3-coder' }) });
		assert.ok(await agent.getChatMetadata(externalChat));
		agentProcess.handlers.set('session/set_config_option', params => ({ configOptions: [{ ...modelOption, currentValue: params.value }] }));
		await agent.chats.changeModel(externalChat, { id: 'qwen3-max' }, externalSession);
		const freshPeer = new FakeAcpAgentProcess();
		freshPeer.handlers.set('session/resume', () => ({ configOptions: [{ ...modelOption, currentValue: 'qwen3-max' }] }));
		freshPeer.handlers.set('session/set_config_option', () => ({ configOptions: [modelOption] }));
		const fresh = new AcpAgent({ id: 'qwen', command: 'fixture' }, () => freshPeer.transport, new NullLogService(),
			upcastPartial<IAgentConfigurationService>({ getRootValue: () => undefined, getChatConfigValues: () => ({}), refreshChatConfig: () => { } }),
			upcastPartial<IAgentHostCustomizationEnablementService>({}));
		try {
			await fresh.materializeChat(externalChat, externalSession, result.providerData);
			await fresh.chats.changeModel(externalChat, { id: 'default' }, externalSession);
			assert.deepStrictEqual(freshPeer.received.at(-1)?.params, { sessionId: 'ext-1', configId: 'model', value: 'qwen3-coder' });
		} finally {
			fresh.dispose();
			freshPeer.dispose();
		}
	});

	test('fails to restore a session the agent does not list', async () => {
		agentProcess.handlers.set('session/list', () => ({ sessions: [] }));
		const gone = URI.parse('acp-qwen:/gone');
		await assert.rejects(agent.materializeChat(URI.parse(deriveLegacyDefaultChat(gone)), gone, undefined), /no session to restore/);
	});

	test('classifies one session for explicit import', async () => {
		agentProcess.handlers.set('session/list', () => ({ sessions: [{ sessionId: 'ext-1', cwd: workspace, title: 'First' }] }));
		const entry = await agent.discoverChat(URI.parse('acp-qwen:/ext-1'));
		assert.strictEqual(entry?.session.toString(), 'acp-qwen:/ext-1');
		assert.strictEqual(entry?.external, true);
		assert.strictEqual(entry?.summary, 'First');
		assert.strictEqual(await agent.discoverChat(URI.parse('acp-qwen:/missing')), undefined);
		assert.strictEqual(await agent.discoverChat(URI.parse('other-scheme:/ext-1')), undefined);
	});
});

suite('AcpAgent helpers', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('choosePermissionOption prefers the host choice, then once over always', () => {
		const options = [
			{ optionId: 'always', name: 'Always', kind: 'allow_always' as const },
			{ optionId: 'once', name: 'Once', kind: 'allow_once' as const },
			{ optionId: 'no', name: 'No', kind: 'reject_once' as const },
		];
		assert.strictEqual(choosePermissionOption(options, true, 'always'), 'always');
		assert.strictEqual(choosePermissionOption(options, true, undefined), 'once');
		assert.strictEqual(choosePermissionOption(options, false, undefined), 'no');
		assert.strictEqual(choosePermissionOption(options, false, 'always'), 'no');
		assert.strictEqual(choosePermissionOption(options, true, 'no'), 'once');
		assert.strictEqual(choosePermissionOption(options.slice(0, 2), false, 'always'), undefined);
		assert.strictEqual(choosePermissionOption([], false, undefined), undefined);
	});

	test('modelsFromConfigOptions flattens grouped selects', () => {
		const models = modelsFromConfigOptions('acp-x', [{ id: 'm', name: 'Model', category: 'model', type: 'select', options: [{ group: 'g', name: 'G', options: [{ value: 'a', name: 'A' }] }, { value: 'b', name: 'B' }] }]);
		assert.deepStrictEqual(models.map(m => [m.provider, m.id, m.name]), [['acp-x', 'a', 'A'], ['acp-x', 'b', 'B']]);
	});

	test('keeps slash-delimited model IDs in their harness picker group', () => {
		const [model] = modelsFromConfigOptions('acp-example', [{ ...modelOption, type: 'select', options: [{ value: 'gateway/vendor/model', name: 'Model' }] }]);
		assert.strictEqual(model.id, 'gateway/vendor/model');
		assert.strictEqual(readAgentModelGroupId(model), 'acp-example');
	});

	test('describeAuthRequired falls back to a generic hint', () => {
		assert.strictEqual(describeAuthRequired('X', []), 'X needs you to sign in. Run the agent in a terminal to complete authentication.');
	});
});
