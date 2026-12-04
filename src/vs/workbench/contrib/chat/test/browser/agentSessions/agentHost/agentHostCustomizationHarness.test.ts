/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter, Event } from '../../../../../../../base/common/event.js';
import { waitForState } from '../../../../../../../base/common/observable.js';
import { URI } from '../../../../../../../base/common/uri.js';
import { mock } from '../../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../../base/test/common/utils.js';
import { IAgentPluginInstallation, IAgentPluginUninstallRequest } from '../../../../../../../platform/agentHost/common/agent.js';
import { CustomizationEnablementKind, McpServerStatus } from '../../../../../../../platform/agentHost/common/state/protocol/state.js';
import { TestInstantiationService } from '../../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { AgentHostCustomizationHarness, IAgentHostCustomizationManagement, toMcpServer, toPluginInventory } from '../../../../browser/agentSessions/agentHost/agentHostCustomizationHarness.js';
import { IAgentHostCustomizationService } from '../../../../browser/agentSessions/agentHost/agentHostCustomizationService.js';
import { CustomizationMcpServerState } from '../../../../common/customizationHarness/customizationMcpServerOperations.js';

type IAgentHostMcpServer = Parameters<typeof toMcpServer>[0];

const inheritedPlugin: IAgentPluginInstallation = { name: 'docs', marketplace: 'awesome', enabled: true, repositoryEnabled: null, team: true, version: '1.0.0', description: 'Docs' };
const directPlugin: IAgentPluginInstallation = { name: 'tool', marketplace: '', directSourceId: 'github:owner/tool', enabled: false, repositoryEnabled: true, effectiveEnabled: true };
const managedPlugin: IAgentPluginInstallation = { name: 'policy', marketplace: 'corp', enabled: true, managedDesiredEnabled: true };

