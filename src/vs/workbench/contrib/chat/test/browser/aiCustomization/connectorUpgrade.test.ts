/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { constObservable, observableValue } from '../../../../../../base/common/observable.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { PluginFormat } from '../../../../../../platform/agentPlugins/common/pluginParsers.js';
import { IMcpServerConfiguration, McpServerType } from '../../../../../../platform/mcp/common/mcpPlatformTypes.js';
import { IWorkbenchLocalMcpServer, LocalMcpServerScope } from '../../../../../services/mcp/common/mcpWorkbenchManagementService.js';
import { createConnectorUpgradeMcpSource, createConnectorUpgradePluginSource, findConnectorUpgradeTarget, getConnectorMcpServerNames, getMatchingInstalledPlugins, getMatchingInstalledMcpServers, getCurrentConnectorUpgradePlugin, getCurrentConnectorUpgradeServer, isMatchingConnectorPlugin, upgradeSourcesToConnector } from '../../../common/connectorUpgrade.js';
import { IAgentPlugin, IAgentPluginMcpServerDefinition, IAgentPluginSkill } from '../../../common/plugins/agentPluginService.js';
import { IMarketplacePlugin } from '../../../common/plugins/pluginMarketplaceService.js';
import { IWorkbenchMcpServer, McpServerInstallState } from '../../../../mcp/common/mcpTypes.js';

function createServer(name: string, installState = McpServerInstallState.Installed, isLocal = true, config: IMcpServerConfiguration = { type: McpServerType.LOCAL, command: name }): IWorkbenchMcpServer {
	const local = new class extends mock<IWorkbenchLocalMcpServer>() {
		override readonly id = name;
		override readonly scope = LocalMcpServerScope.User;
		override readonly mcpResource = URI.file('/user/mcp.json');
		override readonly name = name;
		override readonly config = config;
	}();
	return new class extends mock<IWorkbenchMcpServer>() {
		override readonly id = name;
		override readonly name = name;
		override readonly installState = installState;
		override readonly local = isLocal ? local : undefined;
	}();
}

function createPlugin(label: string, mcpServerNames: readonly string[], identity?: { marketplaceName?: string; runtimeName?: string }) {
	return new class extends mock<IAgentPlugin>() {
		override readonly uri = URI.file(`/plugins/${label}`);
		override readonly format = PluginFormat.Copilot;
		override readonly label = label;
		override readonly hooks = constObservable([]);
		override readonly commands = constObservable([]);
		override readonly skills = observableValue<readonly IAgentPluginSkill[]>(this, []);
		override readonly agents = constObservable([]);
		override readonly instructions = constObservable([]);
		override readonly automations = constObservable([]);
		override readonly fromMarketplace = identity?.marketplaceName ? upcastPartial<IMarketplacePlugin>({ name: identity.marketplaceName }) : undefined;
		override readonly copilotCliInstallation = identity?.runtimeName ? { name: identity.runtimeName, marketplace: 'test' } : undefined;
		override readonly mcpServerDefinitions = observableValue<readonly IAgentPluginMcpServerDefinition[]>(this, mcpServerNames.map(name => new class extends mock<IAgentPluginMcpServerDefinition>() {
			override readonly name = name;
		}()));
	}();
}

