/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../../../base/common/async.js';
import { errorHandler, setUnexpectedErrorHandler } from '../../../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { MarkdownString } from '../../../../../../base/common/htmlContent.js';
import { autorun, ISettableObservable, observableValue, waitForState } from '../../../../../../base/common/observable.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { runWithFakedTimers } from '../../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IConfigurationChangeEvent, IConfigurationService, ConfigurationTarget } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { ExtensionIdentifier } from '../../../../../../platform/extensions/common/extensions.js';
import { IMcpServerIdentity } from '../../../../../../platform/mcp/common/allowedMcpServers.js';
import { IAllowedMcpServersService, mcpAccessConfig, McpAccessValue } from '../../../../../../platform/mcp/common/mcpManagement.js';
import { McpServerType } from '../../../../../../platform/mcp/common/mcpPlatformTypes.js';
import { McpResourceFormat } from '../../../../../../platform/mcp/common/mcpWorkspaceConfiguration.js';
import { COPILOT_STRICT_PLUGIN_ONLY_CUSTOMIZATION_CONFIG } from '../../../../../../platform/policy/common/copilotManagedSettings.js';
import { StorageScope } from '../../../../../../platform/storage/common/storage.js';
import { AgentHostMcpServerApplicability, AgentHostMcpServerDelivery, AgentHostMcpServerEnablementState, AgentHostMcpServerSourceKind, AgentHostMcpSupportReason, assessMcpServersForCopilotAgentHost, COPILOT_CHAT_GITHUB_MCP_COLLECTION_ID, IAgentHostInstalledMcpServer, IAgentHostMcpServerSupport, IAgentHostMcpServerSupportSnapshot, mergeInstalledMcpServersIntoAgentHostSupportAssessment, resolveMcpServersForAgentHostDelivery } from '../../../browser/agentSessions/agentHost/agentHostMcpServerSupport.js';
import { AgentHostMcpServerSupportScope, createCustomizationMcpServerCompatibilityScope, getMcpCompatibilityDetail, IAgentHostMcpServerSupportScope } from '../../../browser/agentSessions/agentHost/agentHostMcpServerSupportScope.js';
import { ContributionEnablementState } from '../../../common/enablement.js';
import { AICustomizationSources } from '../../../common/aiCustomizationWorkspaceService.js';
import { ExternalDiscoverySource } from '../../../../mcp/common/mcpConfiguration.js';
import { IMcpConfigPath, IMcpServer, IMcpService, IMcpWorkbenchService, IWorkbenchMcpServer, LazyCollectionState, McpCollectionDefinition, McpCollectionProvenance, McpServerDefinition, McpServerEnablementState, McpServerLaunch, McpServerTransportStdio, McpServerTransportType, McpServerTrust } from '../../../../mcp/common/mcpTypes.js';
import { IConfigurationResolverService } from '../../../../../services/configurationResolver/common/configurationResolver.js';
import { ConfigurationResolverExpression } from '../../../../../services/configurationResolver/common/configurationResolverExpression.js';
import { IWorkbenchLocalMcpServer } from '../../../../../services/mcp/common/mcpWorkbenchManagementService.js';

class TestMcpSupportConfigurationService extends TestConfigurationService {
	setAndFire(section: string, value: unknown): void {
		void this.setUserConfiguration(section, value);
		const event: IConfigurationChangeEvent = {
			source: ConfigurationTarget.USER,
			affectedKeys: new Set([section]),
			change: { keys: [section], overrides: [] },
			affectsConfiguration: candidate => candidate === section,
		};
		this.onDidChangeConfigurationEmitter.fire(event);
	}

	dispose(): void {
		this.onDidChangeConfigurationEmitter.dispose();
	}
}

