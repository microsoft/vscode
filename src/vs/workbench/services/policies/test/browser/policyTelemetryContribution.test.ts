/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as sinon from 'sinon';
import { PolicyName } from '../../../../../base/common/policy.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AbstractPolicyService, PolicyValue, PolicyValueSource } from '../../../../../platform/policy/common/policy.js';
import { PolicyTelemetryContribution } from '../../browser/policyTelemetry.contribution.js';

class TestPolicyService extends AbstractPolicyService {

	setPolicy(name: PolicyName, value: PolicyValue, source?: PolicyValueSource): void {
		const type = typeof value === 'string' ? 'string' : typeof value === 'number' ? 'number' : 'boolean';
		this.policyDefinitions[name] = { type };
		this.updatePolicyValue(name, value, source);
	}

	removePolicy(name: PolicyName): void {
		this.updatePolicyValue(name, undefined);
	}

	fireChange(): void {
		this._onDidChange.fire([]);
	}

	protected async _updatePolicyDefinitions(): Promise<void> { }
}

const POLICY_SOURCE_FIELDS = {
	toolsEligibleForAutoApprovalSource: 'ChatToolsEligibleForAutoApproval',
	toolsTerminalEnableAutoApproveSource: 'ChatToolsTerminalEnableAutoApprove',
	mcpAccessSource: 'ChatMCP',
	allowedMcpServersSource: 'ChatAllowedMcpServers',
	deniedMcpServersSource: 'ChatDeniedMcpServers',
	allowManagedMcpServersOnlySource: 'ChatAllowManagedMcpServersOnly',
	mcpEnterpriseManagedAuthIdpSource: 'McpEnterpriseManagedAuthIdp',
	pluginsEnabledSource: 'ChatPluginsEnabled',
	enabledPluginsSource: 'ChatEnabledPlugins',
	extraMarketplacesSource: 'ChatExtraMarketplaces',
	strictPluginOnlyCustomizationSource: 'ChatStrictPluginOnlyCustomization',
	hooksSource: 'ChatHooks',
	allowManagedHooksOnlySource: 'ChatAllowManagedHooksOnly',
	agentModeSource: 'ChatAgentMode',
	otelEnabledSource: 'CopilotOtelEnabled',
	otelProtocolSource: 'CopilotOtelProtocol',
	otelCaptureIdentitySource: 'CopilotOtelCaptureIdentity',
	otelHeadersSource: 'CopilotOtelHeaders',
	agentNetworkFilterSource: 'ChatAgentNetworkFilter',
	agentAllowedNetworkDomainsSource: 'ChatAgentAllowedNetworkDomains',
	agentDeniedNetworkDomainsSource: 'ChatAgentDeniedNetworkDomains',
};

const EMPTY_EVENT = {
	devicePolicyCount: 0,
	nativeMdmPolicyCount: 0,
	serverManagedSettingsPolicyCount: 0,
	fileManagedSettingsPolicyCount: 0,
	mixedManagedSettingsPolicyCount: 0,
	accountPolicyCount: 0,
	accountGatePolicyCount: 0,
	defaultModelSet: false,
	toolsAutoApproveSet: false,
	enabledPluginsSet: false,
	extraMarketplacesSet: false,
	approvedOrgsSet: false,
	otelSet: false,
	telemetryLevelSet: false,
	enableFeedbackSet: false,
	defaultModelForcedToAuto: false,
	toolsAutoApproveForcedOff: false,
	otelForcedEnabled: false,
	telemetryLevel: undefined,
	...Object.fromEntries(Object.keys(POLICY_SOURCE_FIELDS).map(field => [field, 'none'])),
};

