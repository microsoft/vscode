/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../../../base/common/async.js';
import { VSBuffer } from '../../../../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../../../../base/common/event.js';
import { Schemas } from '../../../../../../../base/common/network.js';
import { autorun, constObservable, observableValue, waitForState } from '../../../../../../../base/common/observable.js';
import { URI } from '../../../../../../../base/common/uri.js';
import { mock } from '../../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../../base/test/common/utils.js';
import { IAgentPluginInstallation, IAgentPluginUninstallRequest } from '../../../../../../../platform/agentHost/common/agent.js';
import { CustomizationEnablementKind, McpServerStatus } from '../../../../../../../platform/agentHost/common/state/protocol/state.js';
import { CustomizationType, type ChildCustomization, type Customization, type PluginCustomization } from '../../../../../../../platform/agentHost/common/state/sessionState.js';
import { agentHostConnectionKinds } from '../../../../../../../platform/agentHost/test/common/testAgentHostResourceUriMappers.js';
import { ICustomizationMarketplaceResource } from '../../../../../../../platform/customizationMarketplace/common/customizationMarketplaceService.js';
import { IFileService } from '../../../../../../../platform/files/common/files.js';
import { createInMemoryFileService } from '../../../../../../../platform/files/test/common/inMemoryFileService.js';
import { TestInstantiationService } from '../../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../../../../../platform/log/common/log.js';
import { IPathService } from '../../../../../../services/path/common/pathService.js';
import { AgentHostCustomizationHarness, findAgentHostMcpServerInstallation, IAgentHostCustomizationInstallationsOptions, IAgentHostCustomizationManagement, toMcpServer, toPluginInventory } from '../../../../browser/agentSessions/agentHost/agentHostCustomizationHarness.js';
import { IAgentHostClientCustomizationsService } from '../../../../browser/agentSessions/agentHost/agentHostClientCustomizationsService.js';
import { IAgentHostCustomizationService } from '../../../../browser/agentSessions/agentHost/agentHostCustomizationService.js';
import { ICustomizationInventory } from '../../../../common/customizationHarness/customizationHarnessTypes.js';
import { CustomizationMcpServerState } from '../../../../common/customizationHarness/customizationMcpServerOperations.js';
import { ICustomizationPlugin, ICustomizationPluginContent } from '../../../../common/customizationHarness/customizationPluginOperations.js';
import { IRecordedCustomizationMarketplaceResource } from '../../../../common/customizationMarketplaceInstallService.js';

type IAgentHostMcpServer = Parameters<typeof toMcpServer>[0];

