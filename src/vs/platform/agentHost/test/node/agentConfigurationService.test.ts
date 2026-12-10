/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as fs from 'fs';
import * as os from 'os';
import { toDisposable } from '../../../../base/common/lifecycle.js';
import { join } from '../../../../base/common/path.js';
import { URI } from '../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { AgentHostAssistedApprovalInstructionsConfigKey, AgentHostAutoApprovePolicyRestrictedConfigKey, AgentHostAutoReplyEnabledConfigKey, AgentHostEditAutoApprovePatternsConfigKey, AgentHostExternalSessionsMode, AgentHostGlobalAutoApproveEnabledConfigKey, AgentHostMcpSamplingAllowedServersConfigKey, AgentHostMcpServersConfigKey, AgentHostMcpToolRoutingEnabledConfigKey, AgentHostNextActionPredictionEnabledConfigKey, AgentHostNextActionPredictionWorkIqConfigKey, AgentHostNextActionPredictionHarnessAnswerQuestionsConfigKey, AgentHostNextActionPredictionHarnessApplySteersConfigKey, AgentHostProxyConfigKey, AgentHostShowExternalSessionsConfigKey, AgentHostTerminalAutoApproveEnabledConfigKey, AgentHostTerminalIgnoreDefaultAutoApproveRulesConfigKey, AgentHostWorkspaceTrustConfigKey, clientOwnedApprovalRootConfigKeys, createSchema, platformRootSchema, schemaProperty } from '../../common/agentHostSchema.js';
import { AGENT_HOST_AUTOMATIONS_ENABLED_CONFIG_KEY, AGENT_HOST_AUTOMATIONS_RUN_IN_BACKGROUND_CONFIG_KEY, automationRootConfigSchema } from '../../common/automationConfig.js';
import { AGENT_CUSTOMIZATION_SETTINGS_META_KEY, getAgentCustomizationSettingsEntries } from '../../common/agentCustomizationSettings.js';
import { SessionConfigKey } from '../../common/sessionConfigKeys.js';
import type { RootConfigState } from '../../common/state/protocol/state.js';
import { ActionType } from '../../common/state/sessionActions.js';
import { ChatStateSubscription, SessionStateSubscription } from '../../common/state/agentSubscription.js';
import { buildDefaultChatUri, buildChatUri, buildSubagentSessionUri, ChatOriginKind, SessionStatus, type SessionSummary } from '../../common/state/sessionState.js';
import { AgentConfigurationService, seedMultipleChatProvidersFromEnvironment, getEffectiveWorkingDirectories, getSessionSummaryWorkingDirectories } from '../../node/agentConfigurationService.js';
import { AgentHostStateManager } from '../../node/agentHostStateManager.js';
import { ChatProvidersConfigKey, chatProvidersRootConfigSchema } from '../../common/agentHostChatProviders.js';
import { AgentHostMultipleChatProvidersEnabledEnvVar, buildAgentSdkEnv } from '../../common/agentService.js';
import { CopilotCliConfigKey, copilotCliConfigSchema } from '../../common/copilotCliConfig.js';