suite('ConnectorUpgrade', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('derives equivalent MCP names from connector identity and configured aliases', () => {
		assert.deepStrictEqual([
			getConnectorMcpServerNames('workiq-mail', 'WorkIQ'),
			getConnectorMcpServerNames('azure-data-explorer', 'Azure Data Explorer', ['kusto', 'KUSTO']),
		], [
			['workiq-mail', 'WorkIQ'],
			['kusto', 'azure-data-explorer', 'Azure Data Explorer'],
		]);
	});

	test('matches every installed local MCP server case-insensitively', () => {
		const matching = [
			createServer('slack'),
			createServer('Slack'),
			createServer('other'),
			createServer('slack', McpServerInstallState.Uninstalled),
			createServer('slack', McpServerInstallState.Installed, false),
		];

		assert.deepStrictEqual(
			getMatchingInstalledMcpServers(matching, ['SLACK']).map(server => server.id),
			['slack', 'Slack']
		);
	});

	test('matches plugin names and MCP definitions case-insensitively', () => {
		const matching = getMatchingInstalledPlugins([
			createPlugin('Slack', []),
			createPlugin('Slack Plugin', ['Slack', 'slack']),
			createPlugin('Marketplace label', [], { marketplaceName: 'slack' }),
			createPlugin('Runtime label', [], { runtimeName: 'SLACK' }),
			createPlugin('Other Plugin', ['other']),
		], ['SLACK']);

		assert.deepStrictEqual(matching.map(plugin => [plugin.label, isMatchingConnectorPlugin(plugin, ['slack'])]), [
			['Slack', true],
			['Slack Plugin', false],
			['Marketplace label', true],
			['Runtime label', true],
		]);
	});

	test('resolves a connector by exact internal name before display name', () => {
		const connectors = [
			{ name: 'slack-connector', displayName: 'Slack' },
			{ name: 'slack', displayName: 'Different Connector' },
		];

		assert.deepStrictEqual([
			findConnectorUpgradeTarget(connectors, 'slack', 'Slack'),
			findConnectorUpgradeTarget(connectors, 'recommendation-slack', 'Slack'),
		], [
			connectors[1],
			connectors[0],
		]);
	});

	test('connects the connector before attempting every MCP removal', async () => {
		const first = createServer('first');
		const second = createServer('second');
		const operations: string[] = [];

		const result = await upgradeSourcesToConnector(
			async () => { operations.push('connect'); },
			[
				createConnectorUpgradeMcpSource(first),
				createConnectorUpgradeMcpSource(second),
			],
			async source => {
				if (source.kind !== 'mcpServer') {
					throw new Error('Expected an MCP server.');
				}
				operations.push(`remove:${source.server.name}`);
				if (source.server === first) {
					throw new Error('first removal failed');
				}
				return true;
			}
		);

		assert.deepStrictEqual({
			operations,
			failedRemovals: result.removalErrors.map(({ source, error }) => ({
				name: source.kind === 'mcpServer' ? source.server.name : source.plugin.label,
				message: error instanceof Error ? error.message : String(error),
			})),
		}, {
			operations: ['connect', 'remove:first', 'remove:second'],
			failedRemovals: [{ name: 'first', message: 'first removal failed' }],
		});
	});

	test('preserves MCP servers when connecting the connector fails', async () => {
		const operations: string[] = [];
		const server = createServer('slack');

		await assert.rejects(
			upgradeSourcesToConnector(
				async () => {
					operations.push('connect');
					throw new Error('connection failed');
				},
				[createConnectorUpgradeMcpSource(server)],
				async source => {
					operations.push(`remove:${source.kind}`);
					return true;
				}
			),
			/connection failed/
		);
		assert.deepStrictEqual(operations, ['connect']);
	});

	test('revalidates unchanged MCP sources and preserves changed or missing sources', () => {
		const server = createServer('slack');
		const source = createConnectorUpgradeMcpSource(server);
		assert.strictEqual(source.kind, 'mcpServer');
		const unchanged = createServer('slack');
		const changed = createServer('slack');
		if (!changed.local) {
			throw new Error('Expected a local MCP server.');
		}
		const originalLocal = changed.local;
		const changedLocal = new class extends mock<IWorkbenchLocalMcpServer>() {
			override readonly id = originalLocal.id;
			override readonly scope = originalLocal.scope;
			override readonly mcpResource = originalLocal.mcpResource;
			override readonly name = originalLocal.name;
			override readonly config: IMcpServerConfiguration = { type: McpServerType.LOCAL, command: 'changed' };
		}();
		const changedServer = new class extends mock<IWorkbenchMcpServer>() {
			override readonly local = changedLocal;
		}();

		assert.deepStrictEqual([
			getCurrentConnectorUpgradeServer(source, [unchanged])?.name,
			getCurrentConnectorUpgradeServer(source, [changedServer]),
			getCurrentConnectorUpgradeServer(source, []),
		], ['slack', undefined, undefined]);
	});

	test('captures an immutable MCP configuration snapshot', () => {
		const args = ['--original'];
		const server = createServer('slack', McpServerInstallState.Installed, true, { type: McpServerType.LOCAL, command: 'slack', args });
		const source = createConnectorUpgradeMcpSource(server);
		assert.strictEqual(source.kind, 'mcpServer');

		args[0] = '--changed';

		assert.deepStrictEqual(source.local.config, { type: McpServerType.LOCAL, command: 'slack', args: ['--original'] });
		assert.strictEqual(getCurrentConnectorUpgradeServer(source, [server]), undefined);
	});

	test('preserves a plugin if it is replaced or its contents change during connection', () => {
		const plugin = createPlugin('Slack', ['slack']);
		const source = createConnectorUpgradePluginSource(plugin);
		const unchanged = getCurrentConnectorUpgradePlugin(source, [plugin]);
		const replaced = getCurrentConnectorUpgradePlugin(source, [createPlugin('Slack', ['slack'])]);
		plugin.mcpServerDefinitions.set([], undefined);

		assert.deepStrictEqual({
			unchanged: unchanged?.label,
			replaced,
			changed: getCurrentConnectorUpgradePlugin(source, [plugin]),
		}, { unchanged: 'Slack', replaced: undefined, changed: undefined });
	});

	test('does not treat cached URI formatting as a plugin content change', () => {
		const plugin = createPlugin('Slack', []);
		const uri = URI.file('/plugins/slack/skills/slack/SKILL.md');
		plugin.skills.set([{ name: 'slack', uri }], undefined);
		const source = createConnectorUpgradePluginSource(plugin);

		uri.toString();
		void uri.fsPath;

		assert.strictEqual(getCurrentConnectorUpgradePlugin(source, [plugin]), plugin);
	});

	test('reports MCP sources preserved after revalidation', async () => {
		const server = createServer('slack');
		const result = await upgradeSourcesToConnector(
			async () => { },
			[createConnectorUpgradeMcpSource(server)],
			async () => false,
		);

		assert.deepStrictEqual({
			removalErrors: result.removalErrors,
			preservedSources: result.preservedSources.map(source => source.kind === 'mcpServer' ? source.server.name : source.plugin.label),
		}, {
			removalErrors: [],
			preservedSources: ['slack'],
		});
	});
});
