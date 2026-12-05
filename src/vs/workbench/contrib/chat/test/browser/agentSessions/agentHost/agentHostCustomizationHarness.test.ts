/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../../../../base/common/event.js';
import { Schemas } from '../../../../../../../base/common/network.js';
import { constObservable, observableValue, waitForState } from '../../../../../../../base/common/observable.js';
import { URI } from '../../../../../../../base/common/uri.js';
import { mock } from '../../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../../base/test/common/utils.js';
import { IAgentPluginInstallation, IAgentPluginUninstallRequest } from '../../../../../../../platform/agentHost/common/agent.js';
import { CustomizationEnablementKind, McpServerStatus } from '../../../../../../../platform/agentHost/common/state/protocol/state.js';
import { ICustomizationMarketplaceResource } from '../../../../../../../platform/customizationMarketplace/common/customizationMarketplaceService.js';
import { IFileService } from '../../../../../../../platform/files/common/files.js';
import { createInMemoryFileService } from '../../../../../../../platform/files/test/common/inMemoryFileService.js';
import { TestInstantiationService } from '../../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../../../../../platform/log/common/log.js';
import { IPathService } from '../../../../../../services/path/common/pathService.js';
import { AgentHostCustomizationHarness, findAgentHostMcpServerInstallation, IAgentHostCustomizationInstallationsOptions, IAgentHostCustomizationManagement, toMcpServer, toPluginInventory } from '../../../../browser/agentSessions/agentHost/agentHostCustomizationHarness.js';
import { IAgentHostCustomizationService } from '../../../../browser/agentSessions/agentHost/agentHostCustomizationService.js';
import { ICustomizationInventory } from '../../../../common/customizationHarness/customizationHarnessTypes.js';
import { CustomizationMcpServerState } from '../../../../common/customizationHarness/customizationMcpServerOperations.js';
import { ICustomizationPlugin, ICustomizationPluginContent } from '../../../../common/customizationHarness/customizationPluginOperations.js';
import { IRecordedCustomizationMarketplaceResource } from '../../../../common/customizationMarketplaceInstallService.js';

type IAgentHostMcpServer = Parameters<typeof toMcpServer>[0];

const inheritedPlugin: IAgentPluginInstallation = { name: 'docs', marketplace: 'awesome', enabled: true, effectiveEnabled: true, repositoryEnabled: null, team: true, version: '1.0.0', description: 'Docs' };
/** Before the chat's session is ready, the runtime reports no activation for the chat. */
const pendingPlugin: IAgentPluginInstallation = { name: 'pending', marketplace: 'awesome', enabled: true, repositoryEnabled: null };
const directPlugin: IAgentPluginInstallation = { name: 'tool', marketplace: '', directSourceId: 'github:owner/tool', enabled: false, repositoryEnabled: true, effectiveEnabled: true };
const managedPlugin: IAgentPluginInstallation = { name: 'policy', marketplace: 'corp', enabled: true, managedDesiredEnabled: true };

