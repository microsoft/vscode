/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { getAddModelsUnavailableReason, getAgentHostProviderForTelemetry, type IChatSessionsService } from '../../common/chatSessionsService.js';

suite('getAddModelsUnavailableReason', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	test('only the remotely running Copilot agent-host harness cannot add models', () => {
		const reason = (sessionType: string | undefined, remoteAuthority?: string) => getAddModelsUnavailableReason(sessionType, remoteAuthority, () => false) !== undefined;
		assert.deepStrictEqual({
			noHarness: reason(undefined, 'ssh-remote+host'),
			localHarnessInRemoteWindow: reason('local', 'ssh-remote+host'),
			copilotHarnessLocally: reason('agent-host-copilotcli'),
			copilotHarnessInRemoteWindow: reason('agent-host-copilotcli', 'ssh-remote+host'),
			remoteAgentHostCopilotHarness: reason('remote-my-host-copilotcli'),
			remoteAgentHostClaudeHarness: reason('remote-my-host-claude'),
			claudeHarnessInRemoteWindow: reason('agent-host-claude', 'ssh-remote+host'),
		}, {
			noHarness: false,
			localHarnessInRemoteWindow: false,
			copilotHarnessLocally: false,
			copilotHarnessInRemoteWindow: true,
			remoteAgentHostCopilotHarness: true,
			remoteAgentHostClaudeHarness: false,
			claudeHarnessInRemoteWindow: false,
		});
	});

	test('a remote Copilot harness can add models when its agent host calls BYOK endpoints directly', () => {
		const servable = new Set(['local', 'my-host']);
		const reason = (sessionType: string, remoteAuthority?: string) => getAddModelsUnavailableReason(sessionType, remoteAuthority, authority => servable.has(authority)) !== undefined;
		assert.deepStrictEqual({
			copilotHarnessInRemoteWindow: reason('agent-host-copilotcli', 'ssh-remote+host'),
			remoteAgentHostCopilotHarness: reason('remote-my-host-copilotcli'),
			otherRemoteAgentHostCopilotHarness: reason('remote-other-host-copilotcli'),
			cloudSandboxTask: reason('cloud-sandbox-task', 'ssh-remote+host'),
		}, {
			copilotHarnessInRemoteWindow: false,
			remoteAgentHostCopilotHarness: false,
			otherRemoteAgentHostCopilotHarness: true,
			// Connects through a relay, which is never given keys.
			cloudSandboxTask: true,
		});
	});
});

suite('getAgentHostProviderForTelemetry', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('reports a configured ACP agent as its family and keeps built-in providers', () => {
		const service = { getChatSessionContribution: (type: string) => type === 'unregistered' ? undefined : { agentHostProviderId: type.replace('agent-host-', '') } } as unknown as IChatSessionsService;
		assert.deepStrictEqual(
			['agent-host-acp-CANARY', 'agent-host-copilotcli', 'agent-host-claude'].map(type => getAgentHostProviderForTelemetry(type, service)),
			['acp', 'copilotcli', 'claude'],
		);
	});
});