suite('AgentHostCustomizationHarness', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('maps runtime plugin installations to harness plugins', () => {
		assert.deepStrictEqual(toPluginInventory({ resolved: true, items: [inheritedPlugin, directPlugin, managedPlugin] }), {
			resolved: true,
			items: [{
				id: 'docs@awesome',
				label: 'docs',
				description: 'Docs',
				version: '1.0.0',
				scope: 'user',
				marketplaceId: 'awesome',
				enablement: { effective: true, global: true, workspace: null },
				removable: true,
				teamProvided: true,
			}, {
				id: 'github:owner/tool',
				label: 'tool',
				scope: 'user',
				enablement: { effective: true, global: false, workspace: true },
				removable: true,
			}, {
				id: 'policy@corp',
				label: 'policy',
				scope: 'user',
				marketplaceId: 'corp',
				enablement: { effective: true, global: true, lockedReason: 'This plugin is managed by your organization.' },
				removable: false,
			}],
		});
	});

	test('routes plugin enablement scopes to the runtime', async () => {
		const calls: [string, boolean | null, 'global' | 'repository'][] = [];
		const management = new class extends mock<IAgentHostCustomizationManagement>() {
			override readonly onDidChange = Event.None;
			override async listPluginInstallations() {
				return [inheritedPlugin, managedPlugin];
			}
			override async setPluginInstallationEnabled(_sessionResource: URI, installation: IAgentPluginUninstallRequest, enabled: boolean | null, scope: 'global' | 'repository') {
				calls.push([installation.name, enabled, scope]);
			}
		}();
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IAgentHostCustomizationService, new class extends mock<IAgentHostCustomizationService>() { }());
		const harness = disposables.add(instantiationService.createInstance(AgentHostCustomizationHarness, 'agent-host-copilotcli', {
			management,
			plugins: true,
			marketplaces: false,
			catalogSearch: false,
			mcpConfigurationLabel: undefined,
		}));
		const reference = harness.acquire(URI.parse('agent-host-copilotcli:/session'));
		const plugins = reference.object.plugins!;
		await waitForState(plugins.plugins, inventory => inventory.resolved);

		await plugins.setEnabled('docs@awesome', 'workspace', null);
		await plugins.setEnabled('docs@awesome', 'global', false);
		await assert.rejects(plugins.setEnabled('docs@awesome', 'session', true));
		await assert.rejects(plugins.setEnabled('policy@corp', 'global', false));
		reference.dispose();

		assert.deepStrictEqual({ calls, marketplaces: reference.object.marketplaces }, {
			calls: [['docs', null, 'repository'], ['docs', false, 'global']],
			marketplaces: undefined,
		});
	});

	test('maps agent host MCP servers', () => {
		const sourceUri = URI.file('/workspace/.vscode/mcp.json');
		const server = new class extends mock<IAgentHostMcpServer>() {
			override readonly id = 'server-id';
			override readonly name = 'Server';
			override readonly source = 'workspace' as const;
			override readonly sourceUri = sourceUri;
			override readonly enabled = false;
			override readonly enablement = [
				{ kind: CustomizationEnablementKind.Session as const, enabled: false },
				{ kind: CustomizationEnablementKind.Global as const, enabled: true },
			];
			override readonly status = McpServerStatus.Error;
			override readonly state = { kind: McpServerStatus.Error as const, error: { errorType: 'spawn', message: 'Failed to start.' } };
		}();

		assert.deepStrictEqual(toMcpServer(server, false), {
			id: 'server-id',
			label: 'Server',
			scope: 'workspace',
			definitionUri: sourceUri,
			removable: false,
			state: CustomizationMcpServerState.Error,
			stateMessage: 'Failed to start.',
			enablement: { effective: false, global: true, workspace: null, session: false },
		});
	});

	test('resolves MCP servers once the session becomes ready and rejects workspace enablement without a workspace folder', async () => {
		const changed = disposables.add(new Emitter<void>());
		const readiness = [false, true];
		const enablementCalls: [CustomizationEnablementKind, boolean | null][] = [];
		const server = new class extends mock<IAgentHostMcpServer>() {
			override readonly id = 'server-id';
			override readonly name = 'Server';
			override readonly enabled = true;
			override readonly status = McpServerStatus.Ready;
			override readonly state = { kind: McpServerStatus.Ready as const };
		}();
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IAgentHostCustomizationService, new class extends mock<IAgentHostCustomizationService>() {
			override readonly onDidChangeCustomizations = changed.event;
			override async whenCustomizationsReady() {
				return readiness.shift() ?? true;
			}
			override getMcpServers() {
				return [server];
			}
			override getWorkingDirectory() {
				return undefined;
			}
			override getWorkingDirectories() {
				return [];
			}
			override setCustomizationEnablement(_sessionResource: URI, _customizationId: string, _currentEnablement: unknown, kind: CustomizationEnablementKind, enabled: boolean | null) {
				enablementCalls.push([kind, enabled]);
			}
		}());
		const harness = disposables.add(instantiationService.createInstance(AgentHostCustomizationHarness, 'agent-host-copilotcli', {
			management: undefined,
			plugins: false,
			marketplaces: false,
			catalogSearch: false,
			mcpConfigurationLabel: undefined,
		}));
		const reference = harness.acquire(URI.parse('agent-host-copilotcli:/untitled-2'));
		const mcpServers = reference.object.mcpServers!;

		const unavailable = await waitForState(mcpServers.servers, inventory => inventory.error !== undefined);
		changed.fire();
		const ready = await waitForState(mcpServers.servers, inventory => inventory.resolved);
		await assert.rejects(mcpServers.setEnabled('server-id', 'workspace', false));
		await mcpServers.setEnabled('server-id', 'session', false);
		await assert.rejects(mcpServers.start('unknown'));
		reference.dispose();

		assert.deepStrictEqual({
			unavailable: unavailable.resolved,
			ready: [ready.error, ready.items.map(item => item.id)],
			enablementCalls,
		}, {
			unavailable: false,
			ready: [undefined, ['server-id']],
			enablementCalls: [[CustomizationEnablementKind.Session, false]],
		});
	});
});