suite('AgentHostCustomizationHarness', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('maps runtime plugin installations to harness plugins', () => {
		assert.deepStrictEqual(toPluginInventory({ resolved: true, items: [inheritedPlugin, directPlugin, managedPlugin, pendingPlugin] }), {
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
				enablement: { effective: true, global: true, lockedReason: 'This plugin is managed by your organization.', organizationRequiredEnabled: true },
				removable: false,
			}, {
				id: 'pending@awesome',
				label: 'pending',
				scope: 'user',
				marketplaceId: 'awesome',
				enablement: { effective: true, global: true, workspace: null, lockedReason: 'Plugin enablement is unavailable until this chat\'s session is ready.' },
				removable: true,
			}],
		});
	});

	test('reads what each installed plugin contains once per content revision and publishes it with the plugin', async () => {
		const fileService = createInMemoryFileService(disposables, Schemas.inMemory);
		const pluginUri = URI.from({ scheme: Schemas.inMemory, path: '/plugins/docs' });
		const writeFile = (path: string, content: string) => fileService.writeFile(URI.joinPath(pluginUri, path), VSBuffer.fromString(content));
		await writeFile('.plugin/plugin.json', JSON.stringify({ name: 'docs' }));
		await writeFile('skills/review/SKILL.md', '---\nname: review\ndescription: Reviews docs\n---');
		await writeFile('agents/reviewer.agent.md', '---\nname: reviewer\ndescription: Reviews changes\n---');
		await writeFile('commands/release.md', '# Release');
		await writeFile('automations/triage.automation.md', '---\nversion: 2\nid: triage\nname: Nightly triage\nschedule:\n  kind: manual\n---\nTriage new issues.');
		const changed = disposables.add(new Emitter<void>());
		let installation: IAgentPluginInstallation = { ...inheritedPlugin, resource: pluginUri, contentRevision: 'r1' };
		const management = new class extends mock<IAgentHostCustomizationManagement>() {
			override readonly onDidChange = changed.event;
			override async listPluginInstallations() {
				return [installation];
			}
		}();
		let reads = 0;
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IAgentHostCustomizationService, new class extends mock<IAgentHostCustomizationService>() {
			override readonly onDidChangeCustomizations = Event.None;
		}());
		instantiationService.stub(IFileService, fileService);
		instantiationService.stub(ILogService, new NullLogService());
		instantiationService.stub(IPathService, new class extends mock<IPathService>() {
			override userHome(): URI;
			override userHome(): Promise<URI>;
			override userHome(): URI | Promise<URI> {
				reads++;
				return URI.file('/home/user');
			}
		}());
		const harness = disposables.add(instantiationService.createInstance(AgentHostCustomizationHarness, 'agent-host-copilotcli', {
			management,
			capabilities: constObservable({ pluginManagement: true, catalogManagement: false }),
			mcpConfigurationLabel: 'Copilot',
		}));
		const reference = harness.acquire(URI.parse('agent-host-copilotcli:/session'));
		const plugins = reference.object.plugins.get()!;
		const describe = (inventory: ICustomizationInventory<ICustomizationPlugin>) => inventory.items.map(plugin => ({
			enabled: plugin.enablement.global,
			contents: plugin.contents && Object.fromEntries(Object.entries(plugin.contents).map(([kind, items]: [string, readonly ICustomizationPluginContent[]]) => [kind, items.map(item => item.name)])),
		}));

		const initial = describe(await waitForState(plugins.plugins, inventory => inventory.items[0]?.contents !== undefined));
		// The host keeps the content revision when only activation changes.
		installation = { ...installation, enabled: false };
		changed.fire();
		const afterActivationChange = describe(await waitForState(plugins.plugins, inventory => inventory.items[0]?.enablement.global === false));
		const readsAfterActivationChange = reads;
		await writeFile('skills/deploy/SKILL.md', '---\nname: deploy\ndescription: Deploys docs\n---');
		installation = { ...installation, contentRevision: 'r2' };
		changed.fire();
		const afterContentChange = describe(await waitForState(plugins.plugins, inventory => inventory.items[0]?.contents?.skills.length === 2));
		reference.dispose();

		const contents = { agents: ['reviewer'], skills: ['review'], commands: ['release'], instructions: [], hooks: [], mcpServers: [], automations: ['Nightly triage'] };
		assert.deepStrictEqual({ initial, afterActivationChange, readsAfterActivationChange, afterContentChange, reads }, {
			initial: [{ enabled: true, contents }],
			afterActivationChange: [{ enabled: false, contents }],
			readsAfterActivationChange: 1,
			afterContentChange: [{ enabled: false, contents: { ...contents, skills: ['deploy', 'review'] } }],
			reads: 2,
		});
	});

	test('offers plugin operations once the host advertises them, and routes enablement scopes to the runtime', async () => {
		const calls: [string, boolean | null, 'global' | 'repository'][] = [];
		const management = new class extends mock<IAgentHostCustomizationManagement>() {
			override readonly onDidChange = Event.None;
			override readonly onDidChangeMarketplaces = Event.None;
			override async listPluginInstallations() {
				return [inheritedPlugin, managedPlugin];
			}
			override async setPluginInstallationEnabled(_sessionResource: URI, installation: IAgentPluginUninstallRequest, enabled: boolean | null, scope: 'global' | 'repository') {
				calls.push([installation.name, enabled, scope]);
			}
			override async list() {
				return [];
			}
			override async getInstallations() {
				return [];
			}
		}();
		const capabilities = observableValue('capabilities', { pluginManagement: false, catalogManagement: false });
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IAgentHostCustomizationService, new class extends mock<IAgentHostCustomizationService>() {
			override readonly onDidChangeCustomizations = Event.None;
			override async whenCustomizationsReady() {
				return true;
			}
			override getMcpServers() {
				return [];
			}
		}());
		const harness = disposables.add(instantiationService.createInstance(AgentHostCustomizationHarness, 'agent-host-copilotcli', {
			management,
			capabilities,
			mcpConfigurationLabel: 'Copilot',
		}));
		const reference = harness.acquire(URI.parse('agent-host-copilotcli:/session'));
		const beforeConnected = [reference.object.plugins.get(), reference.object.marketplaces.get(), reference.object.catalog.get()];
		capabilities.set({ pluginManagement: true, catalogManagement: false }, undefined);
		const plugins = reference.object.plugins.get()!;
		await waitForState(plugins.plugins, inventory => inventory.resolved);

		await plugins.setEnabled('docs@awesome', 'workspace', null);
		await plugins.setEnabled('docs@awesome', 'global', false);
		await assert.rejects(plugins.setEnabled('docs@awesome', 'session', true));
		await assert.rejects(plugins.setEnabled('policy@corp', 'global', false));
		const afterConnected = {
			marketplaces: reference.object.marketplaces.get() !== undefined,
			catalogSearch: reference.object.catalog.get()?.search.get() !== undefined,
			mcpInstallTargets: reference.object.mcpServers.get()?.installTargets.get().length,
		};
		reference.dispose();

		assert.deepStrictEqual({ beforeConnected, afterConnected, calls }, {
			beforeConnected: [undefined, undefined, undefined],
			afterConnected: { marketplaces: true, catalogSearch: false, mcpInstallTargets: 0 },
			calls: [['docs', null, 'repository'], ['docs', false, 'global']],
		});
	});

	test('only offers the catalog installations and operations that the host advertises', async () => {
		const calls: string[] = [];
		const management = new class extends mock<IAgentHostCustomizationManagement>() {
			override readonly onDidChange = Event.None;
			override readonly onDidChangeMarketplaces = Event.None;
			override async getInstallations(_sessionResource: URI, _token: CancellationToken, options?: IAgentHostCustomizationInstallationsOptions) {
				calls.push(`list plugins=${options?.plugins} receipts=${options?.receipts}`);
				return [];
			}
			override getInstallUnavailableMessage() {
				return undefined;
			}
			override async install(_sessionResource: URI, resource: ICustomizationMarketplaceResource) {
				calls.push(`install ${resource.installation?.kind}`);
			}
		}();
		const resource = (installation: ICustomizationMarketplaceResource['installation']) => new class extends mock<ICustomizationMarketplaceResource>() {
			override readonly installation = installation;
		}();
		const mcp = resource({ kind: 'mcp', name: 'server', version: '1.0.0' });
		const plugin = resource({ kind: 'providerPlugin', name: 'docs', marketplace: 'awesome' });
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IAgentHostCustomizationService, new class extends mock<IAgentHostCustomizationService>() {
			override readonly onDidChangeCustomizations = Event.None;
		}());
		const harness = disposables.add(instantiationService.createInstance(AgentHostCustomizationHarness, 'agent-host-copilotcli', {
			management,
			capabilities: constObservable({ pluginManagement: true, catalogManagement: false }),
			mcpConfigurationLabel: 'Copilot',
		}));
		const reference = harness.acquire(URI.parse('agent-host-copilotcli:/session'));
		const catalog = reference.object.catalog.get()!;

		await waitForState(catalog.installations, inventory => inventory.resolved);
		const available = [catalog.getInstallUnavailableMessage(mcp) === undefined, catalog.getInstallUnavailableMessage(plugin) === undefined];
		await assert.rejects(catalog.install(mcp, CancellationToken.None));
		await catalog.install(plugin, CancellationToken.None);
		reference.dispose();

		assert.deepStrictEqual({ available, calls }, {
			available: [false, true],
			calls: ['list plugins=true receipts=false', 'install providerPlugin', 'list plugins=true receipts=false'],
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
			capabilities: constObservable({ pluginManagement: false, catalogManagement: false }),
			mcpConfigurationLabel: 'Copilot',
		}));
		const reference = harness.acquire(URI.parse('agent-host-copilotcli:/untitled-2'));
		const mcpServers = reference.object.mcpServers.get()!;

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

	test('only a unique installed receipt owns an MCP server from the user configuration', () => {
		const createServer = (id: string, overrides: Partial<Pick<IAgentHostMcpServer, 'source' | 'isPluginProvided'>> = {}) => new class extends mock<IAgentHostMcpServer>() {
			override readonly id = id;
			override readonly name = 'shared';
			override readonly source = overrides.source ?? 'user';
			override readonly isPluginProvided = overrides.isPluginProvided;
		}();
		const createInstallation = (installationId: string, targetId: string, kind: 'installed' | 'missing' = 'installed') => new class extends mock<IRecordedCustomizationMarketplaceResource>() {
			override readonly installationId = installationId;
			override readonly state = { kind, target: { kind: 'mcp' as const, id: targetId, name: 'shared' } };
		}();
		const owned = createInstallation('receipt-owned', 'owned');
		const installations = [owned, createInstallation('receipt-duplicate-1', 'duplicate'), createInstallation('receipt-duplicate-2', 'duplicate'), createInstallation('receipt-missing', 'missing', 'missing')];

		assert.deepStrictEqual([
			createServer('owned'),
			createServer('owned', { source: 'workspace' }),
			createServer('owned', { isPluginProvided: true }),
			createServer('duplicate'),
			createServer('missing'),
		].map(server => findAgentHostMcpServerInstallation(server, installations)?.installationId), ['receipt-owned', undefined, undefined, undefined, undefined]);
	});
});
