/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { observableValue } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IAgentConnection } from '../../../../../platform/agentHost/common/agentService.js';
import { AgentHostNativeImplementationMetaKey } from '../../../../../platform/agentHost/common/meta/agentHostSessionUrisMeta.js';
import { IAgentSubscription } from '../../../../../platform/agentHost/common/state/agentSubscription.js';
import { type InitializeResult } from '../../../../../platform/agentHost/common/state/protocol/commands.js';
import { ActionType, type ActionEnvelope, type SessionCustomizationToggledAction } from '../../../../../platform/agentHost/common/state/sessionActions.js';
import { CustomizationEnablementKind, CustomizationType, McpServerStatus, type McpServerCustomization, type RootState } from '../../../../../platform/agentHost/common/state/protocol/state.js';
import { PROTOCOL_VERSION } from '../../../../../platform/agentHost/common/state/protocol/version/registry.js';
import { agentHostConnectionKinds } from '../../../../../platform/agentHost/test/common/testAgentHostResourceUriMappers.js';
import { buildMutableConfigSchema, setSessionMcpServerEnabled } from '../../common/agentHostSessionsProvider.js';
import { ChatInteractivity, effectiveChatInteractivity } from '../../../../services/sessions/common/session.js';

suite('setSessionMcpServerEnabled', () => {
	ensureNoDisposablesAreLeakedInTestSuite();
	const session = URI.parse('vendor-session://tenant/opaque?revision=1');
	const server: McpServerCustomization = {
		type: CustomizationType.McpServer, id: 'opaque MCP target', uri: 'vendor-definition:/server', name: 'server',
		state: { kind: McpServerStatus.Stopped },
		enablement: [
			{ kind: CustomizationEnablementKind.Workspace, uri: 'file:///workspace', enabled: true },
			{ kind: CustomizationEnablementKind.Global, enabled: false },
		],
	};

	test('sends only scoped intent and waits for host acceptance without falling back after rejection', async () => {
		const confirmation = new DeferredPromise<void>();
		const calls: { session: string; id: string; enabled: boolean }[] = [];
		const connection = upcastPartial<IAgentConnection>({
			setSessionMcpServerEnabled: async (resource, id, enabled) => {
				calls.push({ session: resource.toString(), id, enabled });
				await confirmation.p;
			},
			dispatchConfirmed: () => assert.fail('A scoped failure must not become a full replacement'),
		});
		let settled = false;
		const pending = setSessionMcpServerEnabled(connection, session, server, false).finally(() => { settled = true; });
		await Promise.resolve();
		assert.strictEqual(settled, false);
		await confirmation.complete();
		await pending;
		connection.setSessionMcpServerEnabled = async () => { throw new Error('Host refused'); };
		await assert.rejects(setSessionMcpServerEnabled(connection, session, server, true), /Host refused/);
		assert.deepStrictEqual(calls, [{ session: session.toString(), id: server.id, enabled: false }]);
	});

	for (const { name, resourceUris } of agentHostConnectionKinds) {
		test(`preserves standard AHP replacement semantics and host-space decisions (${name})`, async () => {
			const actions: SessionCustomizationToggledAction[] = [];
			let disposed = 0;
			const connection = upcastPartial<IAgentConnection>({
				resourceUris,
				initializeResult: observableValue<InitializeResult | undefined>('initialize', { protocolVersion: PROTOCOL_VERSION, serverSeq: 0, snapshots: [] }),
				rootState: upcastPartial<IAgentSubscription<RootState>>({ value: undefined }),
				getSubscription: () => ({ object: upcastPartial<IAgentSubscription<never>>({}), dispose: () => { disposed++; } }),
				dispatchConfirmed: async (channel, _subscription, action) => {
					assert.strictEqual(channel, session.toString());
					if (action.type !== ActionType.SessionCustomizationToggled) {
						assert.fail(`Unexpected action: ${action.type}`);
					}
					actions.push(action);
					return upcastPartial<ActionEnvelope>({ rejectionReason: action.enablement[0].enabled ? 'Read only' : undefined });
				},
			});
			await setSessionMcpServerEnabled(connection, session, server, false);
			await assert.rejects(setSessionMcpServerEnabled(connection, session, server, true), /Read only/);
			assert.deepStrictEqual({ actions, disposed }, {
				actions: [false, true].map(enabled => ({
					type: ActionType.SessionCustomizationToggled, id: server.id,
					enablement: [{ kind: CustomizationEnablementKind.Session, enabled }, ...server.enablement!],
				})),
				disposed: 2,
			});
		});
	}

	for (const mode of ['disconnected', 'initializing', 'native', 'legacy-native'] as const) {
		test(`does not send an unsafe replacement to a ${mode} host`, async () => {
			const connection = mode === 'disconnected' ? undefined : upcastPartial<IAgentConnection>({
				initializeResult: observableValue<InitializeResult | undefined>('initialize', mode === 'initializing' ? undefined : {
					protocolVersion: PROTOCOL_VERSION, serverSeq: 0, snapshots: [],
					_meta: mode === 'native' ? { [AgentHostNativeImplementationMetaKey]: true } : undefined,
				}),
				rootState: upcastPartial<IAgentSubscription<RootState>>({
					value: mode === 'legacy-native' ? upcastPartial<RootState>({ _meta: { hostBuild: { version: '1.0' } } }) : undefined,
				}),
				dispatchConfirmed: () => assert.fail('Unsupported native hosts must not receive a replacement'),
			});
			await assert.rejects(setSessionMcpServerEnabled(connection, session, server, false), /Connect to|does not support session-only/);
		});
	}
});