suite('PolicyTelemetryContribution', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();
	teardown(() => sinon.restore());

	/**
	 * Runs `body` synchronously against a contribution on a fake clock, then disposes the
	 * contribution and restores the real clock before the test returns. Keeping the fake
	 * clock installed until `teardown` would let a native timer that fires in between call
	 * the fake `clearTimeout`, which warns on the console and fails the run.
	 */
	function withContribution(policyService: TestPolicyService, body: (context: { events: { name: string; data: unknown }[]; clock: sinon.SinonFakeTimers }) => void): void {
		const contributionStore = store.add(new DisposableStore());
		contributionStore.add(policyService);
		const clock = sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		try {
			const events: { name: string; data: unknown }[] = [];
			const telemetryService = {
				publicLog2: (name: string, data: unknown) => { events.push({ name, data }); },
			};
			contributionStore.add(new PolicyTelemetryContribution(
				policyService,
				telemetryService as never,
			));
			body({ events, clock });
		} finally {
			try {
				contributionStore.dispose();
			} finally {
				clock.restore();
			}
		}
	}

	test('emits an empty applied event at startup when no policies are set', () => {
		withContribution(new TestPolicyService(), ({ events, clock }) => {
			clock.tick(500);

			assert.deepStrictEqual(events, [{ name: 'policy.applied', data: EMPTY_EVENT }]);
		});
	});

	test('reports every applied policy and value bucket', () => {
		const policyService = new TestPolicyService();
		policyService.setPolicy('ChatDefaultModel', 'auto');
		policyService.setPolicy('ChatToolsAutoApprove', false);
		policyService.setPolicy('ChatEnabledPlugins', '[]');
		policyService.setPolicy('ChatExtraMarketplaces', '[]');
		policyService.setPolicy('ChatApprovedAccountOrganizations', '[]');
		policyService.setPolicy('CopilotOtelEnabled', true);
		policyService.setPolicy('TelemetryLevel', 'all');
		policyService.setPolicy('EnableFeedback', false);

		withContribution(policyService, ({ events, clock }) => {
			clock.tick(500);

			assert.deepStrictEqual(events[0].data, {
				...EMPTY_EVENT,
				devicePolicyCount: 8,
				defaultModelSet: true,
				toolsAutoApproveSet: true,
				enabledPluginsSet: true,
				extraMarketplacesSet: true,
				approvedOrgsSet: true,
				otelSet: true,
				telemetryLevelSet: true,
				enableFeedbackSet: true,
				defaultModelForcedToAuto: true,
				toolsAutoApproveForcedOff: true,
				otelForcedEnabled: true,
				telemetryLevel: 'all',
				enabledPluginsSource: PolicyValueSource.Device,
				extraMarketplacesSource: PolicyValueSource.Device,
				otelEnabledSource: PolicyValueSource.Device,
			});
		});
	});

	test('buckets unexpected values without reporting them', () => {
		const policyService = new TestPolicyService();
		policyService.setPolicy('TelemetryLevel', 1);

		withContribution(policyService, ({ events, clock }) => {
			clock.tick(500);

			assert.deepStrictEqual(events[0].data, {
				...EMPTY_EVENT,
				devicePolicyCount: 1,
				telemetryLevelSet: true,
				telemetryLevel: 'unknown',
			});
		});
	});

	test('counts applied policies outside the reported set', () => {
		const policyService = new TestPolicyService();
		policyService.setPolicy('OtherPolicy', true);

		withContribution(policyService, ({ events, clock }) => {
			clock.tick(500);

			assert.deepStrictEqual(events[0].data, {
				...EMPTY_EVENT,
				devicePolicyCount: 1,
			});
		});
	});

	test('partitions every effective policy by source', () => {
		const policyService = new TestPolicyService();
		policyService.setPolicy('DevicePolicy', true, PolicyValueSource.Device);
		policyService.setPolicy('NativeMdmPolicy', true, PolicyValueSource.NativeMdm);
		policyService.setPolicy('ServerManagedSettingsPolicy', true, PolicyValueSource.ServerManagedSettings);
		policyService.setPolicy('FileManagedSettingsPolicy', true, PolicyValueSource.FileManagedSettings);
		policyService.setPolicy('MixedManagedSettingsPolicy', true, PolicyValueSource.MixedManagedSettings);
		policyService.setPolicy('AccountPolicy', true, PolicyValueSource.Account);
		policyService.setPolicy('AccountGatePolicy', false, PolicyValueSource.AccountGate);
		policyService.setPolicy('UnknownSourcePolicy', true, undefined);

		withContribution(policyService, ({ events, clock }) => {
			clock.tick(500);

			assert.deepStrictEqual(events[0].data, {
				...EMPTY_EVENT,
				devicePolicyCount: 2,
				nativeMdmPolicyCount: 1,
				serverManagedSettingsPolicyCount: 1,
				fileManagedSettingsPolicyCount: 1,
				mixedManagedSettingsPolicyCount: 1,
				accountPolicyCount: 1,
				accountGatePolicyCount: 1,
			});
		});
	});

	test('maps each tracked policy to its own source field', () => {
		const policyService = new TestPolicyService();
		withContribution(policyService, ({ events, clock }) => {
			const expected: typeof events = [];

			for (const [field, name] of Object.entries(POLICY_SOURCE_FIELDS)) {
				policyService.setPolicy(name, false, PolicyValueSource.Device);
				policyService.fireChange();
				clock.tick(500);
				expected.push({
					name: 'policy.applied',
					data: {
						...EMPTY_EVENT,
						devicePolicyCount: 1,
						enabledPluginsSet: name === 'ChatEnabledPlugins',
						extraMarketplacesSet: name === 'ChatExtraMarketplaces',
						otelSet: name === 'CopilotOtelEnabled',
						[field]: PolicyValueSource.Device,
					},
				});
				policyService.removePolicy(name);
			}

			assert.deepStrictEqual(events, expected);
		});
	});

	for (const [source, countField] of [
		[PolicyValueSource.Device, 'devicePolicyCount'],
		[PolicyValueSource.NativeMdm, 'nativeMdmPolicyCount'],
		[PolicyValueSource.ServerManagedSettings, 'serverManagedSettingsPolicyCount'],
		[PolicyValueSource.FileManagedSettings, 'fileManagedSettingsPolicyCount'],
		[PolicyValueSource.MixedManagedSettings, 'mixedManagedSettingsPolicyCount'],
		[PolicyValueSource.Account, 'accountPolicyCount'],
		[PolicyValueSource.AccountGate, 'accountGatePolicyCount'],
		[undefined, 'devicePolicyCount'],
	] as const) {
		test(`reports every tracked policy source: ${source ?? 'device fallback'}`, () => {
			const policyService = new TestPolicyService();
			for (const name of Object.values(POLICY_SOURCE_FIELDS)) {
				policyService.setPolicy(name, false, source);
			}
			if (source === undefined) {
				sinon.stub(policyService, 'getPolicyValueSource').returns(undefined);
			}

			withContribution(policyService, ({ events, clock }) => {
				clock.tick(500);

				assert.deepStrictEqual(events, [{
					name: 'policy.applied',
					data: {
						...EMPTY_EVENT,
						[countField]: Object.keys(POLICY_SOURCE_FIELDS).length,
						enabledPluginsSet: true,
						extraMarketplacesSet: true,
						otelSet: true,
						...Object.fromEntries(Object.keys(POLICY_SOURCE_FIELDS).map(field => [field, source ?? PolicyValueSource.Device])),
					},
				}]);
			});
		});
	}

	test('reports policy sources without collecting sensitive values', () => {
		const policyService = new TestPolicyService();
		policyService.setPolicy('ChatAllowedMcpServers', '[]', PolicyValueSource.Device);
		policyService.setPolicy('CopilotOtelHeaders', '{"Authorization":"sensitive-token"}', PolicyValueSource.ServerManagedSettings);
		policyService.setPolicy('ChatAgentAllowedNetworkDomains', '["sensitive.example"]', PolicyValueSource.NativeMdm);
		policyService.setPolicy('ChatMCP', 'all', PolicyValueSource.Device);

		withContribution(policyService, ({ events, clock }) => {
			clock.tick(500);

			assert.deepStrictEqual(events, [{
				name: 'policy.applied',
				data: {
					...EMPTY_EVENT,
					devicePolicyCount: 2,
					serverManagedSettingsPolicyCount: 1,
					nativeMdmPolicyCount: 1,
					allowedMcpServersSource: PolicyValueSource.Device,
					otelHeadersSource: PolicyValueSource.ServerManagedSettings,
					agentAllowedNetworkDomainsSource: PolicyValueSource.NativeMdm,
					mcpAccessSource: PolicyValueSource.Device,
				},
			}]);
		});
	});

	test('reports source swaps with unchanged counts and values, then policy removal', () => {
		const policyService = new TestPolicyService();
		policyService.setPolicy('ChatHooks', false, PolicyValueSource.Device);
		policyService.setPolicy('ChatMCP', 'none', PolicyValueSource.ServerManagedSettings);
		withContribution(policyService, ({ events, clock }) => {
			clock.tick(500);

			policyService.setPolicy('ChatHooks', false, PolicyValueSource.ServerManagedSettings);
			policyService.setPolicy('ChatMCP', 'none', PolicyValueSource.Device);
			policyService.fireChange();
			clock.tick(500);
			policyService.fireChange();
			clock.tick(500);

			policyService.removePolicy('ChatHooks');
			policyService.removePolicy('ChatMCP');
			policyService.fireChange();
			clock.tick(500);

			assert.deepStrictEqual(events, [
				{
					name: 'policy.applied',
					data: {
						...EMPTY_EVENT,
						devicePolicyCount: 1,
						serverManagedSettingsPolicyCount: 1,
						hooksSource: PolicyValueSource.Device,
						mcpAccessSource: PolicyValueSource.ServerManagedSettings,
					},
				},
				{
					name: 'policy.applied',
					data: {
						...EMPTY_EVENT,
						devicePolicyCount: 1,
						serverManagedSettingsPolicyCount: 1,
						hooksSource: PolicyValueSource.ServerManagedSettings,
						mcpAccessSource: PolicyValueSource.Device,
					},
				},
				{ name: 'policy.applied', data: EMPTY_EVENT },
			]);
		});
	});

	test('coalesces startup changes and re-emits only when the resolved policy state changes', () => {
		const policyService = new TestPolicyService();
		withContribution(policyService, ({ events, clock }) => {
			policyService.setPolicy('TelemetryLevel', 'off');
			policyService.fireChange();
			clock.tick(500);

			policyService.setPolicy('TelemetryLevel', 'all');
			policyService.fireChange();
			clock.tick(500);
			policyService.fireChange();
			clock.tick(500);

			assert.deepStrictEqual(events, [
				{
					name: 'policy.applied',
					data: {
						...EMPTY_EVENT,
						devicePolicyCount: 1,
						telemetryLevelSet: true,
						telemetryLevel: 'off',
					},
				},
				{
					name: 'policy.applied',
					data: {
						...EMPTY_EVENT,
						devicePolicyCount: 1,
						telemetryLevelSet: true,
						telemetryLevel: 'all',
					},
				},
			]);
		});
	});
});
