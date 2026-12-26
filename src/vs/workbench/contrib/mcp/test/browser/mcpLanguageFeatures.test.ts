/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Event } from '../../../../../base/common/event.js';
import { constObservable } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ILanguageFeaturesService } from '../../../../../editor/common/services/languageFeatures.js';
import { LanguageFeaturesService } from '../../../../../editor/common/services/languageFeaturesService.js';
import { createTextModel } from '../../../../../editor/test/common/testTextModel.js';
import { IAgentHostConnectionsService } from '../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { McpServerStatus } from '../../../../../platform/agentHost/common/state/protocol/state.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IMarkerService } from '../../../../../platform/markers/common/markers.js';
import { MarkerService } from '../../../../../platform/markers/common/markerService.js';
import { ISecretStorageService } from '../../../../../platform/secrets/common/secrets.js';
import { StorageScope } from '../../../../../platform/storage/common/storage.js';
import { ConfigurationTarget } from '../../../../../platform/configuration/common/configuration.js';
import { IConfigurationResolverService } from '../../../../services/configurationResolver/common/configurationResolver.js';
import { IAgentHostCustomizationService } from '../../../chat/browser/agentSessions/agentHost/agentHostCustomizationService.js';
import { IChatWidgetService } from '../../../chat/browser/chat.js';
import { ContributionEnablementState } from '../../../chat/common/enablement.js';
import { McpLanguageFeatures } from '../../browser/mcpLanguageFeatures.js';
import { ExternalDiscoverySource } from '../../common/mcpConfiguration.js';
import { IMcpCopilotGlobalConfigurationService } from '../../common/mcpCopilotGlobalConfigurationService.js';
import { IMcpRegistry } from '../../common/mcpRegistryTypes.js';
import { IMcpConfigPath, IMcpServer, IMcpService, IMcpWorkbenchService, McpCollectionDefinition, McpConnectionState } from '../../common/mcpTypes.js';

type AgentHostMcpServer = ReturnType<IAgentHostCustomizationService['getMcpServers']>[number];