suite('buildMutableConfigSchema', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('derives per-value schema entries and special-cases autoApprove', () => {
		const actual = buildMutableConfigSchema({
			autoApprove: 'default',
			mode: 'worktree',
			timeout: 5000,
			enabled: true,
			tags: ['a', 'b'],
			permissions: { allow: ['Tool'], deny: [] },
			nothing: undefined,
			missing: null,
		});

		assert.deepStrictEqual(actual, {
			autoApprove: {
				type: 'string',
				title: 'autoApprove',
				sessionMutable: true,
				enum: ['default', 'autoApprove', 'autopilot'],
			},
			mode: {
				type: 'string',
				title: 'mode',
				sessionMutable: true,
				enum: ['worktree'],
			},
			timeout: { type: 'number', title: 'timeout', sessionMutable: true },
			enabled: { type: 'boolean', title: 'enabled', sessionMutable: true },
			tags: { type: 'array', title: 'tags', sessionMutable: true },
			permissions: { type: 'object', title: 'permissions', sessionMutable: true },
			// `undefined` and `null` are omitted — they aren't representable in
			// the config schema.
		});
	});
});

suite('effectiveChatInteractivity', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('archived sessions force interactive chats read-only, preserve hidden, and leave active chats unchanged', () => {
		const actual = {
			archivedFull: effectiveChatInteractivity(true, ChatInteractivity.Full),
			archivedDraft: effectiveChatInteractivity(true, ChatInteractivity.DraftOnly),
			archivedReadOnly: effectiveChatInteractivity(true, ChatInteractivity.ReadOnly),
			archivedHidden: effectiveChatInteractivity(true, ChatInteractivity.Hidden),
			activeFull: effectiveChatInteractivity(false, ChatInteractivity.Full),
			activeDraft: effectiveChatInteractivity(false, ChatInteractivity.DraftOnly),
			activeReadOnly: effectiveChatInteractivity(false, ChatInteractivity.ReadOnly),
			activeHidden: effectiveChatInteractivity(false, ChatInteractivity.Hidden),
		};
		assert.deepStrictEqual(actual, {
			archivedFull: ChatInteractivity.ReadOnly,
			archivedDraft: ChatInteractivity.ReadOnly,
			archivedReadOnly: ChatInteractivity.ReadOnly,
			archivedHidden: ChatInteractivity.Hidden,
			activeFull: ChatInteractivity.Full,
			activeDraft: ChatInteractivity.DraftOnly,
			activeReadOnly: ChatInteractivity.ReadOnly,
			activeHidden: ChatInteractivity.Hidden,
		});
	});
});