const inheritedPlugin: IAgentPluginInstallation = { name: 'docs', marketplace: 'awesome', enabled: true, effectiveEnabled: true, repositoryEnabled: null, team: true, version: '1.0.0', description: 'Docs', verifiedSource: { repository: 'octo/docs', revision: 'abc123' } };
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
				marketplacePlugin: 'docs',
				repositoryUri: URI.from({ scheme: Schemas.https, authority: 'github.com', path: '/octo/docs' }),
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
				marketplacePlugin: 'policy',
				enablement: { effective: true, global: true, lockedReason: 'This plugin is managed by your organization.', organizationRequiredEnabled: true },
				removable: false,
			}, {
				id: 'pending@awesome',
				label: 'pending',
				scope: 'user',
				marketplaceId: 'awesome',
				marketplacePlugin: 'pending',
				enablement: { effective: true, global: true, workspace: null, lockedReason: 'Plugin enablement is unavailable until this chat\'s session is ready.' },
				removable: true,
			}],
		});
	});

	for (const kind of agentHostConnectionKinds) {
		test(`takes what each installed plugin contains from the plugins the host publishes for the session (${kind.name})`, async () => {
			const hostUri = (path: string) => URI.file(path).toString();
			const docsChildren = (skills: readonly string[]): ChildCustomization[] => [
				{ type: CustomizationType.Agent, id: 'agent', uri: hostUri('/plugins/docs/agents/reviewer.agent.md'), name: 'reviewer', description: 'Reviews changes' },
				...skills.map((name): ChildCustomization => ({ type: CustomizationType.Skill, id: `skill:${name}`, uri: hostUri(`/plugins/docs/skills/${name}/SKILL.md`), name })),
				{ type: CustomizationType.Prompt, id: 'prompt', uri: hostUri('/plugins/docs/commands/release.md'), name: 'release' },
				{ type: CustomizationType.Hook, id: 'hook', uri: hostUri('/plugins/docs/hooks/hooks.json'), name: 'hooks.json' },
			];
			let customizations: Customization[] = [
				{ type: CustomizationType.Plugin, id: 'docs', uri: hostUri('/plugins/docs'), name: 'docs', children: docsChildren(['review']) },
				// The host hasn't parsed this plugin yet.
				{ type: CustomizationType.Plugin, id: 'tool', uri: hostUri('/plugins/tool'), name: 'tool' },
				// A plugin that a client provides isn't one of the host's installations.
				{ type: CustomizationType.Plugin, id: 'client', uri: hostUri('/plugins/docs'), name: 'docs', clientId: 'vscode', children: [] },
			];
			const customizationsChanged = disposables.add(new Emitter<void>());
			const instantiationService = disposables.add(new TestInstantiationService());
			instantiationService.stub(IAgentHostCustomizationService, new class extends mock<IAgentHostCustomizationService>() {
				override readonly onDidChangeCustomizations = customizationsChanged.event;
				override getCustomizations() {
					return customizations;
				}
				override getHostCustomizationUri(_sessionResource: URI, uri: string) {
					return kind.resourceUris.fromAgentHost(URI.parse(uri));
				}
			}());
			const management = new class extends mock<IAgentHostCustomizationManagement>() {
				override readonly onDidChange = Event.None;
				override async listPluginInstallations() {
					return [
						{ ...inheritedPlugin, resource: kind.toClient(URI.file('/plugins/docs')) },
						{ ...directPlugin, resource: kind.toClient(URI.file('/plugins/tool')) },
						managedPlugin,
					];
				}
			}();
			const harness = disposables.add(instantiationService.createInstance(AgentHostCustomizationHarness, 'agent-host-copilotcli', {
				management,
				capabilities: constObservable({ pluginManagement: true, catalogManagement: false }),
				mcpConfigurationLabel: 'Copilot',
			}));
			const reference = harness.acquire(URI.parse('agent-host-copilotcli:/session'));
			const plugins = reference.object.plugins.get()!;
			const observer = autorun(reader => plugins.plugins.read(reader));
			const describe = (inventory: ICustomizationInventory<ICustomizationPlugin>) => inventory.items.map(plugin => plugin.contents && Object.fromEntries(Object.entries(plugin.contents)
				.filter(([, items]: [string, readonly ICustomizationPluginContent[]]) => items.length > 0)
				.map(([contentKind, items]: [string, readonly ICustomizationPluginContent[]]) => [contentKind, items.map(item => `${item.name}${item.description ? ` (${item.description})` : ''} ${item.uri}`)])));

			const initial = await waitForState(plugins.plugins, inventory => inventory.resolved);
			// The host republishes the session's customizations without changing the plugins.
			customizations = JSON.parse(JSON.stringify(customizations));
			customizationsChanged.fire();
			const unchangedAfterRepublish = plugins.plugins.get() === initial;
			customizations = [{ ...customizations[0] as PluginCustomization, children: docsChildren(['deploy', 'review']) }, ...customizations.slice(1)];
			customizationsChanged.fire();
			const afterContentChange = describe(plugins.plugins.get());
			observer.dispose();
			reference.dispose();

			const clientUri = (path: string) => kind.toClient(URI.file(path)).toString();
			const docs = {
				agents: [`reviewer (Reviews changes) ${clientUri('/plugins/docs/agents/reviewer.agent.md')}`],
				skills: [`review ${clientUri('/plugins/docs/skills/review/SKILL.md')}`],
				commands: [`release ${clientUri('/plugins/docs/commands/release.md')}`],
				hooks: [`hooks.json ${clientUri('/plugins/docs/hooks/hooks.json')}`],
			};
			assert.deepStrictEqual({ initial: describe(initial), unchangedAfterRepublish, afterContentChange }, {
				initial: [docs, undefined, undefined],
				unchangedAfterRepublish: true,
				afterContentChange: [{ ...docs, skills: [`deploy ${clientUri('/plugins/docs/skills/deploy/SKILL.md')}`, ...docs.skills] }, undefined, undefined],
			});
		});
	}

	test('reads the hooks and automations of a plugin for its detail page', async () => {
		const fileService = createInMemoryFileService(disposables, Schemas.inMemory);
		const pluginUri = URI.from({ scheme: Schemas.inMemory, path: '/plugins/docs' });
		const writeFile = (path: string, content: string) => fileService.writeFile(URI.joinPath(pluginUri, path), VSBuffer.fromString(content));
		await writeFile('.plugin/plugin.json', JSON.stringify({ name: 'docs' }));
		await writeFile('hooks/hooks.json', JSON.stringify({ hooks: { sessionStart: [{ type: 'command', bash: 'echo one' }, { type: 'command', bash: 'echo two' }] } }));
		await writeFile('automations/triage.automation.md', '---\nversion: 2\nid: triage\nname: Nightly triage\nschedule:\n  kind: manual\n---\nTriage new issues.');
		const management = new class extends mock<IAgentHostCustomizationManagement>() {
			override readonly onDidChange = Event.None;
			override async listPluginInstallations() {
				return [{ ...inheritedPlugin, resource: pluginUri }, managedPlugin, { ...inheritedPlugin, name: 'unreadable', resource: URI.from({ scheme: Schemas.inMemory, path: '/plugins/unreadable' }) }];
			}
		}();
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IAgentHostCustomizationService, new class extends mock<IAgentHostCustomizationService>() {
			override readonly onDidChangeCustomizations = Event.None;
			override getCustomizations() {
				return [];
			}
		}());
		instantiationService.stub(IFileService, fileService);
		instantiationService.stub(ILogService, new NullLogService());
		instantiationService.stub(IPathService, new class extends mock<IPathService>() {
			override userHome(): URI;
			override userHome(): Promise<URI>;
			override userHome(): URI | Promise<URI> {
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
		await waitForState(plugins.plugins, inventory => inventory.resolved);

		const docs = await plugins.resolveContentDetails!('docs@awesome', CancellationToken.None);
		const withoutContent = await plugins.resolveContentDetails!('policy@corp', CancellationToken.None);
		// A folder that can't be read, for example on a disconnected remote, isn't a plugin without hooks and automations.
		const unreadable = await plugins.resolveContentDetails!('unreadable@awesome', CancellationToken.None);
		reference.dispose();

		assert.deepStrictEqual({ docs: docs && { hooks: docs.hooks.map(({ name, commandCount }) => ({ name, commandCount })), automations: docs.automations.map(({ name }) => name) }, withoutContent, unreadable }, {
			docs: { hooks: [{ name: 'sessionStart', commandCount: 2 }], automations: ['Nightly triage'] },
			withoutContent: undefined,
			unreadable: undefined,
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
			override getCustomizations() {
				return [];
			}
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

	test('shows the requested plugin enablement until the host has applied it to the chat', async () => {
		const onDidChange = disposables.add(new Emitter<void>());
		const applied = new DeferredPromise<void>();
		let installations: IAgentPluginInstallation[] = [inheritedPlugin];
		const management = new class extends mock<IAgentHostCustomizationManagement>() {
			override readonly onDidChange = onDidChange.event;
			override readonly onDidChangeMarketplaces = Event.None;
			override async listPluginInstallations() {
				return installations;
			}
			override async setPluginInstallationEnabled(_sessionResource: URI, _installation: IAgentPluginUninstallRequest, enabled: boolean | null) {
				// The host saves the change and reports it before the chat's plugins reload.
				installations = [{ ...inheritedPlugin, enabled: enabled ?? undefined }];
				onDidChange.fire();
				await applied.p;
				installations = [{ ...inheritedPlugin, enabled: enabled ?? undefined, effectiveEnabled: enabled ?? undefined }];
			}
		}();
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IAgentHostCustomizationService, new class extends mock<IAgentHostCustomizationService>() {
			override readonly onDidChangeCustomizations = Event.None;
			override getCustomizations() {
				return [];
			}
		}());
		const harness = disposables.add(instantiationService.createInstance(AgentHostCustomizationHarness, 'agent-host-copilotcli', {
			management,
			capabilities: constObservable({ pluginManagement: true, catalogManagement: false }),
			mcpConfigurationLabel: 'Copilot',
		}));
		const reference = harness.acquire(URI.parse('agent-host-copilotcli:/session'));
		const plugins = reference.object.plugins.get()!;
		await waitForState(plugins.plugins, inventory => inventory.resolved);
		const enablement = () => plugins.plugins.get().items.map(plugin => plugin.enablement);

		const change = plugins.setEnabled('docs@awesome', 'global', false);
		// Lets the inventory reload that the host's change report started complete.
		await timeout(0);
		const whileApplying = enablement();
		applied.complete();
		await change;
		const afterApplied = enablement();
		reference.dispose();

		assert.deepStrictEqual({ whileApplying, afterApplied }, {
			whileApplying: [{ effective: false, global: false, workspace: null }],
			afterApplied: [{ effective: false, global: false, workspace: null }],
		});
	});

	test('keeps overlapping enablement changes of a plugin until the host has completed all of them, and shows what the host applied when a change fails', async () => {
		const requests = [new DeferredPromise<void>(), new DeferredPromise<void>()];
		let installations: IAgentPluginInstallation[] = [{ ...inheritedPlugin, repositoryEnabled: true }];
		const management = new class extends mock<IAgentHostCustomizationManagement>() {
			override readonly onDidChange = Event.None;
			override readonly onDidChangeMarketplaces = Event.None;
			override async listPluginInstallations() {
				return installations;
			}
			override setPluginInstallationEnabled() {
				return requests.shift()!.p;
			}
		}();
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IAgentHostCustomizationService, new class extends mock<IAgentHostCustomizationService>() {
			override readonly onDidChangeCustomizations = Event.None;
			override getCustomizations() {
				return [];
			}
		}());
		const harness = disposables.add(instantiationService.createInstance(AgentHostCustomizationHarness, 'agent-host-copilotcli', {
			management,
			capabilities: constObservable({ pluginManagement: true, catalogManagement: false }),
			mcpConfigurationLabel: 'Copilot',
		}));
		const reference = harness.acquire(URI.parse('agent-host-copilotcli:/session'));
		const plugins = reference.object.plugins.get()!;
		await waitForState(plugins.plugins, inventory => inventory.resolved);
		const enablement = () => plugins.plugins.get().items.map(plugin => plugin.enablement);
		const [removeOverride, disable] = requests;

		// Removes the workspace override, then disables the plugin globally before the host has applied the first change.
		const removingOverride = plugins.setEnabled('docs@awesome', 'workspace', null);
		const disabling = plugins.setEnabled('docs@awesome', 'global', false);
		const whileApplying = enablement();
		// The host completes the global change first, while the chat still has the workspace override.
		installations = [{ ...inheritedPlugin, enabled: false, repositoryEnabled: true }];
		disable.complete();
		await disabling;
		const afterGlobalChange = enablement();
		// The chat applied the workspace change, but reloading another chat failed.
		installations = [{ ...inheritedPlugin, enabled: false, effectiveEnabled: false, repositoryEnabled: null }];
		removeOverride.error(new Error('Could not reload plugins in all active chats'));
		await assert.rejects(removingOverride);
		const afterFailure = enablement();
		reference.dispose();

		assert.deepStrictEqual({ whileApplying, afterGlobalChange, afterFailure }, {
			whileApplying: [{ effective: false, global: false, workspace: null }],
			afterGlobalChange: [{ effective: false, global: false, workspace: null }],
			afterFailure: [{ effective: false, global: false, workspace: null }],
		});
	});

	test('installs a marketplace plugin by its plugin spec and resolves with it as the installed plugin\'s ID', async () => {
		const installs: string[] = [];
		const management = new class extends mock<IAgentHostCustomizationManagement>() {
			override readonly onDidChange = Event.None;
			override readonly onDidChangeMarketplaces = Event.None;
			override async listPluginInstallations() {
				return installs.map(spec => ({ name: spec.split('@')[0], marketplace: 'awesome' }));
			}
			override async installFromSource(_sessionResource: URI, source: string) {
				installs.push(source);
			}
		}();
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IAgentHostCustomizationService, new class extends mock<IAgentHostCustomizationService>() {
			override readonly onDidChangeCustomizations = Event.None;
			override getCustomizations() {
				return [];
			}
		}());
		const harness = disposables.add(instantiationService.createInstance(AgentHostCustomizationHarness, 'agent-host-copilotcli', {
			management,
			capabilities: constObservable({ pluginManagement: true, catalogManagement: false }),
			mcpConfigurationLabel: 'Copilot',
		}));
		const reference = harness.acquire(URI.parse('agent-host-copilotcli:/session'));
		const plugins = reference.object.plugins.get()!;

		const ids = [
			await plugins.install({ kind: 'marketplace', marketplaceId: 'awesome', plugin: 'docs' }, CancellationToken.None),
			await plugins.install({ kind: 'source', source: 'owner/tool' }, CancellationToken.None),
		];
		const listed = plugins.plugins.get().items.map(plugin => plugin.id);
		reference.dispose();

		assert.deepStrictEqual({ ids, installs, listed: listed.includes(ids[0]!) }, {
			ids: ['docs@awesome', undefined],
			installs: ['docs@awesome', 'owner/tool'],
			listed: true,
		});
	});

	test('lists the marketplaces again when refreshing them after listing them failed, also when the refresh fails', async () => {
		let lists = 0;
		const management = new class extends mock<IAgentHostCustomizationManagement>() {
			override readonly onDidChange = Event.None;
			override readonly onDidChangeMarketplaces = Event.None;
			override async listPluginInstallations() {
				return [];
			}
			override async list() {
				if (lists++ === 0) {
					throw new Error('The host is unavailable.');
				}
				return [{ name: 'team', source: 'team/plugins', isDefault: false, managed: false, available: true }];
			}
			override async refresh(): Promise<never> {
				throw new Error('Refreshing marketplaces is unsupported.');
			}
		}();
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IAgentHostCustomizationService, new class extends mock<IAgentHostCustomizationService>() {
			override readonly onDidChangeCustomizations = Event.None;
			override getCustomizations() {
				return [];
			}
		}());
		const harness = disposables.add(instantiationService.createInstance(AgentHostCustomizationHarness, 'agent-host-copilotcli', {
			management,
			capabilities: constObservable({ pluginManagement: true, catalogManagement: false }),
			mcpConfigurationLabel: 'Copilot',
		}));
		const reference = harness.acquire(URI.parse('agent-host-copilotcli:/session'));
		const marketplaces = reference.object.marketplaces.get()!;

		const failed = await waitForState(marketplaces.marketplaces, inventory => inventory.error !== undefined);
		const refresh = await marketplaces.refresh().then(() => 'refreshed', (error: Error) => error.message);
		const listed = marketplaces.marketplaces.get();
		reference.dispose();

		assert.deepStrictEqual({ failed: failed.error, refresh, listed: { error: listed.error, marketplaces: listed.items.map(marketplace => marketplace.id) } }, {
			failed: 'The host is unavailable.',
			refresh: 'Refreshing marketplaces is unsupported.',
			listed: { error: undefined, marketplaces: ['team'] },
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

		assert.deepStrictEqual(toMcpServer(server), {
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
		instantiationService.stub(IAgentHostClientCustomizationsService, new class extends mock<IAgentHostClientCustomizationsService>() { }());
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
			override getClientWorkingDirectoryUris() {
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

	test('reports where an agent host MCP server applies and who supplies it, with what the catalog and the client know about it', () => {
		const server = (overrides: Partial<IAgentHostMcpServer>): IAgentHostMcpServer => Object.assign(new class extends mock<IAgentHostMcpServer>() {
			override readonly id = 'server-id';
			override readonly name = 'server';
			override readonly enabled = true;
			override readonly status = McpServerStatus.Ready;
			override readonly state = { kind: McpServerStatus.Ready as const };
		}(), overrides);
		const unreported = server({ sourceUri: URI.file('/workspace/.mcp.json') });
		const installation = new class extends mock<IRecordedCustomizationMarketplaceResource>() {
			override readonly resource = new class extends mock<ICustomizationMarketplaceResource>() {
				override readonly displayName = 'Fetch';
				override readonly icon = URI.parse('https://example.com/fetch.png');
			}();
		}();
		const summarize = (mcpServer: ReturnType<typeof toMcpServer>) => ({
			label: mcpServer.label,
			scope: mcpServer.scope,
			...(mcpServer.supplier ? { supplier: mcpServer.supplier } : {}),
			...(mcpServer.pluginId ? { pluginId: mcpServer.pluginId } : {}),
			...(mcpServer.definitionUri ? { definitionUri: mcpServer.definitionUri.path } : {}),
			...(mcpServer.icon ? { icon: mcpServer.icon.toString() } : {}),
			removable: mcpServer.removable,
			effective: mcpServer.enablement.effective,
			global: mcpServer.enablement.global,
		});

		assert.deepStrictEqual({
			connector: summarize(toMcpServer(server({ displayName: 'Linear', connectorName: 'linear', source: 'account' }))),
			managed: summarize(toMcpServer(server({ source: 'managed' }))),
			builtIn: summarize(toMcpServer(server({ source: 'builtin' }))),
			plugin: summarize(toMcpServer(server({ source: 'plugin', pluginId: 'docs@awesome', isPluginProvided: true }))),
			inWorkspace: summarize(toMcpServer(unreported, { workingDirectories: [URI.file('/workspace')] })),
			outsideWorkspace: summarize(toMcpServer(unreported, { workingDirectories: [URI.file('/other')] })),
			clientBundled: summarize(toMcpServer(server({ source: 'plugin', pluginId: 'bundle', isPluginProvided: true, isClientBundled: true, sourceUri: URI.file('/bundle/.mcp.json') }), {
				clientServer: { scope: 'workspace', definitionUri: URI.file('/workspace/.vscode/mcp.json'), supplier: { kind: 'extension', id: 'acme.tools', label: 'Acme Tools' } },
			})),
			fromCatalog: summarize(toMcpServer(server({ source: 'user' }), { installation })),
		}, {
			connector: { label: 'Linear (Connector)', scope: 'user', supplier: { kind: 'connector', id: 'linear', label: 'Linear' }, removable: false, effective: true, global: true },
			managed: { label: 'server', scope: 'user', supplier: { kind: 'account', id: 'managed' }, removable: false, effective: true, global: true },
			builtIn: { label: 'server', scope: 'application', removable: false, effective: true, global: true },
			plugin: { label: 'server', scope: 'user', pluginId: 'docs@awesome', removable: false, effective: true, global: true },
			inWorkspace: { label: 'server', scope: 'workspace', definitionUri: '/workspace/.mcp.json', removable: false, effective: true, global: true },
			outsideWorkspace: { label: 'server', scope: 'user', definitionUri: '/workspace/.mcp.json', removable: false, effective: true, global: true },
			clientBundled: { label: 'server', scope: 'workspace', supplier: { kind: 'extension', id: 'acme.tools', label: 'Acme Tools' }, definitionUri: '/workspace/.vscode/mcp.json', removable: false, effective: true, global: true },
			fromCatalog: { label: 'Fetch', scope: 'user', icon: 'https://example.com/fetch.png', removable: true, effective: true, global: true },
		});
	});

	test('changes the global enablement of a server the client bundled on the client, and its other levels on the host', async () => {
		const clientCalls: string[] = [];
		const bundled = new class extends mock<IAgentHostMcpServer>() {
			override readonly id = 'session/shared';
			override readonly name = 'shared';
			override readonly enabled = true;
			override readonly isClientBundled = true;
			override readonly status = McpServerStatus.Ready;
			override readonly state = { kind: McpServerStatus.Ready as const };
		}();
		const hostCalls: [CustomizationEnablementKind, boolean | null][] = [];
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IAgentHostClientCustomizationsService, new class extends mock<IAgentHostClientCustomizationsService>() {
			override getMcpServer(name: string) {
				return {
					scope: 'user' as const,
					definitionUri: URI.file('/home/test/mcp.json'),
					setEnabled: async (enabled: boolean) => { clientCalls.push(`${name} ${enabled}`); },
				};
			}
		}());
		instantiationService.stub(IAgentHostCustomizationService, new class extends mock<IAgentHostCustomizationService>() {
			override readonly onDidChangeCustomizations = Event.None;
			override async whenCustomizationsReady() {
				return true;
			}
			override getMcpServers() {
				return [bundled];
			}
			override getClientWorkingDirectoryUris() {
				return [];
			}
			override setCustomizationEnablement(_sessionResource: URI, _customizationId: string, _currentEnablement: unknown, kind: CustomizationEnablementKind, enabled: boolean | null) {
				hostCalls.push([kind, enabled]);
			}
		}());
		const harness = disposables.add(instantiationService.createInstance(AgentHostCustomizationHarness, 'agent-host-copilotcli', {
			management: undefined,
			capabilities: constObservable({ pluginManagement: false, catalogManagement: false }),
			mcpConfigurationLabel: 'Copilot',
		}));
		const reference = harness.acquire(URI.parse('agent-host-copilotcli:/session'));
		const mcpServers = reference.object.mcpServers.get()!;

		await mcpServers.setEnabled('session/shared', 'global', false);
		await mcpServers.setEnabled('session/shared', 'session', false);
		const definitionUri = mcpServers.servers.get().items[0].definitionUri;
		reference.dispose();

		assert.deepStrictEqual({ clientCalls, hostCalls, definition: definitionUri?.path }, {
			clientCalls: ['shared false'],
			hostCalls: [[CustomizationEnablementKind.Session, false]],
			definition: '/home/test/mcp.json',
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