suite('agentHostMcpServerSupport', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('describes property removals as requiring confirmation', () => {
		assert.deepStrictEqual({
			dev: getMcpCompatibilityDetail(AgentHostMcpSupportReason.DevelopmentModeIgnored),
			sandbox: getMcpCompatibilityDetail(AgentHostMcpSupportReason.SandboxConfigurationIgnored),
		}, {
			dev: 'Development mode isn\'t supported. Migrating removes dev.',
			sandbox: 'Per-server sandboxing isn\'t supported. Migrating removes sandboxEnabled.',
		});
	});

	test('projects applicable support into the harness compatibility contract', () => {
		const base = {
			collectionId: 'collection',
			source: {
				group: undefined,
				kind: AgentHostMcpServerSourceKind.Unknown,
				label: 'Unknown',
				collectionUri: undefined,
				definitionLocation: undefined,
				remoteAuthority: null,
				extensionId: undefined,
				pluginUri: undefined,
			},
			enablement: { enabled: true, state: AgentHostMcpServerEnablementState.EnabledProfile },
			delivery: AgentHostMcpServerDelivery.Unknown,
		} satisfies Omit<IAgentHostMcpServerSupport, 'id' | 'name' | 'applicability' | 'compatibility'>;
		const snapshot: IAgentHostMcpServerSupportSnapshot = {
			servers: [
				{ ...base, id: 'partial', name: 'Partial', applicability: AgentHostMcpServerApplicability.Applicable, compatibility: { kind: 'partiallySupported', reasons: [AgentHostMcpSupportReason.EnvironmentFileIgnored, AgentHostMcpSupportReason.WorkingDirectoryNotPortable] } },
				{ ...base, id: 'unsupported', name: 'Unsupported', applicability: AgentHostMcpServerApplicability.Unknown, compatibility: { kind: 'unsupported', reasons: [AgentHostMcpSupportReason.UnsupportedSourceLocation] } },
				{ ...base, id: 'outside', name: 'Outside', applicability: AgentHostMcpServerApplicability.OutsideCurrentScope, compatibility: { kind: 'unknown', reasons: [AgentHostMcpSupportReason.SourceUnknown] } },
			],
			discoveryComplete: true,
			coverage: { restrictedByMcpAccess: false, restrictedByCustomizationPolicy: false },
		};
		let disposed = false;
		const scope: IAgentHostMcpServerSupportScope = {
			support: observableValue('support', snapshot),
			isResolved: observableValue('isResolved', true),
			whenResolved: () => Promise.resolve(),
			dispose: () => { disposed = true; },
		};
		const projected = store.add(createCustomizationMcpServerCompatibilityScope(Event.None, () => [], () => scope));
		const servers = projected.servers.get();
		const isResolved = projected.isResolved.get();
		projected.dispose();

		assert.deepStrictEqual({ servers, isResolved, disposed }, {
			servers: [
				{
					id: 'partial',
					kind: 'partiallySupported',
					details: [
						'Environment files are not supported by the Copilot harness.\nTo migrate this server, move required variables from the environment file into the server env configuration.',
						'Working directory settings cannot be migrated to the workspace root .mcp.json file.\nTo migrate this server, remove the cwd property.',
					],
				},
				{ id: 'unsupported', kind: 'unsupported', details: ['The current configuration location for this server is not supported by the Copilot harness.\nTo migrate this server, move its configuration to the workspace root .mcp.json file.'] },
			],
			isResolved: true,
			disposed: true,
		});
	});

	test('refreshes compatibility for late session roots without reacquiring unchanged scopes', async () => {
		const root = URI.file('/workspace-a');
		let roots: readonly URI[] = [];
		const onDidChange = store.add(new Emitter<void>());
		const serverOptions = {
			id: 'mcp.config.ws0.partial',
			collectionId: 'mcp.config.ws0',
			provenance: McpCollectionProvenance.WorkspaceFolderConfiguration,
			configTarget: ConfigurationTarget.WORKSPACE_FOLDER,
			collectionOrigin: URI.joinPath(root, '.vscode/mcp.json'),
		};
		const mcpService = new class extends mock<IMcpService>() {
			override readonly servers = observableValue<readonly IMcpServer[]>('mcpServers', [
				makeMcpServer({ ...serverOptions, launch: { ...stdioLaunch(), envFile: URI.joinPath(root, '.env').fsPath } }),
			]);
			override readonly lazyCollectionState = observableValue('lazyCollectionState', { state: LazyCollectionState.AllKnown, collections: [] });
		}();
		const mcpWorkbenchService = new class extends mock<IMcpWorkbenchService>() {
			override readonly local: IWorkbenchMcpServer[] = [];
			override readonly onChange = Event.None;
			override readonly whenInitialLocalMcpServersLoaded = Promise.resolve();
		}();
		const configurationService = store.add(new TestMcpSupportConfigurationService());
		const acquiredScopes: IAgentHostMcpServerSupportScope[] = [];
		const acquiredRoots: string[][] = [];
		const releasedRoots: string[][] = [];
		const projected = store.add(createCustomizationMcpServerCompatibilityScope(onDidChange.event, () => roots, scopeRoots => {
			const rootStrings = scopeRoots.map(root => root.toString());
			const owner = new AgentHostMcpServerSupportScope(
				'agent-host-copilotcli',
				scopeRoots,
				null,
				() => releasedRoots.push(rootStrings),
				mcpService,
				mcpWorkbenchService,
				makeConfigurationResolverService(),
				configurationService,
				makeAllowedMcpServersService(),
			);
			const scope = owner.acquire();
			acquiredScopes.push(scope);
			acquiredRoots.push(rootStrings);
			return scope;
		}));
		const initiallyResolved = projected.isResolved.get();
		await acquiredScopes[0].whenResolved();
		const initial = projected.servers.get();

		roots = [root];
		onDidChange.fire();
		await acquiredScopes[1].whenResolved();
		const afterSessionSnapshot = projected.servers.get();

		roots = [URI.file('/workspace-a')];
		onDidChange.fire();
		const scopesAfterUnchangedRoots = acquiredScopes.length;

		mcpService.servers.set([makeMcpServer(serverOptions)], undefined);
		await acquiredScopes[1].whenResolved();
		const afterSupportChange = projected.servers.get();

		roots = [URI.file('/workspace-b')];
		onDidChange.fire();
		await acquiredScopes[2].whenResolved();
		const afterRootChange = projected.servers.get();

		projected.dispose();
		roots = [root];
		onDidChange.fire();

		assert.deepStrictEqual({
			initiallyResolved,
			initial,
			afterSessionSnapshot,
			scopesAfterUnchangedRoots,
			afterSupportChange,
			afterRootChange,
			acquiredRoots,
			releasedRoots,
		}, {
			initiallyResolved: false,
			initial: [],
			afterSessionSnapshot: [{
				id: serverOptions.id,
				kind: 'partiallySupported',
				details: ['Environment files are not supported by the Copilot harness.\nTo migrate this server, move required variables from the environment file into the server env configuration.'],
			}],
			scopesAfterUnchangedRoots: 2,
			afterSupportChange: [{ id: serverOptions.id, kind: 'supported', details: undefined }],
			afterRootChange: [],
			acquiredRoots: [[], [root.toString()], [URI.file('/workspace-b').toString()]],
			releasedRoots: [[], [root.toString()], [URI.file('/workspace-b').toString()]],
		});
	});

	test('classifies supported delivery paths and source locations', async () => {
		const root = URI.file('/workspace');
		const servers = [
			makeMcpServer({
				id: 'mcp.config.usrlocal.user',
				collectionId: 'mcp.config.usrlocal',
				provenance: McpCollectionProvenance.UserProfile,
			}),
			makeMcpServer({
				id: 'workspace-dot-mcp.0.root',
				collectionId: 'workspace-dot-mcp.0',
				provenance: McpCollectionProvenance.WorkspaceDotMcp,
				configTarget: ConfigurationTarget.WORKSPACE_FOLDER,
				collectionOrigin: URI.joinPath(root, '.mcp.json'),
			}),
			makeMcpServer({
				id: 'plugin.test/server',
				collectionId: 'plugin.file:///plugin',
				provenance: McpCollectionProvenance.Plugin,
				collectionOrigin: URI.file('/plugin/.mcp.json'),
			}),
			makeMcpServer({
				id: 'extension.server',
				collectionId: 'publisher.extension/provider',
				provenance: McpCollectionProvenance.Extension,
				collectionSource: new ExtensionIdentifier('publisher.extension'),
			}),
			makeMcpServer({
				id: 'github',
				collectionId: COPILOT_CHAT_GITHUB_MCP_COLLECTION_ID,
				provenance: McpCollectionProvenance.Extension,
				collectionSource: new ExtensionIdentifier('github.copilot-chat'),
			}),
		];

		const result = await assess(servers, [root]);

		assert.deepStrictEqual(result.servers.map(server => ({
			name: server.name,
			source: server.source.kind,
			delivery: server.delivery,
			compatibility: server.compatibility.kind,
		})), [
			{ name: 'mcp.config.usrlocal.user', source: AgentHostMcpServerSourceKind.UserProfile, delivery: AgentHostMcpServerDelivery.ClientForwarded, compatibility: 'supported' },
			{ name: 'workspace-dot-mcp.0.root', source: AgentHostMcpServerSourceKind.WorkspaceDotMcp, delivery: AgentHostMcpServerDelivery.RuntimeDiscovered, compatibility: 'supported' },
			{ name: 'plugin.test/server', source: AgentHostMcpServerSourceKind.AgentPlugin, delivery: AgentHostMcpServerDelivery.AgentPlugin, compatibility: 'supported' },
			{ name: 'extension.server', source: AgentHostMcpServerSourceKind.Extension, delivery: AgentHostMcpServerDelivery.ClientForwarded, compatibility: 'supported' },
			{ name: 'github', source: AgentHostMcpServerSourceKind.Extension, delivery: AgentHostMcpServerDelivery.ProviderBuiltIn, compatibility: 'supported' },
		]);
	});

	for (const windowRemoteAuthority of [null, 'ssh-remote+devbox']) {
		for (const sessionType of ['agent-host-copilotcli', 'remote-ssh-remote+devbox-copilotcli', 'agent-host-claude']) {
			test(`Copilot-home delivery for ${sessionType} in window ${windowRemoteAuthority}`, async () => {
				const isRuntimeDiscovered = (remoteAuthority: string | null) => sessionType === 'agent-host-copilotcli' && remoteAuthority === windowRemoteAuthority;
				const authorities = [null, 'ssh-remote+devbox', 'ssh-remote+other'];
				const servers = authorities.map(remoteAuthority => makeMcpServer({
					id: `copilot.${remoteAuthority}.server`,
					collectionId: `copilot.${remoteAuthority}`,
					provenance: McpCollectionProvenance.ExternalConfiguration,
					discoverySource: ExternalDiscoverySource.Copilot,
					remoteAuthority,
					collectionOrigin: URI.file('/custom/copilot/mcp-config.json'),
				}));

				const result = await resolveMcpServersForAgentHostDelivery(servers, makeConfigurationResolverService(), makeAllowedMcpServersService(), sessionType, [], windowRemoteAuthority);

				assert.deepStrictEqual(result.map(({ source, delivery, compatibility }) => ({
					kind: source.kind,
					group: source.group,
					remoteAuthority: source.remoteAuthority,
					delivery,
					compatibility,
				})), authorities.map(remoteAuthority => ({
					kind: AgentHostMcpServerSourceKind.CopilotHome,
					group: AICustomizationSources.user,
					remoteAuthority,
					delivery: isRuntimeDiscovered(remoteAuthority) ? AgentHostMcpServerDelivery.RuntimeDiscovered : AgentHostMcpServerDelivery.NotDelivered,
					compatibility: isRuntimeDiscovered(remoteAuthority) ? { kind: 'supported' } : { kind: 'unsupported', reasons: [AgentHostMcpSupportReason.CopilotHomeNotForwarded] },
				})));
			});
		}
	}

	test('does not deliver unsupported configurations', async () => {
		const root = URI.file('/workspace');
		const servers = [
			makeMcpServer({
				id: 'mcp.config.ws0.input',
				collectionId: 'mcp.config.ws0',
				provenance: McpCollectionProvenance.WorkspaceFolderConfiguration,
				configTarget: ConfigurationTarget.WORKSPACE_FOLDER,
				collectionOrigin: URI.joinPath(root, '.vscode', 'mcp.json'),
				launch: stdioLaunch('${input:token}'),
			}),
			makeMcpServer({
				id: 'mcp.config.usrlocal.folder',
				collectionId: 'mcp.config.usrlocal',
				provenance: McpCollectionProvenance.UserProfile,
				launch: stdioLaunch('${workspaceFolder}'),
			}),
			makeMcpServer({
				id: 'mcp.config.usrlocal.input',
				collectionId: 'mcp.config.usrlocal',
				provenance: McpCollectionProvenance.UserProfile,
				launch: { ...stdioLaunch(), env: { TOOL_PATH: '${input:TOOL_PATH}', LITERAL_VAR: '1' } },
			}),
			makeMcpServer({
				id: 'mcp.config.workspace.workspace',
				collectionId: 'mcp.config.workspace',
				provenance: McpCollectionProvenance.WorkspaceConfiguration,
				configTarget: ConfigurationTarget.WORKSPACE,
				collectionOrigin: URI.file('/workspace.code-workspace'),
			}),
		];

		const result = await assess(servers, [root]);

		assert.deepStrictEqual(result.servers.map(server => ({
			name: server.name,
			delivery: server.delivery,
			compatibility: server.compatibility,
		})), [
			{
				name: 'mcp.config.ws0.input',
				delivery: AgentHostMcpServerDelivery.NotDelivered,
				compatibility: { kind: 'unsupported', reasons: [AgentHostMcpSupportReason.RequiresUserInteraction] },
			},
			{
				name: 'mcp.config.usrlocal.folder',
				delivery: AgentHostMcpServerDelivery.NotDelivered,
				compatibility: { kind: 'unsupported', reasons: [AgentHostMcpSupportReason.UnresolvedConfiguration] },
			},
			{
				name: 'mcp.config.usrlocal.input',
				delivery: AgentHostMcpServerDelivery.NotDelivered,
				compatibility: { kind: 'unsupported', reasons: [AgentHostMcpSupportReason.RequiresUserInteraction] },
			},
			{
				name: 'mcp.config.workspace.workspace',
				delivery: AgentHostMcpServerDelivery.NotDelivered,
				compatibility: { kind: 'unsupported', reasons: [AgentHostMcpSupportReason.UnsupportedSourceLocation] },
			},
		]);
	});

	test('blocks client-forwarded servers denied by MCP server policy', async () => {
		const servers = [
			makeMcpServer({
				id: 'extension.denied',
				collectionId: 'publisher.extension/provider',
				provenance: McpCollectionProvenance.Extension,
				collectionSource: new ExtensionIdentifier('publisher.extension'),
				launch: stdioLaunch('--denied'),
			}),
			makeMcpServer({
				id: 'extension.allowed',
				collectionId: 'publisher.extension/provider',
				provenance: McpCollectionProvenance.Extension,
				collectionSource: new ExtensionIdentifier('publisher.extension'),
				launch: stdioLaunch('--allowed'),
			}),
		];
		const allowedMcpServersService = makeAllowedMcpServersService(identity =>
			identity.command?.[1] === '--denied' ? new MarkdownString('Blocked by policy') : true,
		);

		const result = await assess(servers, [], allowedMcpServersService);

		assert.deepStrictEqual(result.servers.map(server => ({
			name: server.name,
			delivery: server.delivery,
			compatibility: server.compatibility,
		})), [
			{
				name: 'extension.denied',
				delivery: AgentHostMcpServerDelivery.NotDelivered,
				compatibility: { kind: 'unsupported', reasons: [AgentHostMcpSupportReason.BlockedByPolicy] },
			},
			{
				name: 'extension.allowed',
				delivery: AgentHostMcpServerDelivery.ClientForwarded,
				compatibility: { kind: 'supported' },
			},
		]);
	});

	test('uses discovery metadata to distinguish external user and workspace configurations', async () => {
		const root = URI.file('/workspace');
		const result = await assess([
			makeMcpServer({
				id: 'cursor-global',
				collectionId: 'cursor-global',
				provenance: McpCollectionProvenance.ExternalConfiguration,
				discoverySource: ExternalDiscoverySource.CursorGlobal,
			}),
			makeMcpServer({
				id: 'cursor-workspace.0',
				collectionId: 'cursor-workspace.0',
				provenance: McpCollectionProvenance.ExternalConfiguration,
				discoverySource: ExternalDiscoverySource.CursorWorkspace,
				configTarget: ConfigurationTarget.WORKSPACE_FOLDER,
				collectionOrigin: URI.joinPath(root, '.cursor', 'mcp.json'),
			}),
		], [root]);

		assert.deepStrictEqual(result.servers.map(server => ({
			source: server.source.kind,
			applicability: server.applicability,
			delivery: server.delivery,
			compatibility: server.compatibility,
		})), [
			{
				source: AgentHostMcpServerSourceKind.CursorUser,
				applicability: AgentHostMcpServerApplicability.Applicable,
				delivery: AgentHostMcpServerDelivery.ClientForwarded,
				compatibility: { kind: 'supported' },
			},
			{
				source: AgentHostMcpServerSourceKind.CursorWorkspace,
				applicability: AgentHostMcpServerApplicability.Applicable,
				delivery: AgentHostMcpServerDelivery.NotDelivered,
				compatibility: { kind: 'unsupported', reasons: [AgentHostMcpSupportReason.UnsupportedSourceLocation] },
			},
		]);
	});

	test('keeps scope applicability separate from configuration compatibility', async () => {
		const server = makeMcpServer({
			id: 'mcp.config.ws0.server',
			collectionId: 'mcp.config.ws0',
			provenance: McpCollectionProvenance.WorkspaceFolderConfiguration,
			configTarget: ConfigurationTarget.WORKSPACE_FOLDER,
			collectionOrigin: URI.file('/workspace-a/.vscode/mcp.json'),
		});

		const outside = await assess([server], [URI.file('/workspace-b')]);
		const unavailable = await assess([server], undefined);

		assert.deepStrictEqual({
			outside: {
				applicability: outside.servers[0].applicability,
				delivery: outside.servers[0].delivery,
				compatibility: outside.servers[0].compatibility,
			},
			unavailable: {
				applicability: unavailable.servers[0].applicability,
				delivery: unavailable.servers[0].delivery,
				compatibility: unavailable.servers[0].compatibility,
			},
		}, {
			outside: {
				applicability: AgentHostMcpServerApplicability.OutsideCurrentScope,
				delivery: AgentHostMcpServerDelivery.NotDelivered,
				compatibility: { kind: 'supported' },
			},
			unavailable: {
				applicability: AgentHostMcpServerApplicability.Unknown,
				delivery: AgentHostMcpServerDelivery.Unknown,
				compatibility: { kind: 'supported' },
			},
		});
	});

	test('reports configuration features dropped by the Copilot delivery chain', async () => {
		const server = makeMcpServer({
			id: 'mcp.config.usrlocal.partial',
			collectionId: 'mcp.config.usrlocal',
			provenance: McpCollectionProvenance.UserProfile,
			launch: {
				...stdioLaunch(),
				envFile: '/workspace/.env',
				sandbox: { network: { allowedDomains: ['example.com'] } },
			},
			sandboxEnabled: true,
			devMode: { watch: '**/*.ts' },
		});

		const result = await assess([server], []);

		assert.deepStrictEqual(result.servers[0].compatibility, {
			kind: 'partiallySupported',
			reasons: [
				AgentHostMcpSupportReason.EnvironmentFileIgnored,
				AgentHostMcpSupportReason.SandboxConfigurationIgnored,
				AgentHostMcpSupportReason.DevelopmentModeIgnored,
			],
		});
	});

	test('reports an explicit working directory as partially supported', async () => {
		const server = makeMcpServer({
			id: 'mcp.config.ws0.cwd',
			collectionId: 'mcp.config.ws0',
			provenance: McpCollectionProvenance.WorkspaceFolderConfiguration,
			launch: {
				...stdioLaunch(),
				cwd: '/workspace',
			},
			collectionOrigin: URI.file('/workspace/.vscode/mcp.json'),
		});

		const result = await assess([server], [URI.file('/workspace')]);

		assert.deepStrictEqual(result.servers[0].compatibility, {
			kind: 'partiallySupported',
			reasons: [AgentHostMcpSupportReason.WorkingDirectoryNotPortable],
		});
	});

	test('reports SSE transport as partially supported and gallery or version metadata as supported', async () => {
		const result = await assess([
			makeMcpServer({
				id: 'mcp.config.ws0.sse',
				collectionId: 'mcp.config.ws0',
				provenance: McpCollectionProvenance.WorkspaceFolderConfiguration,
				launch: {
					type: McpServerTransportType.HTTP,
					transport: 'sse',
					uri: URI.parse('https://example.com/mcp'),
					headers: [],
				},
				collectionOrigin: URI.file('/workspace/.vscode/mcp.json'),
			}),
			makeMcpServer({
				id: 'mcp.config.ws0.gallery',
				collectionId: 'mcp.config.ws0',
				provenance: McpCollectionProvenance.WorkspaceFolderConfiguration,
				gallery: true,
				collectionOrigin: URI.file('/workspace/.vscode/mcp.json'),
			}),
			makeMcpServer({
				id: 'mcp.config.ws0.version',
				collectionId: 'mcp.config.ws0',
				provenance: McpCollectionProvenance.WorkspaceFolderConfiguration,
				version: '1.0.0',
				collectionOrigin: URI.file('/workspace/.vscode/mcp.json'),
			}),
			makeMcpServer({
				id: 'mcp.config.ws0.gallery-version',
				collectionId: 'mcp.config.ws0',
				provenance: McpCollectionProvenance.WorkspaceFolderConfiguration,
				gallery: 'https://registry.example',
				version: '1.0.0',
				collectionOrigin: URI.file('/workspace/.vscode/mcp.json'),
			}),
			makeMcpServer({
				id: 'mcp.config.ws0.gallery-disabled-version',
				collectionId: 'mcp.config.ws0',
				provenance: McpCollectionProvenance.WorkspaceFolderConfiguration,
				gallery: false,
				version: '1.0.0',
				collectionOrigin: URI.file('/workspace/.vscode/mcp.json'),
			}),
		], [URI.file('/workspace')]);

		assert.deepStrictEqual(result.servers.map(server => server.compatibility), [
			{
				kind: 'partiallySupported',
				reasons: [AgentHostMcpSupportReason.SseTransportNotPortable],
			},
			{ kind: 'supported' },
			{ kind: 'supported' },
			{ kind: 'supported' },
			{ kind: 'supported' },
		]);
	});

	test('preserves OAuth client ID in projected configuration for HTTP MCP servers', async () => {
		const result = await assess([
			makeMcpServer({
				id: 'mcp.config.usrlocal.oauth',
				collectionId: 'mcp.config.usrlocal',
				provenance: McpCollectionProvenance.UserProfile,
				launch: {
					type: McpServerTransportType.HTTP,
					uri: URI.parse('https://example.com/mcp'),
					headers: [['X-Custom', 'header']],
					oauth: { clientId: 'test-client-id' },
				},
			}),
			makeMcpServer({
				id: 'mcp.config.usrlocal.oauth-managed',
				collectionId: 'mcp.config.usrlocal',
				provenance: McpCollectionProvenance.UserProfile,
				launch: {
					type: McpServerTransportType.HTTP,
					uri: URI.parse('https://example.com/mcp'),
					headers: [],
					oauth: { clientId: 'test-client-id', enterpriseManaged: true },
				},
			}),
		], []);

		assert.deepStrictEqual(result.servers[0].projectedConfiguration, {
			type: McpServerType.REMOTE,
			transport: 'http',
			url: 'https://example.com/mcp',
			headers: { 'X-Custom': 'header' },
			oauth: { clientId: 'test-client-id' },
		});
		assert.deepStrictEqual(result.servers[0].compatibility, {
			kind: 'supported',
		});

		assert.deepStrictEqual(result.servers[1].compatibility, {
			kind: 'partiallySupported',
			reasons: [AgentHostMcpSupportReason.OAuthClientConfigurationIgnored],
		});
	});

	test('reports runtime server enablement separately from compatibility', async () => {
		const result = await assess([
			makeMcpServer({
				id: 'mcp.config.usrlocal.disabled',
				collectionId: 'mcp.config.usrlocal',
				provenance: McpCollectionProvenance.UserProfile,
				enablement: ContributionEnablementState.DisabledWorkspace,
			}),
		], []);

		assert.deepStrictEqual(result.servers[0], {
			id: 'mcp.config.usrlocal.disabled',
			name: 'mcp.config.usrlocal.disabled',
			collectionId: 'mcp.config.usrlocal',
			source: {
				group: 'user',
				kind: AgentHostMcpServerSourceKind.UserProfile,
				label: 'mcp.config.usrlocal',
				collectionUri: undefined,
				definitionLocation: undefined,
				remoteAuthority: null,
				extensionId: undefined,
				pluginUri: undefined,
			},
			enablement: {
				enabled: false,
				state: AgentHostMcpServerEnablementState.DisabledWorkspace,
			},
			applicability: AgentHostMcpServerApplicability.Applicable,
			delivery: AgentHostMcpServerDelivery.ClientForwarded,
			compatibility: { kind: 'supported' },
			projectedConfiguration: {
				type: McpServerType.LOCAL,
				command: 'server',
				args: undefined,
				env: undefined,
				envFile: undefined,
				cwd: undefined,
			},
		});
	});

	test('includes access-disabled installed servers omitted from the runtime registry', async () => {
		const root = URI.file('/workspace');
		const initial = await assess([], [root]);
		const result = await mergeInstalledMcpServersIntoAgentHostSupportAssessment(
			initial,
			[{
				id: 'mcp.config.ws0.disabled',
				name: 'disabled',
				label: 'Disabled server',
				configuration: {
					type: McpServerType.LOCAL,
					command: 'server',
				},
				configPath: {
					id: 'ws0',
					key: 'workspaceFolderValue',
					label: 'Workspace Folder',
					scope: StorageScope.WORKSPACE,
					target: ConfigurationTarget.WORKSPACE_FOLDER,
					order: 0,
					uri: URI.joinPath(root, '.vscode', 'mcp.json'),
				},
				sandbox: undefined,
				runtimeState: McpServerEnablementState.DisabledByAccess,
			}],
			makeConfigurationResolverService(),
			[root],
		);

		assert.deepStrictEqual(result, {
			discoveryComplete: true,
			servers: [{
				id: 'mcp.config.ws0.disabled',
				name: 'disabled',
				collectionId: 'mcp.config.ws0',
				source: {
					group: 'local',
					kind: AgentHostMcpServerSourceKind.VscodeWorkspaceFolder,
					label: 'Workspace Folder',
					collectionUri: URI.joinPath(root, '.vscode', 'mcp.json'),
					definitionLocation: undefined,
					remoteAuthority: null,
					extensionId: undefined,
					pluginUri: undefined,
				},
				enablement: {
					enabled: false,
					state: AgentHostMcpServerEnablementState.DisabledByAccess,
				},
				applicability: AgentHostMcpServerApplicability.Applicable,
				delivery: AgentHostMcpServerDelivery.NotDelivered,
				compatibility: { kind: 'supported' },
			}],
		});
	});

	test('reports gallery and version metadata as supported for installed-only servers', async () => {
		const configPath: IMcpConfigPath = {
			id: 'usrlocal',
			key: 'userLocalValue',
			label: 'User',
			scope: StorageScope.PROFILE,
			target: ConfigurationTarget.USER,
			order: 0,
			uri: undefined,
		};
		const installed = (name: string, configuration: IAgentHostInstalledMcpServer['configuration']): IAgentHostInstalledMcpServer => ({
			id: `mcp.config.usrlocal.${name}`,
			name,
			label: name,
			configuration,
			configPath,
			sandbox: undefined,
			runtimeState: McpServerEnablementState.DisabledByAccess,
		});
		const result = await mergeInstalledMcpServersIntoAgentHostSupportAssessment(
			await assess([], []),
			[
				installed('gallery', { type: McpServerType.LOCAL, command: 'server', gallery: true }),
				installed('version', { type: McpServerType.LOCAL, command: 'server', version: '1.0.0' }),
				installed('gallery-version', { type: McpServerType.LOCAL, command: 'server', gallery: 'https://registry.example', version: '1.0.0' }),
				installed('gallery-disabled', { type: McpServerType.LOCAL, command: 'server', gallery: false }),
			],
			makeConfigurationResolverService(),
			[],
		);

		assert.deepStrictEqual(result.servers.map(server => server.compatibility), [
			{ kind: 'supported' },
			{ kind: 'supported' },
			{ kind: 'supported' },
			{ kind: 'supported' },
		]);
	});

	test('uses the same compatibility assessment for registered and access-disabled installed servers', async () => {
		const initial = await assess([
			makeMcpServer({
				id: 'mcp.config.usrlocal.runtime',
				collectionId: 'mcp.config.usrlocal',
				provenance: McpCollectionProvenance.UserProfile,
				launch: {
					...stdioLaunch(),
					envFile: '/workspace/.env',
					sandbox: { network: { allowedDomains: ['example.com'] } },
				},
				sandboxEnabled: true,
				devMode: { watch: '**/*.ts' },
			}),
		], []);
		const result = await mergeInstalledMcpServersIntoAgentHostSupportAssessment(
			initial,
			[{
				id: 'mcp.config.usrlocal.installed',
				name: 'installed',
				label: 'Installed server',
				configuration: {
					type: McpServerType.LOCAL,
					command: 'server',
					envFile: '/workspace/.env',
					sandboxEnabled: true,
					dev: { watch: '**/*.ts' },
				},
				configPath: {
					id: 'usrlocal',
					key: 'userLocalValue',
					label: 'User',
					scope: StorageScope.PROFILE,
					target: ConfigurationTarget.USER,
					order: 0,
					uri: undefined,
				},
				sandbox: { network: { allowedDomains: ['example.com'] } },
				runtimeState: McpServerEnablementState.DisabledByAccess,
			}],
			makeConfigurationResolverService(),
			[],
		);

		assert.deepStrictEqual(result.servers.map(server => server.compatibility), [
			{
				kind: 'partiallySupported',
				reasons: [
					AgentHostMcpSupportReason.EnvironmentFileIgnored,
					AgentHostMcpSupportReason.SandboxConfigurationIgnored,
					AgentHostMcpSupportReason.DevelopmentModeIgnored,
				],
			},
			{
				kind: 'partiallySupported',
				reasons: [
					AgentHostMcpSupportReason.EnvironmentFileIgnored,
					AgentHostMcpSupportReason.SandboxConfigurationIgnored,
					AgentHostMcpSupportReason.DevelopmentModeIgnored,
				],
			},
		]);
	});

	test('retains root provenance for installed-only servers without client forwarding', async () => {
		const root = URI.file('/workspace');
		const result = await mergeInstalledMcpServersIntoAgentHostSupportAssessment(
			await assess([], [root]),
			[{
				id: 'workspace-dot-mcp.0.disabled',
				name: 'disabled',
				label: 'Disabled root server',
				configuration: { type: McpServerType.LOCAL, command: 'server' },
				configPath: {
					id: 'workspace-dot-mcp.0',
					collectionId: 'workspace-dot-mcp.0',
					format: McpResourceFormat.WorkspaceRoot,
					provenance: McpCollectionProvenance.WorkspaceDotMcp,
					key: 'workspaceFolderValue',
					label: 'workspace/.mcp.json',
					scope: StorageScope.WORKSPACE,
					target: ConfigurationTarget.WORKSPACE_FOLDER,
					order: 1,
					uri: URI.joinPath(root, '.mcp.json'),
				},
				sandbox: undefined,
				runtimeState: McpServerEnablementState.DisabledByAccess,
			}],
			makeConfigurationResolverService(),
			[root],
		);
		assert.deepStrictEqual(result.servers.map(server => ({
			id: server.id,
			collectionId: server.collectionId,
			source: server.source.kind,
			delivery: server.delivery,
			enablement: server.enablement,
		})), [{
			id: 'workspace-dot-mcp.0.disabled',
			collectionId: 'workspace-dot-mcp.0',
			source: AgentHostMcpServerSourceKind.WorkspaceDotMcp,
			delivery: AgentHostMcpServerDelivery.NotDelivered,
			enablement: { enabled: false, state: AgentHostMcpServerEnablementState.DisabledByAccess },
		}]);
	});

	test('marks a workspace-folder server shadowed by a same-named server in another folder', async () => {
		const roots = [URI.file('/root-one'), URI.file('/root-two')];
		const workspaceFolderConfigPath = (index: number): IMcpConfigPath => ({
			id: `ws${index}`,
			key: 'workspaceFolderValue',
			label: `root/.vscode/mcp.json`,
			scope: StorageScope.WORKSPACE,
			target: ConfigurationTarget.WORKSPACE_FOLDER,
			order: 0,
			uri: URI.joinPath(roots[index], '.vscode', 'mcp.json'),
			workspaceFolder: { uri: roots[index], name: `root-${index}`, index, toResource: path => URI.joinPath(roots[index], path) },
		});
		const registered: IAgentHostMcpServerSupport = {
			id: 'mcp.config.ws1.demo',
			name: 'demo',
			collectionId: 'mcp.config.ws1',
			source: {
				group: undefined,
				kind: AgentHostMcpServerSourceKind.VscodeWorkspaceFolder,
				label: 'root-two/.vscode/mcp.json',
				collectionUri: URI.joinPath(roots[1], '.vscode', 'mcp.json'),
				definitionLocation: undefined,
				remoteAuthority: null,
				extensionId: undefined,
				pluginUri: undefined,
			},
			enablement: { enabled: true, state: AgentHostMcpServerEnablementState.EnabledProfile },
			applicability: AgentHostMcpServerApplicability.Applicable,
			delivery: AgentHostMcpServerDelivery.ClientForwarded,
			compatibility: { kind: 'supported' },
			projectedConfiguration: { type: McpServerType.LOCAL, command: 'server' },
		};
		const installed = (id: string, name: string, index: number, runtimeState: McpServerEnablementState): IAgentHostInstalledMcpServer => ({
			id,
			name,
			label: name,
			configuration: { type: McpServerType.LOCAL, command: 'server' },
			configPath: workspaceFolderConfigPath(index),
			sandbox: undefined,
			runtimeState,
		});

		const result = await mergeInstalledMcpServersIntoAgentHostSupportAssessment(
			{ servers: [registered], discoveryComplete: true },
			[
				installed('mcp.config.ws0.demo', 'demo', 0, McpServerEnablementState.Disabled),
				installed('mcp.config.ws1.other', 'demo', 1, McpServerEnablementState.Disabled),
				installed('mcp.config.ws0.disabled', 'disabled', 0, McpServerEnablementState.DisabledProfile),
			],
			makeConfigurationResolverService(),
			roots,
		);

		assert.deepStrictEqual(result.servers.slice(1).map(server => ({
			id: server.id,
			delivery: server.delivery,
			shadowedBy: server.shadowedBy,
			projectedConfiguration: server.projectedConfiguration,
		})), [
			{ id: 'mcp.config.ws0.demo', delivery: AgentHostMcpServerDelivery.NotDelivered, shadowedBy: 'mcp.config.ws1.demo', projectedConfiguration: { type: McpServerType.LOCAL, command: 'server', args: undefined, env: undefined, envFile: undefined, cwd: undefined } },
			{ id: 'mcp.config.ws1.other', delivery: AgentHostMcpServerDelivery.NotDelivered, shadowedBy: undefined, projectedConfiguration: undefined },
			{ id: 'mcp.config.ws0.disabled', delivery: AgentHostMcpServerDelivery.NotDelivered, shadowedBy: undefined, projectedConfiguration: undefined },
		]);
	});

	test('reacts to runtime enablement changes', async () => {
		const enablement = observableValue('enablement', ContributionEnablementState.EnabledProfile);
		const server = makeMcpServer({
			id: 'mcp.config.usrlocal.reactive',
			collectionId: 'mcp.config.usrlocal',
			provenance: McpCollectionProvenance.UserProfile,
			enablementObservable: enablement,
		});
		const mcpService = {
			servers: observableValue<readonly IMcpServer[]>('mcpServers', [server]),
			lazyCollectionState: observableValue('lazyCollectionState', { state: LazyCollectionState.AllKnown, collections: [] }),
		} as Partial<IMcpService> as IMcpService;
		const mcpWorkbenchService = {
			local: [],
			onChange: Event.None,
			whenInitialLocalMcpServersLoaded: Promise.resolve(),
		} as Partial<IMcpWorkbenchService> as IMcpWorkbenchService;
		const configurationService = {
			getValue: (section: string) => section === mcpAccessConfig ? McpAccessValue.All : false,
			onDidChangeConfiguration: Event.None,
		} as Partial<IConfigurationService> as IConfigurationService;
		const owner = new AgentHostMcpServerSupportScope(
			'agent-host-copilotcli',
			[],
			null,
			() => { },
			mcpService,
			mcpWorkbenchService,
			makeConfigurationResolverService(),
			configurationService,
			makeAllowedMcpServersService(),
		);
		const scope = store.add(owner.acquire());
		await scope.whenResolved();

		const updated = waitForState(scope.support, snapshot => snapshot.servers[0]?.enablement.state === AgentHostMcpServerEnablementState.DisabledWorkspace);
		enablement.set(ContributionEnablementState.DisabledWorkspace, undefined);

		assert.deepStrictEqual((await updated).servers[0].enablement, {
			enabled: false,
			state: AgentHostMcpServerEnablementState.DisabledWorkspace,
		});
	});

	test('waits for the installed inventory before resolving the initial snapshot', async () => {
		const inventoryReady = new DeferredPromise<void>();
		const readinessRequested = new DeferredPromise<void>();
		let localServers: readonly IWorkbenchMcpServer[] = [];
		const mcpService = {
			servers: observableValue<readonly IMcpServer[]>('mcpServers', []),
			lazyCollectionState: observableValue('lazyCollectionState', { state: LazyCollectionState.AllKnown, collections: [] }),
		} as Partial<IMcpService> as IMcpService;
		const mcpWorkbenchService = {
			get local() { return localServers; },
			onChange: Event.None,
			getMcpConfigPath: getUndefinedMcpConfigPath,
			get whenInitialLocalMcpServersLoaded() {
				readinessRequested.complete();
				return inventoryReady.p;
			},
		} as Partial<IMcpWorkbenchService> as IMcpWorkbenchService;
		const configurationService = {
			getValue: (section: string) => section === mcpAccessConfig ? McpAccessValue.All : false,
			onDidChangeConfiguration: Event.None,
		} as Partial<IConfigurationService> as IConfigurationService;
		const owner = new AgentHostMcpServerSupportScope(
			'agent-host-copilotcli',
			[],
			null,
			() => { },
			mcpService,
			mcpWorkbenchService,
			makeConfigurationResolverService(),
			configurationService,
			makeAllowedMcpServersService(),
		);
		const scope = store.add(owner.acquire());
		await readinessRequested.p;
		const resolvedBeforeInventory = scope.isResolved.get();

		localServers = [{
			name: 'delayed',
			label: 'Delayed server',
			local: {
				id: 'mcp.config.usrlocal.delayed',
				config: {
					type: McpServerType.LOCAL,
					command: 'server',
				},
				rootSandbox: undefined,
			},
			runtimeStatus: { state: McpServerEnablementState.DisabledByAccess },
		} as Partial<IWorkbenchMcpServer> as IWorkbenchMcpServer];
		await inventoryReady.complete();
		await scope.whenResolved();

		assert.deepStrictEqual({
			resolvedBeforeInventory,
			resolvedAfterInventory: scope.isResolved.get(),
			serverIds: scope.support.get().servers.map(server => server.id),
		}, {
			resolvedBeforeInventory: false,
			resolvedAfterInventory: true,
			serverIds: ['mcp.config.usrlocal.delayed'],
		});
	});

	test('marks queued enablement and policy changes unresolved until refreshed', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const enablement = observableValue('enablement', ContributionEnablementState.EnabledProfile);
		const server = makeMcpServer({
			id: 'mcp.config.usrlocal.reactive',
			collectionId: 'mcp.config.usrlocal',
			provenance: McpCollectionProvenance.UserProfile,
			enablementObservable: enablement,
		});
		const mcpService = {
			servers: observableValue<readonly IMcpServer[]>('mcpServers', [server]),
			lazyCollectionState: observableValue('lazyCollectionState', { state: LazyCollectionState.AllKnown, collections: [] }),
		} as Partial<IMcpService> as IMcpService;
		const mcpWorkbenchService = {
			local: [],
			onChange: Event.None,
			whenInitialLocalMcpServersLoaded: Promise.resolve(),
		} as Partial<IMcpWorkbenchService> as IMcpWorkbenchService;
		const configurationService = store.add(new TestMcpSupportConfigurationService({
			[mcpAccessConfig]: McpAccessValue.All,
			[COPILOT_STRICT_PLUGIN_ONLY_CUSTOMIZATION_CONFIG]: false,
		}));
		const owner = new AgentHostMcpServerSupportScope(
			'agent-host-copilotcli',
			[],
			null,
			() => { },
			mcpService,
			mcpWorkbenchService,
			makeConfigurationResolverService(),
			configurationService,
			makeAllowedMcpServersService(),
		);
		const scope = store.add(owner.acquire());
		await scope.whenResolved();
		const initialState = scope.support.get().servers[0].enablement.state;

		enablement.set(ContributionEnablementState.DisabledWorkspace, undefined);
		const unresolvedAfterEnablement = scope.isResolved.get();
		await scope.whenResolved();
		configurationService.setAndFire(COPILOT_STRICT_PLUGIN_ONLY_CUSTOMIZATION_CONFIG, true);
		const unresolvedAfterPolicy = scope.isResolved.get();
		await scope.whenResolved();

		assert.deepStrictEqual({
			initialState,
			unresolvedAfterEnablement,
			stateAfterEnablement: scope.support.get().servers[0].enablement.state,
			unresolvedAfterPolicy,
			coverage: scope.support.get().coverage,
		}, {
			initialState: AgentHostMcpServerEnablementState.EnabledProfile,
			unresolvedAfterEnablement: false,
			stateAfterEnablement: AgentHostMcpServerEnablementState.DisabledWorkspace,
			unresolvedAfterPolicy: false,
			coverage: {
				restrictedByMcpAccess: false,
				restrictedByCustomizationPolicy: true,
			},
		});
	}));

	test('does not publish an assessment superseded while in flight', () => runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 1_000 }, async () => {
		const root = URI.file('/workspace');
		const enablement = observableValue('enablement', ContributionEnablementState.EnabledProfile);
		const server = makeMcpServer({
			id: 'mcp.config.ws0.server',
			collectionId: 'mcp.config.ws0',
			provenance: McpCollectionProvenance.WorkspaceFolderConfiguration,
			configTarget: ConfigurationTarget.WORKSPACE_FOLDER,
			collectionOrigin: URI.joinPath(root, '.vscode', 'mcp.json'),
			launch: stdioLaunch('${workspaceFolder}'),
			enablementObservable: enablement,
		});
		const mcpService = {
			servers: observableValue<readonly IMcpServer[]>('mcpServers', [server]),
			lazyCollectionState: observableValue('lazyCollectionState', { state: LazyCollectionState.AllKnown, collections: [] }),
		} as Partial<IMcpService> as IMcpService;
		const mcpWorkbenchService = {
			local: [],
			onChange: Event.None,
			whenInitialLocalMcpServersLoaded: Promise.resolve(),
		} as Partial<IMcpWorkbenchService> as IMcpWorkbenchService;
		let resolveCalls = 0;
		const firstResolveStarted = new DeferredPromise<void>();
		const releaseFirstResolve = new DeferredPromise<void>();
		const secondResolveStarted = new DeferredPromise<void>();
		const releaseSecondResolve = new DeferredPromise<void>();
		const configurationResolverService = {
			async resolveAsync(_folder: unknown, config: unknown) {
				const call = ++resolveCalls;
				if (call === 1) {
					firstResolveStarted.complete();
					await releaseFirstResolve.p;
				} else {
					secondResolveStarted.complete();
					await releaseSecondResolve.p;
				}
				const expression = ConfigurationResolverExpression.parse(config as object);
				for (const replacement of expression.unresolved()) {
					expression.resolve(replacement, call === 1 ? '/old' : '/new');
				}
				return expression.toObject();
			},
		} as unknown as IConfigurationResolverService;
		const configurationService = store.add(new TestMcpSupportConfigurationService({
			[mcpAccessConfig]: McpAccessValue.All,
			[COPILOT_STRICT_PLUGIN_ONLY_CUSTOMIZATION_CONFIG]: false,
		}));
		const owner = new AgentHostMcpServerSupportScope(
			'agent-host-copilotcli',
			[root],
			null,
			() => { },
			mcpService,
			mcpWorkbenchService,
			configurationResolverService,
			configurationService,
			makeAllowedMcpServersService(),
		);
		const scope = store.add(owner.acquire());
		const publishedStates: AgentHostMcpServerEnablementState[] = [];
		store.add(autorun(reader => {
			const assessedServer = scope.support.read(reader).servers[0];
			if (assessedServer) {
				publishedStates.push(assessedServer.enablement.state);
			}
		}));

		await firstResolveStarted.p;
		enablement.set(ContributionEnablementState.DisabledWorkspace, undefined);
		releaseFirstResolve.complete();
		await secondResolveStarted.p;
		releaseSecondResolve.complete();
		await scope.whenResolved();

		assert.deepStrictEqual({
			resolveCalls,
			publishedStates,
			finalState: scope.support.get().servers[0].enablement.state,
		}, {
			resolveCalls: 2,
			publishedStates: [AgentHostMcpServerEnablementState.DisabledWorkspace],
			finalState: AgentHostMcpServerEnablementState.DisabledWorkspace,
		});
	}));

	test('fails closed after assessment failures and releases disposed waiters', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const server = makeMcpServer({
			id: 'mcp.config.usrlocal.server',
			collectionId: 'mcp.config.usrlocal',
			provenance: McpCollectionProvenance.UserProfile,
		});
		const mcpService = {
			servers: observableValue<readonly IMcpServer[]>('mcpServers', [server]),
			lazyCollectionState: observableValue('lazyCollectionState', { state: LazyCollectionState.AllKnown, collections: [] }),
		} as Partial<IMcpService> as IMcpService;
		let failInventory = false;
		const onChange = store.add(new Emitter<void>());
		const mcpWorkbenchService = {
			get local() {
				if (failInventory) {
					throw new Error('Inventory unavailable');
				}
				return [];
			},
			onChange: onChange.event,
			getMcpConfigPath: getUndefinedMcpConfigPath,
			whenInitialLocalMcpServersLoaded: Promise.resolve(),
		} as Partial<IMcpWorkbenchService> as IMcpWorkbenchService;
		const configurationService = store.add(new TestMcpSupportConfigurationService({
			[mcpAccessConfig]: McpAccessValue.All,
			[COPILOT_STRICT_PLUGIN_ONLY_CUSTOMIZATION_CONFIG]: false,
		}));
		const owner = new AgentHostMcpServerSupportScope(
			'agent-host-copilotcli',
			[],
			null,
			() => { },
			mcpService,
			mcpWorkbenchService,
			makeConfigurationResolverService(),
			configurationService,
			makeAllowedMcpServersService(),
		);
		const scope = store.add(owner.acquire());
		await scope.whenResolved();
		const initialServers = scope.support.get().servers.map(assessedServer => assessedServer.id);
		const originalErrorHandler = errorHandler.getUnexpectedErrorHandler();
		setUnexpectedErrorHandler(() => { /* expected */ });
		try {
			failInventory = true;
			onChange.fire();
			const unresolvedAfterFailureQueued = scope.isResolved.get();
			await scope.whenResolved();
			const failedSnapshot = scope.support.get();

			const neverReady = new DeferredPromise<void>();
			const blockedOwner = new AgentHostMcpServerSupportScope(
				'agent-host-copilotcli',
				[],
				null,
				() => { },
				mcpService,
				{
					local: [],
					onChange: Event.None,
					whenInitialLocalMcpServersLoaded: neverReady.p,
				} as Partial<IMcpWorkbenchService> as IMcpWorkbenchService,
				makeConfigurationResolverService(),
				configurationService,
				makeAllowedMcpServersService(),
			);
			const blockedScope = blockedOwner.acquire();
			const disposedWaiter = blockedScope.whenResolved();
			blockedScope.dispose();
			await disposedWaiter;

			assert.deepStrictEqual({
				initialServers,
				unresolvedAfterFailureQueued,
				failedSnapshot: {
					servers: failedSnapshot.servers,
					discoveryComplete: failedSnapshot.discoveryComplete,
					coverage: failedSnapshot.coverage,
				},
				disposedResolved: blockedScope.isResolved.get(),
			}, {
				initialServers: ['mcp.config.usrlocal.server'],
				unresolvedAfterFailureQueued: false,
				failedSnapshot: {
					servers: [],
					discoveryComplete: false,
					coverage: {
						restrictedByMcpAccess: false,
						restrictedByCustomizationPolicy: false,
					},
				},
				disposedResolved: false,
			});
		} finally {
			setUnexpectedErrorHandler(originalErrorHandler);
		}
	}));

	test('reports incomplete discovery without fabricating unknown servers', async () => {
		const result = await assessMcpServersForCopilotAgentHost(
			[],
			makeConfigurationResolverService(),
			makeAllowedMcpServersService(),
			'agent-host-copilotcli',
			[],
			LazyCollectionState.HasUnknown,
			null,
		);

		assert.deepStrictEqual(result, { servers: [], discoveryComplete: false });
	});

	test('does not expose the Copilot support assessment for another harness', async () => {
		const result = await assessMcpServersForCopilotAgentHost(
			[],
			makeConfigurationResolverService(),
			makeAllowedMcpServersService(),
			'agent-host-claude',
			[],
			LazyCollectionState.AllKnown,
			null,
		);

		assert.strictEqual(result, undefined);
	});
});

