/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { formatUnavailableAutomationsMessage, getAutomationRemoteStatusPresentation, getConnectedAutomationRemoteCount } from '../../browser/views/automationCataloguePresentation.js';
import { RemoteAgentHostConnectionStatus, RemoteAgentHostEntryType } from '../../../../../platform/agentHost/common/remoteAgentHostService.js';

suite('Automation catalogue presentation', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('counts only configured connected remotes using the shared address normalization', () => {
		assert.deepStrictEqual([
			getConnectedAutomationRemoteCount([], []),
			getConnectedAutomationRemoteCount([
				{ name: 'First', connection: { type: RemoteAgentHostEntryType.WebSocket, address: 'ws://first:1234' } },
				{ name: 'Second', connection: { type: RemoteAgentHostEntryType.WebSocket, address: 'second:1234' } },
			], [
				{ name: 'First', address: 'first:1234', status: RemoteAgentHostConnectionStatus.connected },
				{ name: 'Second', address: 'second:1234', status: RemoteAgentHostConnectionStatus.disconnected },
				{ name: 'Unconfigured', address: 'other:1234', status: RemoteAgentHostConnectionStatus.connected },
			]),
		], [0, 1]);
	});

	test('puts distinct reasons on separate lines in first-seen order', () => {
		assert.strictEqual(formatUnavailableAutomationsMessage([
			{ id: 'host1', label: 'Host 1', unavailableReasonCode: 'disconnected', unavailableReason: 'Reconnect to Host 1.' },
			{ id: 'host2', label: 'Host 2', unavailableReasonCode: 'disabled' },
			{ id: 'host3', label: 'Host 3', unavailableReasonCode: 'unsupported' },
			{ id: 'host4', label: 'Host 4', unavailableReasonCode: 'disconnected', unavailableReason: 'Reconnect to Host 4.' },
			{ id: 'host5', label: 'Host 5', unavailableReasonCode: 'incompatible' },
			{ id: 'host6', label: 'Host 6', unavailableReasonCode: 'initializing' },
		]), [
			'- Automations are disabled on Host 2.',
			'- Automations are not supported on Host 3.',
			'- The agent host needs to be updated to use automations on Host 5.',
			'- The agent host is still connecting on Host 6.',
		].join('\n'));
	});

	test('groups custom explanations without confusing them with reason codes', () => {
		assert.strictEqual(formatUnavailableAutomationsMessage([
			{ id: 'host1', label: 'Host 1', unavailableReason: 'Custom failure.' },
			{ id: 'host2', label: 'Host 2', unavailableReasonCode: 'disconnected' },
			{ id: 'host3', label: 'Host 3', unavailableReason: 'Custom failure.' },
			{ id: 'host4', label: 'Host 4', unavailableReason: 'disconnected' },
			{ id: 'host5', label: 'Host 5' },
		]), [
			'- Automations are unavailable on Host 1, Host 3. Custom failure.',
			'- Automations are unavailable on Host 4. disconnected',
			'- Automations are unavailable on Host 5.',
		].join('\n'));
	});

	test('handles a single provider and absent reasons', () => {
		assert.deepStrictEqual([
			formatUnavailableAutomationsMessage([]),
			formatUnavailableAutomationsMessage([{ id: 'host1', label: 'Host 1' }]),
			formatUnavailableAutomationsMessage([{ id: 'host1', label: 'Host 1' }, { id: 'host2', label: 'Host 2' }]),
			formatUnavailableAutomationsMessage([{ id: 'host1', label: 'Host 1', unavailableReasonCode: 'disconnected' }]),
		], [
			'Some automations are unavailable.',
			'Automations are unavailable on Host 1.',
			'Automations are unavailable on Host 1, Host 2.',
			'',
		]);
	});

	test('omits disconnected hosts even when they supply a custom warning', () => {
		assert.strictEqual(formatUnavailableAutomationsMessage([
			{ id: 'host1', label: 'Host 1', unavailableReasonCode: 'disconnected' },
			{ id: 'host2', label: 'Host 2', unavailableReasonCode: 'disconnected', unavailableMessage: 'Reconnect to Host 2.' },
		]), '');
	});

	test('suppresses disconnected providers regardless of remote management availability', () => {
		assert.deepStrictEqual([false, true].map(managementEnabled => {
			const { visibleUnavailableProviders, suppressedAllReasons } = getAutomationRemoteStatusPresentation([
				{ id: 'wsl', label: 'WSL', unavailableReasonCode: 'disconnected' },
				{ id: 'ssh', label: 'SSH', unavailableReasonCode: 'disconnected' },
				{ id: 'local', label: 'This Computer', unavailableReasonCode: 'disconnected' },
			], [], managementEnabled);
			return { visibleUnavailableProviders, suppressedAllReasons };
		}), [
			{ visibleUnavailableProviders: [], suppressedAllReasons: true },
			{ visibleUnavailableProviders: [], suppressedAllReasons: true },
		]);
	});

	test('uses a provider-supplied message instead of naming the provider', () => {
		assert.deepStrictEqual([
			formatUnavailableAutomationsMessage([{ id: 'cloud', label: 'Copilot Chat', unavailableMessage: 'GitHub Cloud automations are unavailable.' }]),
			formatUnavailableAutomationsMessage([
				{ id: 'cloud', label: 'Copilot Chat', unavailableReasonCode: 'disabled', unavailableMessage: 'GitHub Cloud automations are unavailable.' },
				{ id: 'host1', label: 'Host 1', unavailableReasonCode: 'disabled' },
			]),
		], [
			'GitHub Cloud automations are unavailable.',
			'- GitHub Cloud automations are unavailable.\n- Automations are disabled on Host 1.',
		]);
	});
});
