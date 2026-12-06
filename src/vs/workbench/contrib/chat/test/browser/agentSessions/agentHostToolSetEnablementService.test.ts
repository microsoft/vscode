/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { autorun } from '../../../../../../base/common/observable.js';
import { Emitter } from '../../../../../../base/common/event.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { IAgentHostConnectionInfo, IAgentHostConnectionsService } from '../../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { InMemoryStorageService, StorageScope } from '../../../../../../platform/storage/common/storage.js';
import { AgentHostToolSetEnablementService, AGENT_HOST_COPILOT_CLI_SESSION_TYPE, countEnabledCustomizationTools, getToolSetTriState, isCopilotCliSessionType, isToolEnabledInSet } from '../../../browser/agentSessions/agentHost/agentHostToolSetEnablementService.js';
import { COPILOT_CLI_BUILTIN_TOOL_SET_ID, getCopilotCliBuiltinToolSet, getCustomizationToolSets } from '../../../browser/agentSessions/agentHost/copilotCliBuiltinToolSet.js';
import { COPILOT_AGENT_HOST_ONLY_TOOL_TAG } from '../../../browser/agentSessions/agentHost/agentHostToolUtils.js';
import { TestUserDataProfileService } from '../../../../../test/common/workbenchTestServices.js';
import { createTestProfile, createTestProfileService, SharedApplicationStorageDatabase, TestWindowStorageService } from '../../common/testSharedApplicationStorage.js';