function makeMcpServer(options: {
	readonly id: string;
	readonly collectionId: string;
	readonly provenance?: McpCollectionProvenance;
	readonly discoverySource?: ExternalDiscoverySource;
	readonly remoteAuthority?: string | null;
	readonly configTarget?: ConfigurationTarget;
	readonly collectionOrigin?: URI;
	readonly collectionSource?: ExtensionIdentifier;
	readonly launch?: McpServerLaunch;
	readonly sandboxEnabled?: boolean;
	readonly devMode?: McpServerDefinition['devMode'];
	readonly gallery?: McpServerDefinition['gallery'];
	readonly version?: string;
	readonly enablement?: ContributionEnablementState;
	readonly enablementObservable?: ISettableObservable<ContributionEnablementState>;
}): IMcpServer {
	const {
		id,
		collectionId,
		provenance,
		discoverySource,
		remoteAuthority = null,
		configTarget = ConfigurationTarget.USER,
		collectionOrigin,
		collectionSource,
		launch = stdioLaunch(),
		sandboxEnabled,
		devMode,
		gallery,
		version,
		enablement = ContributionEnablementState.EnabledProfile,
		enablementObservable,
	} = options;
	const collection: McpCollectionDefinition = {
		id: collectionId,
		provenance,
		discoverySource,
		label: collectionId,
		remoteAuthority,
		serverDefinitions: observableValue('serverDefinitions', []),
		trustBehavior: McpServerTrust.Kind.Trusted,
		scope: StorageScope.PROFILE,
		configTarget,
		source: collectionSource,
		order: 0,
		presentation: collectionOrigin ? { origin: collectionOrigin } : undefined,
	};
	const definition: McpServerDefinition = {
		id,
		label: id,
		launch,
		cacheNonce: id,
		sandboxEnabled,
		devMode,
		gallery,
		version,
	};
	const definitions = observableValue('definitions', { server: definition, collection });
	return {
		collection: { id: collectionId, label: collectionId, order: 0 },
		definition: { id, label: id },
		enablement: enablementObservable ?? observableValue('enablement', enablement),
		readDefinitions: () => definitions,
	} as unknown as IMcpServer;
}

