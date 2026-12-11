/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IAgentHostService } from '../../../../../../platform/agentHost/common/agentService.js';
import { GitHubEnvironmentsAvailableContext } from '../../../../../../platform/agentHost/common/missionControlEnvironment.js';
import { GITHUB_ENVIRONMENTS_POLICY_KEY, type GitHubEnvironmentsHostPolicyState } from '../../../../../../platform/agentHost/common/missionControlRemoteControlPolicy.js';
import type { RootState } from '../../../../../../platform/agentHost/common/state/sessionState.js';
import { MockContextKeyService } from '../../../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { MissionControlAvailabilityService } from '../../../browser/remoteAgentHost/missionControlAvailabilityService.js';

suite('Mission Control host policy availability', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('reads host-advertised remoteControl policy from rootState and updates context key', () => {
		const rootChanged = store.add(new Emitter<RootState>());
		const hostStarted = store.add(new Emitter<void>());
		let currentRoot: RootState = { agents: [], activeSessions: 0, config: { schema: { type: 'object', properties: {} }, values: {} } };
		const agentHostService = new class extends mock<IAgentHostService>() {
			override readonly onAgentHostStart = hostStarted.event;
			override readonly rootState = {
				get value() { return currentRoot; },
				get verifiedValue() { return currentRoot; },
				onDidChange: rootChanged.event,
				onWillApplyAction: Event.None,
				onDidApplyAction: Event.None,
			};
		}();
		const context = new MockContextKeyService();
		const service = store.add(new MissionControlAvailabilityService(context, agentHostService));

		const setHostPolicy = (state: GitHubEnvironmentsHostPolicyState | undefined) => {
			currentRoot = {
				agents: [],
				activeSessions: 0,
				config: {
					schema: { type: 'object', properties: {} },
					values: state === undefined ? {} : { [GITHUB_ENVIRONMENTS_POLICY_KEY]: { schemaVersion: 1, state } },
				},
			};
			rootChanged.fire(currentRoot);
		};

		const initial = { policy: service.hostPolicy.get(), context: context.getContextKeyValue(GitHubEnvironmentsAvailableContext.key) };
		setHostPolicy('requireSSOUnsatisfied');
		const ssoDenied = { policy: service.hostPolicy.get(), context: context.getContextKeyValue(GitHubEnvironmentsAvailableContext.key) };
		setHostPolicy('allowed');
		const allowed = { policy: service.hostPolicy.get(), context: context.getContextKeyValue(GitHubEnvironmentsAvailableContext.key) };
		setHostPolicy('disabled');
		const disabled = { policy: service.hostPolicy.get(), context: context.getContextKeyValue(GitHubEnvironmentsAvailableContext.key) };

		assert.deepStrictEqual({ initial, ssoDenied, allowed, disabled }, {
			initial: { policy: undefined, context: true },
			ssoDenied: { policy: 'requireSSOUnsatisfied', context: false },
			allowed: { policy: 'allowed', context: true },
			disabled: { policy: 'disabled', context: false },
		});
	});
});