suite('AgentHostToolSetEnablementService', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const SESSION = AGENT_HOST_COPILOT_CLI_SESSION_TYPE;
	const SET = 'setA';
	const TOOLS = ['t1', 't2', 't3'];

	class TestConnectionsService extends mock<IAgentHostConnectionsService>() {
		private readonly _onDidChangeSessionResolution = store.add(new Emitter<void>());
		override readonly onDidChangeSessionResolution = this._onDidChangeSessionResolution.event;
		override connections: readonly IAgentHostConnectionInfo[] = [];

		constructor(authorities: readonly string[]) {
			super();
			this.setAuthorities(authorities);
		}

		setAuthorities(authorities: readonly string[]): void {
			this.connections = authorities.map(authority => ({ authority, address: authority, name: authority, isAmbient: false, connection: undefined }));
			this._onDidChangeSessionResolution.fire();
		}
	}

	function createSut(storageService = store.add(new InMemoryStorageService()), connections = new TestConnectionsService(['devbox', 'my-dash-box'])) {
		return { storageService, sut: store.add(new AgentHostToolSetEnablementService(storageService, new TestUserDataProfileService(), connections)) };
	}

	test('isCopilotCliSessionType matches local and remote Copilot CLI harnesses', () => {
		assert.deepStrictEqual(
			[
				AGENT_HOST_COPILOT_CLI_SESSION_TYPE,
				'remote-devbox-copilotcli',
				'remote-my-dash-box-copilotcli',
				'remote-devbox-claude',
				'agent-host-claude',
			].map(isCopilotCliSessionType),
			[true, true, true, false, false]);
	});

	test('default state: everything enabled, set tri-state on', () => {
		const { sut } = createSut();
		const state = sut.getState(SESSION);
		assert.deepStrictEqual(
			{ enabled: isToolEnabledInSet(state, SET, 't1'), tri: getToolSetTriState(state, SET, TOOLS) },
			{ enabled: true, tri: true });
	});

	test('disabling a set turns members off and clears per-tool overrides', () => {
		const { sut } = createSut();
		sut.setToolEnabled(SESSION, SET, 't1', false); // pre-existing override...
		sut.setToolSetEnabled(SESSION, SET, TOOLS, false); // ...is cleared by the set toggle.
		const state = sut.getState(SESSION);
		assert.deepStrictEqual(
			{ tri: getToolSetTriState(state, SET, TOOLS), t1: isToolEnabledInSet(state, SET, 't1'), tools: [...state.tools] },
			{ tri: false, t1: false, tools: [] });
	});

	test('toggling a single tool while the set is on yields mixed, stored sparsely', () => {
		const { sut } = createSut();
		sut.setToolEnabled(SESSION, SET, 't2', false);
		const state = sut.getState(SESSION);
		assert.deepStrictEqual(
			{ tri: getToolSetTriState(state, SET, TOOLS), t1: isToolEnabledInSet(state, SET, 't1'), t2: isToolEnabledInSet(state, SET, 't2'), tools: [...state.tools] },
			{ tri: 'mixed', t1: true, t2: false, tools: [['t2', false]] });
	});

	test('a per-tool override keeps a tool on while its set is off', () => {
		const { sut } = createSut();
		sut.setToolSetEnabled(SESSION, SET, TOOLS, false);
		sut.setToolEnabled(SESSION, SET, 't1', true);
		const state = sut.getState(SESSION);
		assert.deepStrictEqual(
			{ t1: isToolEnabledInSet(state, SET, 't1'), t2: isToolEnabledInSet(state, SET, 't2'), tri: getToolSetTriState(state, SET, TOOLS) },
			{ t1: true, t2: false, tri: 'mixed' });
	});

	test('setting a tool back to its set default removes the override', () => {
		const { sut } = createSut();
		sut.setToolEnabled(SESSION, SET, 't1', false); // set on => override false
		sut.setToolEnabled(SESSION, SET, 't1', true);  // back to default on => removed
		assert.deepStrictEqual([...sut.getState(SESSION).tools], []);
	});

	test('countEnabledCustomizationTools counts effective members and skips deprecated sets', () => {
		const { sut } = createSut();
		sut.setToolSetEnabled(SESSION, SET, TOOLS, false);
		sut.setToolEnabled(SESSION, SET, 't1', true);
		const toolSets = [
			{ id: SET, getTools: () => TOOLS.map(id => ({ id })) },
			{ id: 'dep', deprecated: true, getTools: () => [{ id: 'x' }] },
		];
		assert.strictEqual(countEnabledCustomizationTools(toolSets, sut.getState(SESSION), SESSION), 1);
	});

	test('countEnabledCustomizationTools counts Copilot-only tools for Copilot sessions only', () => {
		const { sut } = createSut();
		const toolSets = [{ id: SET, getTools: () => [{ id: 't1' }, { id: 'connector', tags: [COPILOT_AGENT_HOST_ONLY_TOOL_TAG] }] }];
		assert.deepStrictEqual(
			[SESSION, 'remote-devbox-copilotcli', 'agent-host-claude', 'remote-devbox-acphub'].map(sessionType => countEnabledCustomizationTools(toolSets, sut.getState(sessionType), sessionType)),
			[2, 2, 1, 1]);
	});

	test('customization tool sets include the read-only Copilot built-ins in the enabled count for Copilot CLI only', () => {
		const { sut } = createSut();
		sut.setToolSetEnabled(SESSION, SET, TOOLS, false);
		const copilotToolCount = [...getCopilotCliBuiltinToolSet().getTools()].length;
		const registered = [{ id: SET, getTools: () => TOOLS.map(id => ({ id })) }];
		const toolSets = getCustomizationToolSets(registered, SESSION);
		assert.deepStrictEqual(
			{ ids: toolSets.map(ts => ts.id), count: countEnabledCustomizationTools(toolSets, sut.getState(SESSION), SESSION), claudeIds: getCustomizationToolSets(registered, 'agent-host-claude').map(ts => ts.id) },
			{ ids: [SET, COPILOT_CLI_BUILTIN_TOOL_SET_ID], count: copilotToolCount, claudeIds: [SET] });
	});

	test('enablement is isolated per session type', () => {
		const { sut } = createSut();
		sut.setToolSetEnabled(SESSION, SET, TOOLS, false);
		assert.strictEqual(getToolSetTriState(sut.getState('other'), SET, TOOLS), true);
	});

	test('a remote session type shares the state of the local session type for its harness', () => {
		const { sut } = createSut();
		sut.setToolSetEnabled(SESSION, SET, TOOLS, false);
		sut.setToolEnabled('remote-my-dash-box-copilotcli', SET, 't1', true);
		assert.deepStrictEqual(
			[SESSION, 'remote-devbox-copilotcli', 'remote-my-dash-box-copilotcli', 'remote-devbox-claude', 'agent-host-claude']
				.map(sessionType => getToolSetTriState(sut.observe(sessionType).get(), SET, TOOLS)),
			['mixed', 'mixed', 'mixed', true, true]);
	});

	test('a remote session type with a dashed provider resolves its harness through the connection authority', () => {
		const connections = new TestConnectionsService([]);
		const { sut } = createSut(undefined, connections);
		sut.setToolSetEnabled('agent-host-other-agent', SET, TOOLS, false);
		const remote = sut.observe('remote-devbox-other-agent');
		const seen: (boolean | 'mixed')[] = [];
		store.add(autorun(reader => {
			seen.push(getToolSetTriState(remote.read(reader), SET, TOOLS));
		}));
		connections.setAuthorities(['devbox']);
		assert.deepStrictEqual(seen, [true, false]);
	});

	test('state persists across instances backed by the same storage', () => {
		const storageService = store.add(new InMemoryStorageService());
		const { sut: first } = createSut(storageService);
		first.setToolSetEnabled(SESSION, SET, TOOLS, false);

		const { sut: second } = createSut(storageService);
		assert.deepStrictEqual({
			triState: getToolSetTriState(second.getState(SESSION), SET, TOOLS),
			profileStorage: storageService.get('chat.agentHost.toolSetEnablement', StorageScope.PROFILE),
		}, {
			triState: false,
			profileStorage: undefined,
		});
	});

	test('windows with different profiles share state through application storage', async () => {
		const shared = new SharedApplicationStorageDatabase();
		const editorStorage = await store.add(new TestWindowStorageService(shared)).init();
		const agentsStorage = await store.add(new TestWindowStorageService(shared)).init();
		const editor = store.add(new AgentHostToolSetEnablementService(editorStorage, createTestProfileService(createTestProfile('__default__profile__', { isDefault: true })), new TestConnectionsService([])));
		const agents = store.add(new AgentHostToolSetEnablementService(agentsStorage, createTestProfileService(createTestProfile('agents')), new TestConnectionsService([])));
		const seenInAgentsWindow: (boolean | 'mixed')[] = [];
		store.add(autorun(reader => {
			const triState = getToolSetTriState(agents.observe(SESSION).read(reader), SET, TOOLS);
			if (seenInAgentsWindow.at(-1) !== triState) {
				seenInAgentsWindow.push(triState);
			}
		}));

		editor.setToolSetEnabled(SESSION, SET, TOOLS, false);
		agents.setToolEnabled(SESSION, SET, 't1', true);

		assert.deepStrictEqual({
			seenInAgentsWindow,
			editor: TOOLS.map(tool => isToolEnabledInSet(editor.getState(SESSION), SET, tool)),
		}, {
			seenInAgentsWindow: [true, false, 'mixed'],
			editor: [true, false, false],
		});
	});
});