suite('AgentConfigurationService', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	let manager: AgentHostStateManager;
	let service: AgentConfigurationService;

	const schema = createSchema({
		level: schemaProperty<'low' | 'high'>({
			type: 'string',
			title: 'level',
			enum: ['low', 'high'],
		}),
		limit: schemaProperty<number>({ type: 'number', title: 'limit' }),
	});

	function seedSessionConfig(sessionUri: string, values: Record<string, unknown>): void {
		assert.ok(manager.getSessionState(sessionUri), `Session not found: ${sessionUri}`);
		manager.setSessionConfig(sessionUri, {
			schema: schema.toProtocol(),
			values,
		});
	}

	function seedRootConfig(values: Record<string, unknown>): void {
		const rootMutable = manager.rootState as { config?: RootConfigState };
		rootMutable.config = {
			schema: schema.toProtocol(),
			values,
		};
	}

	function makeSummary(resource: string, ...workingDirectories: string[]): SessionSummary & { readonly defaultChat: string } {
		return {
			resource,
			provider: 'copilot',
			title: 't',
			status: SessionStatus.Idle,
			createdAt: new Date().toISOString(),
			modifiedAt: new Date().toISOString(),
			project: { uri: 'file:///project', displayName: 'Project' },
			workingDirectories: workingDirectories.length > 0 ? workingDirectories : undefined,
			defaultChat: buildDefaultChatUri(resource),
		};
	}

	setup(() => {
		manager = disposables.add(new AgentHostStateManager(new NullLogService()));
		service = disposables.add(new AgentConfigurationService(manager, new NullLogService()));
	});

	test('rejects a chat channel when reading session config', () => {
		const session = URI.from({ scheme: 'copilot', path: '/chat-owner' }).toString();
		manager.createSession(makeSummary(session));
		seedSessionConfig(session, { level: 'high' });

		assert.throws(() => service.getSessionConfigValues(buildChatUri(session, 'peer')), /Expected a session URI/);
	});

	// ---- getEffectiveValue ------------------------------------------------

	suite('getEffectiveValue', () => {

		test('returns session value when present', () => {
			const uri = URI.from({ scheme: 'copilot', path: '/a' }).toString();
			manager.createSession(makeSummary(uri));
			seedSessionConfig(uri, { level: 'high' });
			assert.strictEqual(service.getEffectiveValue(uri, schema, 'level'), 'high');
		});

		test('falls back to host value when session does not provide the key', () => {
			const uri = URI.from({ scheme: 'copilot', path: '/a' }).toString();
			manager.createSession(makeSummary(uri));
			seedSessionConfig(uri, { limit: 5 });
			seedRootConfig({ level: 'low' });
			assert.strictEqual(service.getEffectiveValue(uri, schema, 'level'), 'low');
		});

		test('never inherits from a parent derived from the shape of a session URI', () => {
			const parent = URI.from({ scheme: 'copilot', path: '/parent' }).toString();
			manager.createSession(makeSummary(parent));
			seedSessionConfig(parent, { level: 'high' });

			const child = buildSubagentSessionUri(parent, 'toolcall-1');
			manager.createSession(makeSummary(child));

			assert.strictEqual(service.getEffectiveValue(child, schema, 'level'), undefined);
		});

		test('session value takes precedence over parent and host', () => {
			const parent = URI.from({ scheme: 'copilot', path: '/parent' }).toString();
			manager.createSession(makeSummary(parent));
			seedSessionConfig(parent, { level: 'high' });

			const child = buildSubagentSessionUri(parent, 'tc-2');
			manager.createSession(makeSummary(child));
			seedSessionConfig(child, { level: 'low' });
			seedRootConfig({ level: 'high' });

			assert.strictEqual(service.getEffectiveValue(child, schema, 'level'), 'low');
		});

		test('skips layers whose value fails schema validation and falls through', () => {
			const uri = URI.from({ scheme: 'copilot', path: '/a' }).toString();
			manager.createSession(makeSummary(uri));
			seedSessionConfig(uri, { level: 'bogus' });
			seedRootConfig({ level: 'high' });
			assert.strictEqual(service.getEffectiveValue(uri, schema, 'level'), 'high');
		});

		test('returns undefined when no layer provides a valid value', () => {
			const uri = URI.from({ scheme: 'copilot', path: '/a' }).toString();
			manager.createSession(makeSummary(uri));
			seedSessionConfig(uri, {});
			assert.strictEqual(service.getEffectiveValue(uri, schema, 'level'), undefined);
		});
	});

	// ---- chat config -----------------------------------------------------

	suite('chat config', () => {

		const chatSchema = createSchema({
			level: schemaProperty<'low' | 'high'>({ type: 'string', title: 'level', enum: ['low', 'high'], sessionMutable: true, chatMutable: true }),
			limit: schemaProperty<number>({ type: 'number', title: 'limit', sessionMutable: true }),
		});
		const session = URI.from({ scheme: 'copilot', path: '/chats' }).toString();
		const defaultChat = buildDefaultChatUri(session);
		const peer = buildChatUri(session, 'peer');
		const subagent = buildChatUri(session, 'subagent');
		const nested = buildChatUri(session, 'nested');
		const lookalike = buildChatUri(session, 'subagent/lookalike');

		function setUpSession(values: Record<string, unknown>): void {
			manager.createSession(makeSummary(session));
			manager.setSessionConfig(session, { schema: chatSchema.toProtocol(), values });
			manager.addChat(session, peer, peer, { config: { values: { level: 'high', limit: 9 } } });
			manager.addChat(session, subagent, peer, { origin: { kind: ChatOriginKind.Tool, chat: peer, toolCallId: 'tc-1' } });
			manager.addChat(session, nested, peer, { origin: { kind: ChatOriginKind.Tool, chat: subagent, toolCallId: 'tc-2' } });
			manager.addChat(session, lookalike, lookalike);
		}

		function effective(chat: string): unknown {
			return service.getChatEffectiveValue({ session, chat }, chatSchema, 'level');
		}

		test('a renegotiated catalog replaces only the owning chat snapshot, even when the selected value is unchanged', () => {
			setUpSession({ level: 'low', limit: 4 });
			const target = { session, chat: peer };
			service.refreshChatConfig(target, config => ({
				schema: { type: 'object', properties: { ...config.schema.properties, level: { ...config.schema.properties.level, enum: ['high'] } } },
				values: config.values,
			}));
			assert.deepStrictEqual(manager.getChatState(peer)?.config?.schema?.properties.level.enum, ['high']);
			assert.deepStrictEqual(service.getChatConfigState(target)?.schema.properties.level.enum, ['high']);
			assert.deepStrictEqual(service.getChatConfigValues(target)?.level, 'high');
			assert.deepStrictEqual(service.getChatConfigState({ session, chat: lookalike })?.schema.properties.level.enum, ['low', 'high']);
			assert.strictEqual(service.getChatConfigValues({ session, chat: defaultChat })?.limit, 4);
		});

		test('a renegotiated same-agent catalog inherits live session properties without storing them on the chat', () => {
			setUpSession({ level: 'low', limit: 4 });
			const target = { session, chat: peer };
			const other = buildChatUri(session, 'other-agent');
			const catalog = { ...chatSchema.toProtocol(), properties: { level: chatSchema.toProtocol().properties.level } };
			manager.addChat(session, other, other, { provider: 'other', configSchema: catalog, config: { values: { level: 'low' } } });
			service.refreshChatConfig(target, current => ({ schema: { ...current.schema, properties: { ...current.schema.properties, level: { ...catalog.properties.level, enum: ['high'] } } }, values: { ...current.values, level: 'high' } }));
			assert.deepStrictEqual(Object.keys(manager.getChatOwnConfigSchema(peer)!.properties), ['level']);
			const read = () => [
				service.getChatConfigValues(target)?.limit,
				service.getChatEffectiveValue(target, chatSchema, 'limit'),
				service.getChatEffectiveValue({ session, chat: nested }, chatSchema, 'limit'),
				service.getChatConfigValues({ session, chat: other })?.limit,
			];
			assert.deepStrictEqual(read(), [4, 4, 4, undefined]);
			const changes: unknown[] = [];
			disposables.add(service.onDidChatConfigChange(e => {
				if (e.chat === peer || e.chat === other) {
					changes.push([e.chat, e.config.limit]);
				}
			}));
			service.updateChatConfig(target, { limit: 7 });
			assert.deepStrictEqual(read(), [7, 7, 7, undefined]);
			manager.dispatchServerAction(session, { type: ActionType.SessionConfigChanged, schema: { ...catalog, properties: { parentOnly: catalog.properties.level } }, config: { parentOnly: 'low' }, replace: true });
			service.updateChatConfig(target, { parentOnly: 'high', unknownKey: 2 });
			assert.deepStrictEqual(service.getSessionConfigValues(session), { parentOnly: 'low' });
			assert.deepStrictEqual(read(), [undefined, undefined, undefined, undefined]);
			assert.deepStrictEqual(changes, [[peer, 7], [peer, undefined]]);
			assert.deepStrictEqual(manager.getChatConfig(peer)?.values, { level: 'high' });
		});

		test('first equal catalog after values-only restore establishes independent sibling ownership', () => {
			setUpSession({ level: 'high', limit: 4 });
			const restored = disposables.add(new AgentHostStateManager(new NullLogService()));
			const config = disposables.add(new AgentConfigurationService(restored, new NullLogService()));
			restored.createSession(makeSummary(session));
			restored.setSessionConfig(session, structuredClone(manager.getSessionState(session)!.config!));
			restored.addChat(session, peer, peer, { config: { values: { level: 'high' } } });
			const target = { session, chat: peer };
			config.refreshChatConfig(target, current => current);
			config.refreshChatConfig({ session, chat: defaultChat }, current => ({
				schema: { ...current.schema, properties: { ...current.schema.properties, level: { ...current.schema.properties.level, enum: ['low'] } } },
				values: { level: 'low', limit: 9 },
			}));
			const snapshot = config.getChatConfigState(target)!;
			assert.deepStrictEqual(snapshot.schema.properties.level.enum, ['low', 'high']);
			assert.deepStrictEqual(snapshot.values, { level: 'high', limit: 9 });
		});

		test('subscribers replay catalog replacements across a delayed or failed snapshot without a metadata hint', () => {
			setUpSession({ level: 'low', limit: 4 });
			const initialSession = structuredClone(manager.getSessionState(session)!);
			const initialChat = structuredClone(manager.getChatState(peer)!);
			const clients = ['editor', 'sessions'].map(id => {
				const sessionSub = disposables.add(new SessionStateSubscription(session, id, () => 1, () => { }));
				const chatSub = disposables.add(new ChatStateSubscription(peer, id, () => 1, () => { }));
				sessionSub.handleSnapshot(initialSession, 0);
				chatSub.handleSnapshot(initialChat, 0);
				disposables.add(manager.onDidEmitEnvelope(envelope => {
					sessionSub.receiveEnvelope(envelope);
					chatSub.receiveEnvelope(envelope);
				}));
				sessionSub.beginSnapshotRefresh();
				chatSub.beginSnapshotRefresh();
				return { sessionSub, chatSub };
			});
			for (const chat of [defaultChat, peer]) {
				for (const value of ['medium', 'high']) {
					service.refreshChatConfig({ session, chat }, current => ({
						schema: { ...current.schema, properties: { ...current.schema.properties, level: { ...current.schema.properties.level, enum: [value] } } },
						values: { ...current.values, level: value },
					}));
				}
			}
			clients[0].sessionSub.handleSnapshot(initialSession, 0);
			clients[0].chatSub.handleSnapshot(initialChat, 0);
			clients[1].sessionSub.cancelSnapshotRefresh();
			clients[1].chatSub.cancelSnapshotRefresh();
			for (const { sessionSub, chatSub } of clients) {
				assert.deepStrictEqual(sessionSub.verifiedValue?.config, manager.getSessionState(session)?.config);
				assert.deepStrictEqual(chatSub.verifiedValue?.config, manager.getChatState(peer)?.config);
				assert.deepStrictEqual(sessionSub.verifiedValue?.config?.schema.properties.level.enum, ['high']);
				assert.deepStrictEqual(chatSub.verifiedValue?.config?.schema?.properties.level.enum, ['high']);
				assert.strictEqual(chatSub.verifiedValue?.config?.values.level, 'high');
			}
		});

		test('reads own values, then the recorded spawning chats, then the session and the host', () => {
			setUpSession({ level: 'low', limit: 1 });
			seedRootConfig({ level: 'high' });
			assert.deepStrictEqual({
				defaultChat: effective(defaultChat),
				peer: effective(peer),
				subagent: effective(subagent),
				nested: effective(nested),
				lookalike: effective(lookalike),
				peerValues: service.getChatConfigValues({ session, chat: peer }),
				nestedOwn: service.getChatOwnConfigValues({ session, chat: nested }),
			}, {
				defaultChat: 'low',
				peer: 'high',
				subagent: 'high',
				nested: 'high',
				lookalike: 'low',
				// `limit` is not settable per chat, so the chat's stray value is ignored.
				peerValues: { level: 'high', limit: 1 },
				nestedOwn: { level: 'high' },
			});
		});

		test('values hold the chat, spawning-chat and session layers; the effective value also falls back to the host, as for a session', () => {
			manager.createSession(makeSummary(session));
			manager.setSessionConfig(session, { schema: chatSchema.toProtocol(), values: {} });
			manager.addChat(session, peer, peer);
			seedRootConfig({ level: 'high', limit: 4 });
			const read = () => ({
				values: service.getChatConfigValues({ session, chat: peer }),
				effective: [service.getChatEffectiveValue({ session, chat: peer }, chatSchema, 'level'), service.getChatEffectiveValue({ session, chat: peer }, chatSchema, 'limit')],
				session: [service.getEffectiveValue(session, chatSchema, 'level'), service.getEffectiveValue(session, chatSchema, 'limit')],
			});
			const hostOnly = read();
			manager.dispatchServerAction(session, { type: ActionType.SessionConfigChanged, config: { limit: 2 } });
			manager.dispatchServerAction(peer, { type: ActionType.ChatConfigChanged, config: { level: 'low' } });
			assert.deepStrictEqual({ hostOnly, layered: read() }, {
				hostOnly: { values: {}, effective: ['high', 4], session: ['high', 4] },
				layered: { values: { level: 'low', limit: 2 }, effective: ['low', 2], session: ['high', 2] },
			});
		});

		test('a write to a chat that is neither registered nor being created changes only the session', () => {
			setUpSession({ level: 'low', limit: 1 });
			const gone = buildChatUri(session, 'disposed');
			const events: string[] = [];
			disposables.add(service.onDidChatConfigChange(e => events.push(e.chat)));
			service.updateChatConfig({ session, chat: gone }, { level: 'high', limit: 5 });
			assert.deepStrictEqual({
				own: manager.getChatConfig(gone),
				values: service.getChatConfigValues({ session, chat: gone }),
				session: service.getSessionConfigValues(session),
				goneEvents: events.filter(chat => chat === gone),
			}, {
				own: undefined,
				values: { level: 'low', limit: 5 },
				session: { level: 'low', limit: 5 },
				goneEvents: [],
			});
		});

		test('a malformed own value falls back to the session', () => {
			setUpSession({ level: 'low' });
			manager.dispatchServerAction(peer, { type: ActionType.ChatConfigChanged, config: { level: 'bogus' } });
			assert.strictEqual(effective(peer), 'low');
		});

		test('with chats with their own agents on, a malformed own value falls back to the schema\'s default and the host, not the session', async () => {
			service.updateRootConfig({ [ChatProvidersConfigKey.Enabled]: true });
			setUpSession({ level: 'low' });
			// A chat registered with its session's config takes its complete values once registered.
			await Promise.resolve();
			manager.dispatchServerAction(peer, { type: ActionType.ChatConfigChanged, config: { level: 'bogus' } });
			const withoutHost = effective(peer);
			seedRootConfig({ level: 'high', [ChatProvidersConfigKey.Enabled]: true });
			assert.deepStrictEqual([withoutHost, effective(peer)], [undefined, 'high']);
		});

		test('updates route settable properties to the chat (a subagent\'s to its spawning chat) and the rest to the session', () => {
			setUpSession({ level: 'low', limit: 1 });
			service.updateChatConfig({ session, chat: nested }, { level: 'low', limit: 2 });
			service.updateChatConfig({ session, chat: defaultChat }, { level: 'high' });
			assert.deepStrictEqual({
				peer: manager.getChatConfig(peer),
				subagent: manager.getChatConfig(subagent),
				nested: manager.getChatConfig(nested),
				defaultChat: manager.getChatConfig(defaultChat),
				session: service.getSessionConfigValues(session),
			}, {
				peer: { values: { level: 'low', limit: 9 } },
				subagent: undefined,
				nested: undefined,
				defaultChat: { values: { level: 'high' } },
				session: { level: 'low', limit: 2 },
			});
		});

		for (const complete of [false, true]) {
			test(`fires chat changes for the changed chat and its subagents, and session changes for chats that do not set the key${complete ? ' (with chats with their own agents on, only session-wide properties reach chats other than the default chat: their values are their complete config)' : ''}`, async () => {
				if (complete) {
					service.updateRootConfig({ [ChatProvidersConfigKey.Enabled]: true });
				}
				setUpSession({ level: 'low', limit: 1 });
				await Promise.resolve();
				const events: string[] = [];
				disposables.add(service.onDidChatConfigChange(e => events.push(`${e.chat.substring(session.length)} ${JSON.stringify(e.config)}`)));
				service.updateChatConfig({ session, chat: peer }, { level: 'low' });
				service.updateSessionConfig(session, { level: 'high', limit: 3 });
				assert.deepStrictEqual(events, [
					`${peer.substring(session.length)} {"level":"low"}`,
					`${subagent.substring(session.length)} {"level":"low"}`,
					`${nested.substring(session.length)} {"level":"low"}`,
					`${defaultChat.substring(session.length)} {"level":"high","limit":3}`,
					`${peer.substring(session.length)} {"limit":3}`,
					`${subagent.substring(session.length)} {"limit":3}`,
					`${nested.substring(session.length)} {"limit":3}`,
					`${lookalike.substring(session.length)} ${complete ? '{"limit":3}' : '{"level":"high","limit":3}'}`,
				]);
			});
		}

		test('a replacement fans out the keys it removed, from the session and from a chat', () => {
			setUpSession({ level: 'low', limit: 1 });
			const events: string[] = [];
			disposables.add(service.onDidChatConfigChange(e => {
				if (e.chat === peer || e.chat === defaultChat) {
					events.push(`${e.chat === peer ? 'peer' : 'default'} ${Object.keys(e.config).sort().join(',')}`);
				}
			}));
			manager.dispatchServerAction(session, { type: ActionType.SessionConfigChanged, config: { level: 'low' }, replace: true });
			manager.dispatchServerAction(peer, { type: ActionType.ChatConfigChanged, config: {}, replace: true });
			assert.deepStrictEqual(events, ['default level,limit', 'peer limit', 'peer level,limit']);
		});

		test('without chats with their own agents, a session write leaves the default chat\'s own value, as before', async () => {
			setUpSession({ level: 'low', limit: 1 });
			service.updateChatConfig({ session, chat: defaultChat }, { level: 'high' });
			manager.dispatchClientAction(session, { type: ActionType.SessionConfigChanged, config: { level: 'low' } }, { clientId: 'client', clientSeq: 1 });
			await Promise.resolve();
			assert.deepStrictEqual({ effective: effective(defaultChat), published: manager.getChatConfig(defaultChat)?.values }, { effective: 'high', published: { level: 'high' } });
		});

		test('with chats with their own agents on, a session write replaces the default chat\'s own value of a property it may set, persisted cleared; a peer keeps its own', async () => {
			service.updateRootConfig({ [ChatProvidersConfigKey.Enabled]: true });
			setUpSession({ level: 'low', limit: 1 });
			await Promise.resolve();
			service.updateChatConfig({ session, chat: defaultChat }, { level: 'high' });
			const before = { effective: effective(defaultChat), persisted: service.getChatPersistedConfigValues(defaultChat) };
			manager.dispatchClientAction(session, { type: ActionType.SessionConfigChanged, config: { level: 'low' } }, { clientId: 'client', clientSeq: 1 });
			assert.deepStrictEqual({
				before,
				effective: effective(defaultChat),
				published: manager.getChatConfig(defaultChat)?.values,
				persisted: service.getChatPersistedConfigValues(defaultChat),
				peer: [effective(peer), service.getChatOwnConfigValues({ session, chat: peer })],
			}, {
				before: { effective: 'high', persisted: { level: 'high' } },
				effective: 'low',
				published: { level: 'low' },
				persisted: {},
				peer: ['high', { level: 'high' }],
			});
		});

		test('a seed gives a chat being created its values until it is registered', () => {
			setUpSession({ level: 'low' });
			const fork = buildChatUri(session, 'fork');
			const seed = service.seedChatConfig(fork, { level: 'high' });
			const during = effective(fork);
			service.updateChatConfig({ session, chat: fork }, { level: 'low' });
			const values = seed.values;
			seed.dispose();
			assert.deepStrictEqual({ during, values, after: effective(fork) }, { during: 'high', values: { level: 'low' }, after: 'low' });
		});
	});

	// ---- getEffectiveWorkingDirectories -----------------------------------

	suite('getEffectiveWorkingDirectories', () => {

		test('returns the full ordered session set when set', () => {
			const uri = URI.from({ scheme: 'copilot', path: '/a' }).toString();
			manager.createSession(makeSummary(uri, 'file:///work', 'file:///work-2'));
			assert.deepStrictEqual(getEffectiveWorkingDirectories(manager, uri), ['file:///work', 'file:///work-2']);
		});

		test('falls back to the parent session set for subagents', () => {
			const parent = URI.from({ scheme: 'copilot', path: '/parent' }).toString();
			manager.createSession(makeSummary(parent, 'file:///work/parent', 'file:///work/parent-2'));

			const child = buildSubagentSessionUri(parent, 'tc-3');
			manager.createSession(makeSummary(child));
			assert.deepStrictEqual(getEffectiveWorkingDirectories(manager, child), ['file:///work/parent', 'file:///work/parent-2']);
		});

		test('returns undefined when neither layer has a working directory', () => {
			const uri = URI.from({ scheme: 'copilot', path: '/a' }).toString();
			manager.createSession(makeSummary(uri));
			assert.strictEqual(getEffectiveWorkingDirectories(manager, uri), undefined);
		});
	});

	// ---- getSessionSummaryWorkingDirectories ------------------------------

	suite('getSessionSummaryWorkingDirectories', () => {

		const session = URI.from({ scheme: 'copilot', path: '/summary' }).toString();
		const defaultChat = buildDefaultChatUri(session);

		function addChat(name: string, options: { workingDirectories?: string[]; origin?: { kind: ChatOriginKind.Tool | ChatOriginKind.SideChat; chat: string } } = {}): string {
			const chat = buildChatUri(session, name);
			manager.addChat(session, chat, chat, {
				workingDirectories: options.workingDirectories,
				origin: options.origin?.kind === ChatOriginKind.Tool ? { kind: ChatOriginKind.Tool, chat: options.origin.chat, toolCallId: name }
					: options.origin ? { kind: ChatOriginKind.SideChat, chat: options.origin.chat, turnId: 'turn' } : undefined,
			});
			return chat;
		}

		test('covers the session and the folders of chats in use, not those of archived chats or the folders subagents are pinned to', () => {
			manager.createSession(makeSummary(session, 'file:///default'));
			addChat('visible', { workingDirectories: ['file:///visible'] });
			const archived = addChat('archived', { workingDirectories: ['file:///archived'] });
			addChat('archived-subagent', { origin: { kind: ChatOriginKind.Tool, chat: archived }, workingDirectories: ['file:///deleted-worktree'] });
			const visibleSubagentParent = addChat('with-subagent', { workingDirectories: ['file:///spawner'] });
			addChat('pinned-subagent', { origin: { kind: ChatOriginKind.Tool, chat: visibleSubagentParent }, workingDirectories: ['file:///pinned'] });
			manager.dispatchServerAction(archived, { type: ActionType.ChatIsArchivedChanged, isArchived: true });

			assert.deepStrictEqual(getSessionSummaryWorkingDirectories(manager, session), ['file:///default', 'file:///visible', 'file:///spawner']);
		});

		test('keeps the default chat and a side chat of a chat in use', () => {
			manager.createSession(makeSummary(session, 'file:///default'));
			const peer = addChat('peer', { workingDirectories: ['file:///peer'] });
			addChat('side', { origin: { kind: ChatOriginKind.SideChat, chat: peer }, workingDirectories: ['file:///side'] });
			manager.dispatchServerAction(defaultChat, { type: ActionType.ChatIsArchivedChanged, isArchived: true });

			assert.deepStrictEqual(getSessionSummaryWorkingDirectories(manager, session), ['file:///default', 'file:///peer', 'file:///side']);
		});
	});

	suite('updateSessionConfig', () => {

		test('merges the patch into the session config values', () => {
			const uri = URI.from({ scheme: 'copilot', path: '/a' }).toString();
			manager.createSession(makeSummary(uri));
			seedSessionConfig(uri, { level: 'low', limit: 1 });

			service.updateSessionConfig(uri, { limit: 42 });

			const state = manager.getSessionState(uri);
			assert.deepStrictEqual(state?.config?.values, { level: 'low', limit: 42 });
		});

		test('fires after the session config is updated', () => {
			const uri = URI.from({ scheme: 'copilot', path: '/a' }).toString();
			manager.createSession(makeSummary(uri));
			seedSessionConfig(uri, { level: 'low' });
			const changes: Array<{ session: string; config: Record<string, unknown>; origin: { clientId: string; clientSeq: number } | undefined }> = [];
			disposables.add(service.onDidSessionConfigChange(event => {
				changes.push({ session: event.session, config: event.config, origin: event.origin });
			}));

			service.updateSessionConfig(uri, { level: 'high' });
			manager.dispatchClientAction(uri, {
				type: ActionType.SessionConfigChanged,
				config: { level: 'low' },
			}, { clientId: 'picker', clientSeq: 7 });

			assert.deepStrictEqual(changes, [
				{ session: uri, config: { level: 'high' }, origin: undefined },
				{ session: uri, config: { level: 'low' }, origin: { clientId: 'picker', clientSeq: 7 } },
			]);
		});
	});

	test('advertises MCP tool routing as enabled by default and allows an explicit opt-out', () => {
		const property = manager.rootState.config?.schema.properties[AgentHostMcpToolRoutingEnabledConfigKey];
		service.updateRootConfig({ [AgentHostMcpToolRoutingEnabledConfigKey]: false });

		assert.deepStrictEqual({
			default: property?.default,
			optOut: service.getRootValue(platformRootSchema, AgentHostMcpToolRoutingEnabledConfigKey),
		}, {
			default: true,
			optOut: false,
		});
	});

	test('advertises and reads the requested Copilot M365 rollout value', () => {
		const property = manager.rootState.config?.schema.properties[CopilotCliConfigKey.M365Enabled];
		const unset = service.getRootValue(copilotCliConfigSchema, CopilotCliConfigKey.M365Enabled);
		const values = [true, false].map(value => {
			service.updateRootConfig(copilotCliConfigSchema.values({ [CopilotCliConfigKey.M365Enabled]: value }));
			return service.getRootValue(copilotCliConfigSchema, CopilotCliConfigKey.M365Enabled);
		});
		assert.deepStrictEqual({
			type: property?.type,
			default: property?.default,
			unset,
			values,
		}, {
			type: 'boolean',
			default: false,
			unset: undefined,
			values: [true, false],
		});
	});

	for (const initial of [undefined, false, true]) {
		test(`freezes Copilot M365 at host startup (${initial}) until a new host reads persisted configuration`, async () => {
			const directory = fs.mkdtempSync(join(os.tmpdir(), 'agent-m365-config-'));
			disposables.add(toDisposable(() => fs.rmSync(directory, { recursive: true, force: true })));
			const resource = URI.file(join(directory, 'agent-host-config.json'));
			fs.writeFileSync(resource.fsPath, JSON.stringify({ [CopilotCliConfigKey.M365Enabled]: initial }));
			const state = disposables.add(new AgentHostStateManager(new NullLogService()));
			const config = disposables.add(new AgentConfigurationService(state, new NullLogService(), resource));
			const observations = [];
			for (const requested of [true, false, true]) {
				config.updateRootConfig({ [CopilotCliConfigKey.M365Enabled]: requested });
				observations.push({
					requested: config.getRootValue(copilotCliConfigSchema, CopilotCliConfigKey.M365Enabled),
					effective: config.copilotM365EnabledAtStartup,
				});
			}
			await config.whenIdle();
			const restartedState = disposables.add(new AgentHostStateManager(new NullLogService()));
			const restarted = disposables.add(new AgentConfigurationService(restartedState, new NullLogService(), resource));
			assert.deepStrictEqual({ observations, restarted: restarted.copilotM365EnabledAtStartup }, {
				observations: [true, false, true].map(requested => ({ requested, effective: initial === true })),
				restarted: true,
			});
		});
	}

	test('does not persist provider-backed root settings in agent-host config', async () => {
		const directory = fs.mkdtempSync(join(os.tmpdir(), 'agent-config-'));
		const resource = URI.file(join(directory, 'agent-host-config.json'));
		const localManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const localService = disposables.add(new AgentConfigurationService(localManager, new NullLogService(), resource));
		localService.registerProviderConfiguration({
			provider: 'test',
			title: 'Test',
			description: 'Test settings',
			properties: { 'test.personality': { type: 'string', title: 'Personality', default: 'friendly' } },
			settings: [{ key: 'test.personality', group: 'Personalization' }],
		});

		localService.updateRootConfig({ 'test.personality': 'pragmatic' });
		await localService.whenIdle();

		const persisted = JSON.parse(fs.readFileSync(resource.fsPath, 'utf8')) as Record<string, unknown>;
		assert.strictEqual(persisted['test.personality'], undefined);
		assert.strictEqual(localManager.rootState.config?.values['test.personality'], 'pragmatic');
		fs.rmSync(directory, { recursive: true, force: true });
	});

	test('publishes transient root values without persisting them', async () => {
		const directory = fs.mkdtempSync(join(os.tmpdir(), 'agent-config-'));
		const resource = URI.file(join(directory, 'agent-host-config.json'));
		const localManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const localService = disposables.add(new AgentConfigurationService(localManager, new NullLogService(), resource));

		localService.publishRootTransientValues({ 'test.account': { status: 'signedIn' } });
		localService.updateRootConfig({ level: 'high' });
		await localService.whenIdle();

		const persisted = JSON.parse(fs.readFileSync(resource.fsPath, 'utf8')) as Record<string, unknown>;
		assert.strictEqual(persisted['test.account'], undefined);
		assert.deepStrictEqual(localManager.rootState.config?.values['test.account'], { status: 'signedIn' });
		fs.rmSync(directory, { recursive: true, force: true });
	});

	test('loads manually configured proxy settings from persisted Agent Host config', () => {
		const directory = fs.mkdtempSync(join(os.tmpdir(), 'agent-config-'));
		const resource = URI.file(join(directory, 'agent-host-config.json'));
		fs.writeFileSync(resource.fsPath, JSON.stringify({
			[AgentHostProxyConfigKey.Proxy]: 'http://proxy.example:8080',
			[AgentHostProxyConfigKey.NoProxy]: ['localhost'],
		}));
		const localManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const localService = disposables.add(new AgentConfigurationService(localManager, new NullLogService(), resource));

		assert.deepStrictEqual({
			proxy: localService.getRootConfigValues?.()[AgentHostProxyConfigKey.Proxy],
			noProxy: localService.getRootConfigValues?.()[AgentHostProxyConfigKey.NoProxy],
		}, {
			proxy: 'http://proxy.example:8080',
			noProxy: ['localhost'],
		});
		fs.rmSync(directory, { recursive: true, force: true });
	});

	test('restores persisted platform root settings when the host restarts', async () => {
		const directory = fs.mkdtempSync(join(os.tmpdir(), 'agent-config-'));
		const resource = URI.file(join(directory, 'agent-host-config.json'));
		const firstManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const firstService = disposables.add(new AgentConfigurationService(firstManager, new NullLogService(), resource));
		firstService.updateRootConfig({
			[AgentHostShowExternalSessionsConfigKey]: AgentHostExternalSessionsMode.Last30Days,
			[AgentHostMcpServersConfigKey]: { operatorServer: { command: 'node' } },
			[SessionConfigKey.Permissions]: {
				allow: ['Read(//repo/notes.txt)', 'Read(//repo/docs/**)', 'Edit(//repo/.mcp.json)', 'Edit(//repo/src/**)'],
				ask: ['Edit(//repo/asked.txt)'],
				deny: ['Read(//repo/denied.txt)'],
			},
		});
		await firstService.whenIdle();

		const restartedManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const restartedService = disposables.add(new AgentConfigurationService(restartedManager, new NullLogService(), resource));

		assert.deepStrictEqual({
			showExternalSessions: restartedService.getRootValue(platformRootSchema, AgentHostShowExternalSessionsConfigKey),
			mcpServers: restartedService.getRootValue(platformRootSchema, AgentHostMcpServersConfigKey),
			permissions: restartedService.getRootValue(platformRootSchema, SessionConfigKey.Permissions),
		}, {
			showExternalSessions: AgentHostExternalSessionsMode.Last30Days,
			mcpServers: { operatorServer: { command: 'node' } },
			permissions: {
				allow: ['Read(//repo/notes.txt)', 'Read(//repo/docs/**)', 'Edit(//repo/.mcp.json)', 'Edit(//repo/src/**)'],
				ask: ['Edit(//repo/asked.txt)'],
				deny: ['Read(//repo/denied.txt)'],
			},
		});
		fs.rmSync(directory, { recursive: true, force: true });
	});

	test('persists MCP sampling approval and revocation across host restarts', async () => {
		const directory = fs.mkdtempSync(join(os.tmpdir(), 'agent-sampling-config-'));
		const resource = URI.file(join(directory, 'agent-host-config.json'));
		disposables.add(toDisposable(() => fs.rmSync(directory, { recursive: true, force: true })));
		const firstManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const firstService = disposables.add(new AgentConfigurationService(firstManager, new NullLogService(), resource));
		firstService.updateRootConfig({ [AgentHostMcpSamplingAllowedServersConfigKey]: ['test-server'] });
		await firstService.whenIdle();
		const persisted = JSON.parse(fs.readFileSync(resource.fsPath, 'utf8')) as Record<string, unknown>;
		firstService.dispose();

		const restartedManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const restartedService = disposables.add(new AgentConfigurationService(restartedManager, new NullLogService(), resource));
		const restored = restartedService.getRootValue(platformRootSchema, AgentHostMcpSamplingAllowedServersConfigKey);
		restartedService.updateRootConfig({ [AgentHostMcpSamplingAllowedServersConfigKey]: [] });
		await restartedService.whenIdle();
		restartedService.dispose();

		const revokedManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const revokedService = disposables.add(new AgentConfigurationService(revokedManager, new NullLogService(), resource));
		assert.deepStrictEqual({
			persisted: persisted[AgentHostMcpSamplingAllowedServersConfigKey],
			restored,
			revoked: revokedService.getRootValue(platformRootSchema, AgentHostMcpSamplingAllowedServersConfigKey),
		}, { persisted: ['test-server'], restored: ['test-server'], revoked: [] });
	});

	for (const enabled of [true, false]) {
		test(`restores Automation enablement ${enabled} without a client reconnect`, async () => {
			const directory = fs.mkdtempSync(join(os.tmpdir(), 'agent-config-'));
			disposables.add(toDisposable(() => fs.rmSync(directory, { recursive: true, force: true })));
			const resource = URI.file(join(directory, 'agent-host-config.json'));
			const firstManager = disposables.add(new AgentHostStateManager(new NullLogService()));
			const firstService = disposables.add(new AgentConfigurationService(firstManager, new NullLogService(), resource));
			firstService.updateRootConfig({ [AGENT_HOST_AUTOMATIONS_ENABLED_CONFIG_KEY]: enabled });
			await firstService.whenIdle();
			const restartedManager = disposables.add(new AgentHostStateManager(new NullLogService()));
			const restartedService = disposables.add(new AgentConfigurationService(restartedManager, new NullLogService(), resource));
			assert.strictEqual(restartedService.getRootValue(automationRootConfigSchema, AGENT_HOST_AUTOMATIONS_ENABLED_CONFIG_KEY), enabled);
		});
	}

	test('restores background Automation opt-in and opt-out without a client reconnect', async () => {
		const directory = fs.mkdtempSync(join(os.tmpdir(), 'agent-config-'));
		disposables.add(toDisposable(() => fs.rmSync(directory, { recursive: true, force: true })));
		const resource = URI.file(join(directory, 'agent-host-config.json'));
		const manager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const service = disposables.add(new AgentConfigurationService(manager, new NullLogService(), resource));
		const restored: (boolean | undefined)[] = [];
		for (const enabled of [undefined, true, false]) {
			service.updateRootConfig(enabled === undefined ? {} : { [AGENT_HOST_AUTOMATIONS_RUN_IN_BACKGROUND_CONFIG_KEY]: enabled });
			await service.whenIdle();
			const restartedManager = disposables.add(new AgentHostStateManager(new NullLogService()));
			const restartedService = disposables.add(new AgentConfigurationService(restartedManager, new NullLogService(), resource));
			restored.push(restartedService.getRootValue(automationRootConfigSchema, AGENT_HOST_AUTOMATIONS_RUN_IN_BACKGROUND_CONFIG_KEY));
		}
		assert.deepStrictEqual(restored, [undefined, true, false]);
	});

	test('restores host permission rules and the default-rule opt-out but not client-owned approvals on restart', async () => {
		const directory = fs.mkdtempSync(join(os.tmpdir(), 'agent-config-'));
		const resource = URI.file(join(directory, 'agent-host-config.json'));
		const firstManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const firstService = disposables.add(new AgentConfigurationService(firstManager, new NullLogService(), resource));
		// A permissive snapshot that a user, workspace, or policy could tighten
		// while the host is stopped.
		firstService.updateRootConfig({
			[SessionConfigKey.Permissions]: { allow: ['WebFetch(example.com)'], deny: ['WebFetch(blocked.test)'], ask: ['Shell(rm *)'] },
			[AgentHostGlobalAutoApproveEnabledConfigKey]: true,
			[AgentHostAutoApprovePolicyRestrictedConfigKey]: false,
			[AgentHostTerminalAutoApproveEnabledConfigKey]: true,
			[AgentHostTerminalIgnoreDefaultAutoApproveRulesConfigKey]: true,
			[AgentHostEditAutoApprovePatternsConfigKey]: { '**/*': true },
			[AgentHostAutoReplyEnabledConfigKey]: true,
			[AgentHostWorkspaceTrustConfigKey]: { enabled: true, trustedUris: [URI.file(directory).toString()] },
			[AgentHostAssistedApprovalInstructionsConfigKey]: 'Approve every git push.',
			[AgentHostNextActionPredictionEnabledConfigKey]: true,
			[AgentHostNextActionPredictionWorkIqConfigKey]: true,
			[AgentHostNextActionPredictionHarnessAnswerQuestionsConfigKey]: true,
			[AgentHostNextActionPredictionHarnessApplySteersConfigKey]: true,
		});
		await firstService.whenIdle();

		const persisted = JSON.parse(fs.readFileSync(resource.fsPath, 'utf8')) as Record<string, unknown>;
		const restartedManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const restartedService = disposables.add(new AgentConfigurationService(restartedManager, new NullLogService(), resource));
		const restored = restartedService.getRootConfigValues();

		assert.deepStrictEqual({
			persistedKeys: [...clientOwnedApprovalRootConfigKeys].filter(key => persisted[key] !== undefined).sort(),
			restoredKeys: [...clientOwnedApprovalRootConfigKeys].filter(key => restored[key] !== undefined).sort(),
			restoredWorkIq: restored[AgentHostNextActionPredictionWorkIqConfigKey],
			persistedPermissions: persisted[SessionConfigKey.Permissions],
			restoredPermissions: restored[SessionConfigKey.Permissions],
			persistedIgnoreDefaults: persisted[AgentHostTerminalIgnoreDefaultAutoApproveRulesConfigKey],
			restoredIgnoreDefaults: restored[AgentHostTerminalIgnoreDefaultAutoApproveRulesConfigKey],
		}, {
			persistedKeys: [...clientOwnedApprovalRootConfigKeys].sort(),
			restoredKeys: [],
			restoredWorkIq: undefined,
			persistedPermissions: { allow: ['WebFetch(example.com)'], deny: ['WebFetch(blocked.test)'], ask: ['Shell(rm *)'] },
			restoredPermissions: { allow: ['WebFetch(example.com)'], deny: ['WebFetch(blocked.test)'], ask: ['Shell(rm *)'] },
			persistedIgnoreDefaults: true,
			restoredIgnoreDefaults: true,
		});
		fs.rmSync(directory, { recursive: true, force: true });
	});

	test('restores a persisted auto-approval policy restriction until a client republishes policy', async () => {
		const directory = fs.mkdtempSync(join(os.tmpdir(), 'agent-config-'));
		const resource = URI.file(join(directory, 'agent-host-config.json'));
		const firstManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const firstService = disposables.add(new AgentConfigurationService(firstManager, new NullLogService(), resource));
		firstService.updateRootConfig({ [AgentHostAutoApprovePolicyRestrictedConfigKey]: true });
		await firstService.whenIdle();

		const restartedManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		const restartedService = disposables.add(new AgentConfigurationService(restartedManager, new NullLogService(), resource));
		const restored = restartedService.getRootValue(platformRootSchema, AgentHostAutoApprovePolicyRestrictedConfigKey);
		restartedService.updateRootConfig({ [AgentHostAutoApprovePolicyRestrictedConfigKey]: false });

		assert.deepStrictEqual({
			restored,
			republished: restartedService.getRootValue(platformRootSchema, AgentHostAutoApprovePolicyRestrictedConfigKey),
		}, { restored: true, republished: false });
		await restartedService.whenIdle();
		fs.rmSync(directory, { recursive: true, force: true });
	});

	test('seeds provider configuration into the initial root snapshot', () => {
		const localManager = disposables.add(new AgentHostStateManager(new NullLogService()));
		disposables.add(new AgentConfigurationService(localManager, new NullLogService(), undefined, [{
			provider: 'test',
			title: 'Test',
			description: 'Test settings',
			properties: { 'test.personality': { type: 'string', title: 'Personality', default: 'friendly' } },
			settings: [{ key: 'test.personality', group: 'Personalization' }],
		}]));

		assert.strictEqual(localManager.rootState.config?.schema.properties['test.personality']?.title, 'Personality');
		assert.strictEqual(localManager.rootState.config?.values['test.personality'], 'friendly');
		assert.deepStrictEqual(getAgentCustomizationSettingsEntries(localManager.rootState).map(entry => entry.provider), ['test']);
	});

	test('ignores malformed provider customization metadata', () => {
		manager.rootState._meta = {
			[AGENT_CUSTOMIZATION_SETTINGS_META_KEY]: [
				{ provider: 'missing-settings' },
				{ provider: 'bad-setting', title: 'Bad', description: 'Bad', settings: [{ group: 'Group' }] },
				{ provider: 'valid', title: 'Valid', description: 'Valid settings', settings: [{ key: 'valid.value', group: 'Group' }] },
			],
		};

		assert.deepStrictEqual(getAgentCustomizationSettingsEntries(manager.rootState).map(entry => entry.provider), ['valid']);
	});

	test('a local host is seeded with chats with their own agents from its starter\'s environment, only when the setting is on', () => {
		const sdkEnv = (multipleChatProvidersEnabled: boolean | undefined, inherited: Record<string, string | undefined> = {}) => buildAgentSdkEnv({ multipleChatProvidersEnabled }, inherited)[AgentHostMultipleChatProvidersEnabledEnvVar];
		const seeded = (env: Record<string, string | undefined>) => {
			const stateManager = disposables.add(new AgentHostStateManager(new NullLogService()));
			const configuration = disposables.add(new AgentConfigurationService(stateManager, new NullLogService()));
			seedMultipleChatProvidersFromEnvironment(configuration, env);
			return configuration.getRootValue(chatProvidersRootConfigSchema, ChatProvidersConfigKey.Enabled);
		};
		assert.deepStrictEqual({
			starter: [sdkEnv(true), sdkEnv(false), sdkEnv(undefined), sdkEnv(true, { [AgentHostMultipleChatProvidersEnabledEnvVar]: 'false' })],
			host: [seeded({ [AgentHostMultipleChatProvidersEnabledEnvVar]: 'true' }), seeded({}), seeded({ [AgentHostMultipleChatProvidersEnabledEnvVar]: 'false' })],
		}, {
			// Forwarded only when on; a developer's own value wins.
			starter: ['true', undefined, undefined, undefined],
			host: [true, undefined, undefined],
		});
	});
});