function stdioLaunch(argument?: string): McpServerTransportStdio {
	return {
		type: McpServerTransportType.Stdio,
		command: 'server',
		args: argument ? [argument] : [],
		env: {},
		envFile: undefined,
		cwd: undefined,
		sandbox: undefined,
	};
}

function makeConfigurationResolverService(resolutions: Record<string, string> = {}): IConfigurationResolverService {
	return {
		async resolveAsync(_folder: unknown, config: unknown) {
			const expression = ConfigurationResolverExpression.parse(config as object);
			for (const replacement of expression.unresolved()) {
				if (Object.prototype.hasOwnProperty.call(resolutions, replacement.id)) {
					expression.resolve(replacement, resolutions[replacement.id]);
				} else if (replacement.name === 'input' || replacement.name === 'command') {
					expression.resolve(replacement, replacement.id);
				}
			}
			return expression.toObject();
		},
	} as unknown as IConfigurationResolverService;
}

function makeAllowedMcpServersService(isServerAllowed: (identity: IMcpServerIdentity) => true | MarkdownString = () => true): IAllowedMcpServersService {
	return {
		_serviceBrand: undefined,
		onDidChangeAllowedMcpServers: Event.None,
		hasManagedAllowlist: false,
		isAllowed: () => true,
		isServerAllowedBeforeResolution: () => true,
		isServerAllowed,
		getServerPolicyVariableValues: () => [],
	};
}

function getUndefinedMcpConfigPath(arg: IWorkbenchLocalMcpServer): IMcpConfigPath | undefined;
function getUndefinedMcpConfigPath(arg: URI): Promise<IMcpConfigPath | undefined>;
function getUndefinedMcpConfigPath(arg: IWorkbenchLocalMcpServer | URI): IMcpConfigPath | undefined | Promise<IMcpConfigPath | undefined> {
	return URI.isUri(arg) ? Promise.resolve(undefined) : undefined;
}

async function assess(
	servers: readonly IMcpServer[],
	roots: readonly URI[] | undefined,
	allowedMcpServersService: IAllowedMcpServersService = makeAllowedMcpServersService(),
) {
	const result = await assessMcpServersForCopilotAgentHost(
		servers,
		makeConfigurationResolverService(),
		allowedMcpServersService,
		'agent-host-copilotcli',
		roots,
		LazyCollectionState.AllKnown,
		null,
	);
	assert.ok(result);
	return result;
}