suite('MCP Language Features', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const configUri = URI.file('/home/me/.copilot/mcp-config.json');

	function setup(options: {
		collections?: readonly McpCollectionDefinition[];
		servers?: readonly IMcpServer[];
		copilotGlobalResource?: URI;
		uri?: URI;
		mcpConfigPath?: IMcpConfigPath;
		serversKey?: string;
		agentHostSession?: URI;
		agentHostServers?: readonly AgentHostMcpServer[];
	}) {
		const instantiationService = store.add(new TestInstantiationService());
		const languageFeaturesService = new LanguageFeaturesService();
		const markerService = store.add(new MarkerService());
		instantiationService.stub(ILanguageFeaturesService, languageFeaturesService);
		instantiationService.stub(IMarkerService, markerService);
		instantiationService.stub(IMcpRegistry, { collections: constObservable(options.collections ?? []), onDidChangeInputs: Event.None });
		instantiationService.stub(IMcpWorkbenchService, { getMcpConfigPath: async () => options.mcpConfigPath } as unknown as IMcpWorkbenchService);
		instantiationService.stub(IMcpService, { servers: constObservable(options.servers ?? []) });
		instantiationService.stub(IChatWidgetService, {
			lastFocusedWidget: options.agentHostSession ? {
				viewModel: { sessionResource: options.agentHostSession, model: { title: 'Fix the build' } },
				onDidChangeViewModel: Event.None,
			} : undefined,
			onDidChangeFocusedWidget: Event.None,
			onDidChangeFocusedSession: Event.None,
		} as Partial<IChatWidgetService> as IChatWidgetService);
		instantiationService.stub(IAgentHostCustomizationService, { onDidChangeCustomizations: Event.None, getMcpServers: () => options.agentHostServers ?? [] });
		instantiationService.stub(IAgentHostConnectionsService, { connections: [], onDidChangeConnections: Event.None });
		instantiationService.stub(IConfigurationResolverService, { resolvableVariables: new Set(['workspaceFolder']) });
		instantiationService.stub(ISecretStorageService, { onDidChangeSecret: Event.None, get: async () => undefined });
		instantiationService.stub(IMcpCopilotGlobalConfigurationService, { getConfigurationResource: async () => options.copilotGlobalResource });
		store.add(instantiationService.createInstance(McpLanguageFeatures));

		const model = store.add(createTextModel(JSON.stringify({
			[options.serversKey ?? 'mcpServers']: {
				local: { command: 'node', env: { TOKEN: '${MY_TOKEN}' } },
				remote: { url: 'https://example.com/mcp', oauthClientId: 'client' },
			},
		}, undefined, '\t'), null, undefined, options.uri ?? configUri));

		return {
			markerService,
			async provide() {
				const [provider] = languageFeaturesService.codeLensProvider.all(model);
				const list = await provider.provideCodeLenses(model, CancellationToken.None);
				list?.dispose?.();
				return list?.lenses.map(lens => ({ line: lens.range.startLineNumber, title: lens.command?.title, tooltip: lens.command?.tooltip, args: lens.command?.arguments }));
			},
		};
	}

	test('shows controls for servers discovered from the Copilot CLI configuration', async () => {
		const collection = { id: 'copilot.null', discoverySource: ExternalDiscoverySource.Copilot, presentation: { origin: configUri } } as Partial<McpCollectionDefinition> as McpCollectionDefinition;
		const server = new class extends mock<IMcpServer>() {
			override readonly collection = collection;
			override readonly definition = { id: 'copilot.null.local', label: 'local' };
			override readonly enablement = constObservable(ContributionEnablementState.EnabledProfile);
			override readonly connectionState = constObservable<McpConnectionState>({ state: McpConnectionState.Kind.Stopped });
			override readonly tools = constObservable([]);
			override readonly prompts = constObservable([]);
			override readDefinitions() {
				return constObservable({ server: undefined, collection: undefined });
			}
		}();
		const { provide, markerService } = setup({ collections: [collection], servers: [server] });

		assert.deepStrictEqual({ lenses: await provide(), markers: markerService.read({ resource: configUri }) }, {
			lenses: [
				{ line: 3, title: '$(debug-start) Start', tooltip: undefined, args: ['copilot.null.local', { autoTrustChanges: true }] },
				{ line: 3, title: 'More...', tooltip: undefined, args: ['copilot.null.local'] },
			],
			markers: [],
		});
	});

	test('shows agent host controls for servers from this file, naming the session', async () => {
		const agentHostSession = URI.parse('agent-host-copilotcli:/session-1');
		const server = (id: string, sourceUri: URI): AgentHostMcpServer => ({
			id, name: 'local', sourceUri, enabled: true, status: McpServerStatus.Ready, state: { kind: McpServerStatus.Ready },
			async setEnabled() { }, start: async () => { }, stop: async () => { },
		});
		const collection = { id: 'copilot.null', discoverySource: ExternalDiscoverySource.Copilot, presentation: { origin: configUri } } as Partial<McpCollectionDefinition> as McpCollectionDefinition;
		const pluginServer = server('plugin/local', URI.file('/plugins/p/.mcp.json'));
		const provideFor = (agentHostServers: AgentHostMcpServer[]) => setup({ collections: [collection], agentHostSession, agentHostServers }).provide();

		const tooltip = 'Applies to the session "Fix the build"';
		assert.deepStrictEqual({
			fromThisFile: await provideFor([pluginServer, server('user/local', configUri)]),
			onlyFromOtherSource: await provideFor([pluginServer]),
		}, {
			fromThisFile: [
				{ line: 3, title: '$(check) Running', tooltip, args: [agentHostSession, 'user/local'] },
				{ line: 3, title: 'Stop', tooltip, args: [{ agentHostSession, serverId: 'user/local' }] },
				{ line: 3, title: 'More...', tooltip, args: [agentHostSession, 'user/local'] },
			],
			onlyFromOtherSource: [],
		});
	});

	test('does not report VS Code variables in the Copilot CLI .mcp.json, but does in native VS Code configs', async () => {
		const repoConfig = setup({ uri: URI.file('/repo/.mcp.json') });
		const nativeConfig = setup({ uri: URI.file('/repo/.vscode/mcp.json'), mcpConfigPath: { id: 'ws', key: 'workspaceFolderValue', label: 'ws', scope: StorageScope.WORKSPACE, target: ConfigurationTarget.WORKSPACE_FOLDER, order: 0, uri: URI.file('/repo/.vscode/mcp.json') }, serversKey: 'servers' });
		await Promise.all([repoConfig.provide(), nativeConfig.provide()]);
		assert.deepStrictEqual({
			repoMcpJson: repoConfig.markerService.read({ resource: URI.file('/repo/.mcp.json') }).length,
			native: nativeConfig.markerService.read({ resource: URI.file('/repo/.vscode/mcp.json') }).length,
		}, { repoMcpJson: 0, native: 1 });
	});

	test('ignores other files with the same name', async () => {
		const { provide } = setup({ copilotGlobalResource: URI.file('/elsewhere/mcp-config.json') });
		assert.strictEqual(await provide(), undefined);
	});
});
