/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import sinon from 'sinon';
import { DeferredPromise } from '../../../../../../base/common/async.js';
import { VSBuffer } from '../../../../../../base/common/buffer.js';
import { Emitter } from '../../../../../../base/common/event.js';
import { Schemas } from '../../../../../../base/common/network.js';
import { waitForState } from '../../../../../../base/common/observable.js';
import { URI } from '../../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { runWithFakedTimers } from '../../../../../../base/test/common/timeTravelScheduler.js';
import { FileService } from '../../../../../../platform/files/common/fileService.js';
import { FileSystemProviderCapabilities, FileSystemProviderErrorCode, IFileService, IWatchOptions, createFileSystemProviderError } from '../../../../../../platform/files/common/files.js';
import { InMemoryFileSystemProvider } from '../../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../../../../platform/log/common/log.js';
import { McpServerType } from '../../../../../../platform/mcp/common/mcpPlatformTypes.js';
import { IWorkspaceContextService, IWorkspaceFoldersChangeEvent } from '../../../../../../platform/workspace/common/workspace.js';
import { testWorkspace } from '../../../../../../platform/workspace/test/common/testWorkspace.js';
import { TestContextService } from '../../../../../test/common/workbenchTestServices.js';
import { IPathService } from '../../../../../services/path/common/pathService.js';
import { AbstractAgentPluginDiscovery } from '../../../common/plugins/agentPluginServiceImpl.js';
import { ContributionEnablementState, IEnablementModel } from '../../../common/enablement.js';
import { AGENT_PLUGIN_MCP_SCHEMA, AGENT_PLUGIN_SCHEMA } from '../../../../../../platform/agentPlugins/common/agentPluginParser.js';
import { PluginFormat } from '../../../../../../platform/agentPlugins/common/pluginParsers.js';

/**
 * Concrete discovery subclass that returns a fixed list of plugin URIs,
 * allowing format detection and content reading to be tested in isolation.
 */
class TestPluginDiscovery extends AbstractAgentPluginDiscovery {
	protected readonly _discoveryKind = 'configured';
	private _sources: { readonly uri: URI; readonly repositoryUri?: URI }[] = [];
	private _remove: (() => Promise<boolean>) | undefined = async () => true;
	private _nextDiscoveryBarrier: Promise<void> | undefined;

	constructor(
		fileService: IFileService,
		pathService: IPathService,
		logService: ILogService,
		workspaceContextService: IWorkspaceContextService,
	) {
		super(fileService, pathService, logService, workspaceContextService);
	}

	start(enablementModel: IEnablementModel): void {
		this._enablementModel = enablementModel;
	}

	/** Set plugin sources and trigger a refresh. */
	async setSourcesAndRefresh(uris: URI[]): Promise<void> {
		this._sources = uris.map(uri => ({ uri }));
		await this._refreshPlugins();
	}

	async setSourcesWithRepositoryAndRefresh(sources: readonly { readonly uri: URI; readonly repositoryUri?: URI }[]): Promise<void> {
		this._sources = [...sources];
		await this._refreshPlugins();
	}

	async setRemoveAndRefresh(uri: URI, remove: (() => Promise<boolean>) | undefined): Promise<void> {
		this._sources = [{ uri }];
		this._remove = remove;
		await this._refreshPlugins();
	}

	async setRemoveAndRefreshAfter(uri: URI, remove: (() => Promise<boolean>) | undefined, barrier: Promise<void>): Promise<void> {
		this._sources = [{ uri }];
		this._remove = remove;
		this._nextDiscoveryBarrier = barrier;
		await this._refreshPlugins();
	}

	protected override async _discoverPluginSources() {
		const sources = this._sources.map(({ uri, repositoryUri }) => ({
			uri,
			repositoryUri,
			fromMarketplace: undefined,
			remove: this._remove,
		}));
		const barrier = this._nextDiscoveryBarrier;
		this._nextDiscoveryBarrier = undefined;
		await barrier;
		return sources;
	}
}

suite('AgentPlugin format detection', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const logService = new NullLogService();

	let fileService: FileService;
	let instantiationService: TestInstantiationService;
	const workspaceRoot = URI.from({ scheme: Schemas.inMemory, path: '/workspace' });

	setup(() => {
		const contextService = new TestContextService(testWorkspace(workspaceRoot));

		fileService = store.add(new FileService(logService));
		store.add(fileService.registerProvider(Schemas.inMemory, store.add(new InMemoryFileSystemProvider())));

		instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(IFileService, fileService);
		instantiationService.stub(ILogService, logService);
		instantiationService.stub(IWorkspaceContextService, contextService);
		instantiationService.stub(IPathService, {
			userHome: async () => URI.file('/home/testuser'),
			getOperatingSystem: (_resource: URI): ReturnType<IPathService['getOperatingSystem']> => Promise.resolve(undefined),
		} as Partial<IPathService> as IPathService);
		instantiationService.stub(IInstantiationService, instantiationService);
	});

	teardown(() => {
		sinon.restore();
	});

	const mockEnablementModel: IEnablementModel = {
		readEnabled: () => ContributionEnablementState.EnabledProfile,
		readProfileEnabled: () => true,
		setEnabled: () => { },
		remove: () => { },
	};

	function createDiscovery(): TestPluginDiscovery {
		return store.add(new TestPluginDiscovery(
			fileService,
			instantiationService.get(IPathService),
			logService,
			instantiationService.get(IWorkspaceContextService),
		));
	}

	function getDiscoveredPlugins(discovery: TestPluginDiscovery) {
		const plugins = discovery.plugins.get();
		assert.ok(plugins, 'Expected plugin discovery to have completed');
		return plugins;
	}

	async function writeFile(path: string, content: string): Promise<void> {
		const uri = URI.from({ scheme: Schemas.inMemory, path });
		await fileService.writeFile(uri, VSBuffer.fromString(content));
	}

	function pluginUri(path: string): URI {
		return URI.from({ scheme: Schemas.inMemory, path });
	}

	test('starts unresolved until first refresh completes', () => {
		const discovery = createDiscovery();
		discovery.start(mockEnablementModel);

		assert.strictEqual(discovery.plugins.get(), undefined);
	});

	test('refreshes removability for cached plugin entries', async () => {
		const uri = pluginUri('/plugins/removability');
		await writeFile('/plugins/removability/plugin.json', JSON.stringify({ name: 'removability' }));

		const removeCounts = [0, 0];
		const discovery = createDiscovery();
		discovery.start(mockEnablementModel);
		await discovery.setRemoveAndRefresh(uri, async () => {
			removeCounts[0]++;
			return true;
		});
		const initialPlugin = getDiscoveredPlugins(discovery)[0];
		await initialPlugin.remove?.();

		await discovery.setRemoveAndRefresh(uri, undefined);
		const managedPlugin = getDiscoveredPlugins(discovery)[0];
		const managedRemove = managedPlugin.remove;

		await discovery.setRemoveAndRefresh(uri, async () => {
			removeCounts[1]++;
			return true;
		});
		const removablePlugin = getDiscoveredPlugins(discovery)[0];
		await removablePlugin.remove?.();

		assert.deepStrictEqual({
			reusedManagedPlugin: managedPlugin === initialPlugin,
			managedRemove,
			reusedRemovablePlugin: removablePlugin === initialPlugin,
			removeCounts,
		}, {
			reusedManagedPlugin: true,
			managedRemove: undefined,
			reusedRemovablePlugin: true,
			removeCounts: [1, 1],
		});
	});

	test('stale refresh does not overwrite removability of published cached plugin', async () => {
		const uri = pluginUri('/plugins/removability-race');
		await writeFile('/plugins/removability-race/plugin.json', JSON.stringify({ name: 'removability-race' }));

		let removeCount = 0;
		const discovery = createDiscovery();
		discovery.start(mockEnablementModel);
		await discovery.setRemoveAndRefresh(uri, async () => true);

		const staleDiscoveryBarrier = new DeferredPromise<void>();
		const staleRefresh = discovery.setRemoveAndRefreshAfter(uri, undefined, staleDiscoveryBarrier.p);
		await discovery.setRemoveAndRefresh(uri, async () => {
			removeCount++;
			return true;
		});
		staleDiscoveryBarrier.complete();
		await staleRefresh;

		const plugin = getDiscoveredPlugins(discovery)[0];
		await plugin.remove?.();

		assert.deepStrictEqual({
			hasRemove: plugin.remove !== undefined,
			removeCount,
		}, {
			hasRemove: true,
			removeCount: 1,
		});
	});

	test('detects Open Plugin format when .plugin/plugin.json exists', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const uri = pluginUri('/plugins/my-open-plugin');
		await writeFile('/plugins/my-open-plugin/.plugin/plugin.json', JSON.stringify({ name: 'my-open-plugin' }));
		await writeFile('/plugins/my-open-plugin/commands/hello.md', '# Hello');

		const discovery = createDiscovery();
		discovery.start(mockEnablementModel);
		await discovery.setSourcesAndRefresh([uri]);

		const plugins = getDiscoveredPlugins(discovery);
		assert.strictEqual(plugins.length, 1);

		// Verify the plugin read commands from the standard commands/ directory
		await waitForState(plugins[0].commands, cmds => cmds.length > 0);
		assert.strictEqual(plugins[0].commands.get()[0].name, 'hello');
	}));

	test('detects Claude format when .claude-plugin/plugin.json exists', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const uri = pluginUri('/plugins/my-claude-plugin');
		await writeFile('/plugins/my-claude-plugin/.claude-plugin/plugin.json', JSON.stringify({ name: 'my-claude-plugin' }));
		await writeFile('/plugins/my-claude-plugin/commands/greet.md', '# Greet');

		const discovery = createDiscovery();
		discovery.start(mockEnablementModel);
		await discovery.setSourcesAndRefresh([uri]);

		const plugins = getDiscoveredPlugins(discovery);
		assert.strictEqual(plugins.length, 1);
		await waitForState(plugins[0].commands, cmds => cmds.length > 0);
		assert.strictEqual(plugins[0].commands.get()[0].name, 'greet');
	}));

	test('Claude manifest takes priority over root Copilot manifest', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const uri = pluginUri('/plugins/dual-claude-plugin');
		await writeFile('/plugins/dual-claude-plugin/.claude-plugin/plugin.json', JSON.stringify({
			name: 'claude-plugin',
			mcpServers: { 'claude-server': { command: 'echo' } },
		}));
		await writeFile('/plugins/dual-claude-plugin/plugin.json', JSON.stringify({
			name: 'copilot-plugin',
			mcpServers: { 'copilot-server': { command: 'echo' } },
		}));

		const discovery = createDiscovery();
		discovery.start(mockEnablementModel);
		await discovery.setSourcesAndRefresh([uri]);

		const plugin = getDiscoveredPlugins(discovery)[0];
		await waitForState(plugin.mcpServerDefinitions, definitions => definitions.length > 0);
		assert.deepStrictEqual({
			format: plugin.format,
			mcpServers: plugin.mcpServerDefinitions.get().map(server => server.name),
		}, {
			format: PluginFormat.Claude,
			mcpServers: ['claude-server'],
		});
	}));

	test('plugins inside .claude use Claude format with a root manifest', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const uri = pluginUri('/home/.claude/plugins/root-manifest');
		await writeFile('/home/.claude/plugins/root-manifest/plugin.json', JSON.stringify({ name: 'root-manifest' }));
		await writeFile('/home/.claude/plugins/root-manifest/hooks/hooks.json', JSON.stringify({
			hooks: {
				Stop: [{ type: 'command', command: 'echo stop' }],
			},
		}));

		const discovery = createDiscovery();
		discovery.start(mockEnablementModel);
		await discovery.setSourcesAndRefresh([uri]);

		const plugin = getDiscoveredPlugins(discovery)[0];
		await waitForState(plugin.hooks, hooks => hooks.length > 0);
		assert.deepStrictEqual({
			format: plugin.format,
			hooks: plugin.hooks.get().map(hook => hook.type),
		}, {
			format: PluginFormat.Claude,
			hooks: ['Stop'],
		});
	}));

	test('falls back to Copilot format when no vendor manifest exists', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const uri = pluginUri('/plugins/my-copilot-plugin');
		await writeFile('/plugins/my-copilot-plugin/plugin.json', JSON.stringify({ name: 'my-copilot-plugin' }));
		await writeFile('/plugins/my-copilot-plugin/commands/run.md', '# Run');

		const discovery = createDiscovery();
		discovery.start(mockEnablementModel);
		await discovery.setSourcesAndRefresh([uri]);

		const plugins = getDiscoveredPlugins(discovery);
		assert.strictEqual(plugins.length, 1);
		await waitForState(plugins[0].commands, cmds => cmds.length > 0);
		assert.strictEqual(plugins[0].commands.get()[0].name, 'run');
	}));

	test('plugin label uses manifest `name` when no marketplace metadata is present', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		// Direct-installed plugin (no marketplace metadata) with a `name` in
		// its manifest — the label should use the manifest name, not the
		// uglier directory basename.
		const uri = pluginUri('/plugins/_direct/sukumarp2022--slide-creator-plugin');
		await writeFile('/plugins/_direct/sukumarp2022--slide-creator-plugin/plugin.json', JSON.stringify({
			name: 'Slide Creator',
		}));

		const discovery = createDiscovery();
		discovery.start(mockEnablementModel);
		await discovery.setSourcesAndRefresh([uri]);

		const plugins = getDiscoveredPlugins(discovery);
		assert.deepStrictEqual(plugins.map(p => p.label), ['Slide Creator']);
	}));

	test('plugin label falls back to basename when manifest `name` is missing or invalid', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const missingUri = pluginUri('/plugins/missing-name');
		await writeFile('/plugins/missing-name/plugin.json', JSON.stringify({}));

		const blankUri = pluginUri('/plugins/blank-name');
		await writeFile('/plugins/blank-name/plugin.json', JSON.stringify({ name: '   ' }));

		const nonStringUri = pluginUri('/plugins/non-string-name');
		await writeFile('/plugins/non-string-name/plugin.json', JSON.stringify({ name: 42 }));

		const discovery = createDiscovery();
		discovery.start(mockEnablementModel);
		await discovery.setSourcesAndRefresh([missingUri, blankUri, nonStringUri]);

		const plugins = getDiscoveredPlugins(discovery);
		assert.deepStrictEqual(
			plugins.map(p => p.label).sort(),
			['blank-name', 'missing-name', 'non-string-name'],
		);
	}));

	test('Open Plugin format takes priority over Claude format', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		// Plugin has both .plugin/plugin.json and .claude-plugin/plugin.json —
		// the open plugin manifest should be detected first.
		const uri = pluginUri('/plugins/dual-plugin');
		await writeFile('/plugins/dual-plugin/.plugin/plugin.json', JSON.stringify({ name: 'dual-plugin' }));
		await writeFile('/plugins/dual-plugin/.claude-plugin/plugin.json', JSON.stringify({ name: 'dual-plugin' }));

		// Write inline MCP into the open-plugin manifest to verify it's used.
		await writeFile('/plugins/dual-plugin/.plugin/plugin.json', JSON.stringify({
			name: 'dual-plugin',
			mcpServers: { 'open-server': { command: 'echo', args: ['open'] } },
		}));

		// Claude manifest defines a different server to prove it's NOT read.
		await writeFile('/plugins/dual-plugin/.claude-plugin/plugin.json', JSON.stringify({
			name: 'dual-plugin',
			mcpServers: { 'claude-server': { command: 'echo', args: ['claude'] } },
		}));

		const discovery = createDiscovery();
		discovery.start(mockEnablementModel);
		await discovery.setSourcesAndRefresh([uri]);

		const plugins = getDiscoveredPlugins(discovery);
		assert.strictEqual(plugins.length, 1);

		await waitForState(plugins[0].mcpServerDefinitions, defs => defs.length > 0);
		const mcpDefs = plugins[0].mcpServerDefinitions.get();
		assert.strictEqual(mcpDefs.length, 1);
		assert.strictEqual(mcpDefs[0].name, 'open-server');
	}));

	test('Agent Plugin root takes priority and exposes portable and Copilot extension components', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const uri = pluginUri('/plugins/agent-plugin');
		await writeFile('/plugins/agent-plugin/plugin.json', JSON.stringify({
			$schema: AGENT_PLUGIN_SCHEMA,
			name: 'agent-plugin',
			extensions: { 'com.github.copilot': {} },
		}));
		await writeFile('/plugins/agent-plugin/.plugin/plugin.json', JSON.stringify({
			name: 'legacy',
			mcpServers: { legacy: { command: 'node' } },
		}));
		await writeFile('/plugins/agent-plugin/skills/portable/SKILL.md', '---\nname: portable\ndescription: Portable skill\n---');
		await writeFile('/plugins/agent-plugin/commands/ignored.md', '# Ignored');
		await writeFile('/plugins/agent-plugin/agents/ignored.md', '# Ignored');
		await writeFile('/plugins/agent-plugin/com.github.copilot/commands/ship.md', '# Ship');
		await writeFile('/plugins/agent-plugin/com.github.copilot/agents/helper.md', '# Helper');
		await writeFile('/plugins/agent-plugin/com.github.copilot/rules/project.instructions.md', '# Project');
		await writeFile('/plugins/agent-plugin/com.github.copilot/hooks/hooks.json', JSON.stringify({
			hooks: {
				PostToolUse: [{ type: 'command', command: 'echo done' }],
			},
		}));
		await writeFile('/plugins/agent-plugin/.mcp.json', JSON.stringify({ mcpServers: { ignored: { command: 'node' } } }));
		await writeFile('/plugins/agent-plugin/mcp.json', JSON.stringify({
			$schema: AGENT_PLUGIN_MCP_SCHEMA,
			mcpServers: { portable: { type: 'streamable-http', url: 'https://example.com/mcp' } },
		}));

		const discovery = createDiscovery();
		discovery.start(mockEnablementModel);
		await discovery.setSourcesAndRefresh([uri]);

		const plugin = getDiscoveredPlugins(discovery)[0];
		await Promise.all([
			waitForState(plugin.skills, skills => skills.length > 0),
			waitForState(plugin.mcpServerDefinitions, definitions => definitions.length > 0),
			waitForState(plugin.commands, commands => commands.length > 0),
			waitForState(plugin.agents, agents => agents.length > 0),
			waitForState(plugin.hooks, hooks => hooks.length > 0),
			waitForState(plugin.instructions, instructions => instructions.length > 0),
		]);
		assert.deepStrictEqual({
			label: plugin.label,
			skills: plugin.skills.get().map(skill => skill.name),
			mcp: plugin.mcpServerDefinitions.get().map(server => server.name),
			commands: plugin.commands.get().map(command => command.name),
			agents: plugin.agents.get().map(agent => agent.name),
			hooks: plugin.hooks.get().map(hook => hook.type),
			instructions: plugin.instructions.get().map(instruction => instruction.name),
		}, {
			label: 'agent-plugin',
			skills: ['portable'],
			mcp: ['portable'],
			commands: ['ship'],
			agents: ['helper'],
			hooks: ['PostToolUse'],
			instructions: ['project'],
		});
	}));

	test('discovers an Agent Plugin containing only userPromptTransformed', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const uri = pluginUri('/plugins/prompt-transform');
		await writeFile('/plugins/prompt-transform/plugin.json', JSON.stringify({
			$schema: AGENT_PLUGIN_SCHEMA,
			name: 'prompt-transform',
			extensions: { 'com.github.copilot': {} },
		}));
		await writeFile('/plugins/prompt-transform/com.github.copilot/hooks/hooks.json', JSON.stringify({
			hooks: { userPromptTransformed: [{ type: 'command', command: 'echo context' }] },
		}));

		const discovery = createDiscovery();
		discovery.start(mockEnablementModel);
		await discovery.setSourcesAndRefresh([uri]);

		const plugin = getDiscoveredPlugins(discovery)[0];
		await waitForState(plugin.hooks, hooks => hooks.length > 0);
		assert.deepStrictEqual(plugin.hooks.get().map(hook => ({ type: hook.type, originalId: hook.originalId })), [
			{ type: 'UserPromptTransformed', originalId: 'userPromptTransformed' },
		]);
	}));

	test('recognized Agent Plugin without a name uses the directory label without legacy fallback', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const uri = pluginUri('/plugins/rejected-agent-plugin');
		await writeFile('/plugins/rejected-agent-plugin/plugin.json', JSON.stringify({ $schema: AGENT_PLUGIN_SCHEMA }));
		await writeFile('/plugins/rejected-agent-plugin/.plugin/plugin.json', JSON.stringify({ name: 'legacy' }));
		await writeFile('/plugins/rejected-agent-plugin/commands/legacy.md', '# Legacy');

		const discovery = createDiscovery();
		discovery.start(mockEnablementModel);
		await discovery.setSourcesAndRefresh([uri]);

		const plugin = getDiscoveredPlugins(discovery)[0];
		assert.deepStrictEqual({
			format: plugin.format,
			label: plugin.label,
			commands: plugin.commands.get(),
		}, {
			format: PluginFormat.AgentPlugin,
			label: 'rejected-agent-plugin',
			commands: [],
		});
	}));

	test('adding an Agent Plugin manifest re-detects an existing plugin', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const uri = pluginUri('/plugins/updated-plugin');
		await writeFile('/plugins/updated-plugin/.plugin/plugin.json', JSON.stringify({ name: 'legacy' }));
		await writeFile('/plugins/updated-plugin/commands/legacy.md', '# Legacy');

		const discovery = createDiscovery();
		discovery.start(mockEnablementModel);
		await discovery.setSourcesAndRefresh([uri]);
		assert.strictEqual(getDiscoveredPlugins(discovery)[0].format, PluginFormat.OpenPlugin);

		await writeFile('/plugins/updated-plugin/plugin.json', JSON.stringify({ $schema: AGENT_PLUGIN_SCHEMA, name: 'updated' }));
		const plugins = await waitForState(discovery.plugins, value => value?.[0]?.format === PluginFormat.AgentPlugin);

		assert.deepStrictEqual({
			format: plugins?.[0].format,
			commands: plugins?.[0].commands.get(),
		}, {
			format: PluginFormat.AgentPlugin,
			commands: [],
		});
	}));

	test('changing Copilot manifest path rebuilds the plugin entry', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const uri = pluginUri('/plugins/copilot-manifest-move');
		await writeFile('/plugins/copilot-manifest-move/.github/plugin/plugin.json', JSON.stringify({
			name: 'nested',
			agents: { paths: ['nested-agents'], exclusive: true },
		}));
		await writeFile('/plugins/copilot-manifest-move/nested-agents/nested.agent.md', '# Nested');
		await writeFile('/plugins/copilot-manifest-move/root-agents/root.agent.md', '# Root');

		const discovery = createDiscovery();
		discovery.start(mockEnablementModel);
		await discovery.setSourcesAndRefresh([uri]);
		const initialPlugin = getDiscoveredPlugins(discovery)[0];
		await waitForState(initialPlugin.agents, agents => agents.length > 0);
		assert.deepStrictEqual(initialPlugin.agents.get().map(agent => agent.name), ['nested.agent']);

		await writeFile('/plugins/copilot-manifest-move/plugin.json', JSON.stringify({
			name: 'root',
			agents: { paths: ['root-agents'], exclusive: true },
		}));
		const updatedPlugins = await waitForState(discovery.plugins, plugins => plugins?.[0] !== initialPlugin);
		const updatedPlugin = updatedPlugins?.[0];
		assert.ok(updatedPlugin);
		await waitForState(updatedPlugin.agents, agents => agents.some(agent => agent.name === 'root.agent'));

		assert.deepStrictEqual({
			replaced: updatedPlugin !== initialPlugin,
			agents: updatedPlugin.agents.get().map(agent => agent.name),
		}, {
			replaced: true,
			agents: ['root.agent'],
		});
	}));

	test('Open Plugin reads MCP definitions from .plugin/plugin.json inline', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const uri = pluginUri('/plugins/mcp-plugin');
		await writeFile('/plugins/mcp-plugin/.plugin/plugin.json', JSON.stringify({
			name: 'mcp-plugin',
			mcpServers: {
				'my-server': { command: 'node', args: ['server.js'] },
			},
		}));

		const discovery = createDiscovery();
		discovery.start(mockEnablementModel);
		await discovery.setSourcesAndRefresh([uri]);

		const plugins = getDiscoveredPlugins(discovery);
		assert.strictEqual(plugins.length, 1);

		await waitForState(plugins[0].mcpServerDefinitions, defs => defs.length > 0);
		const mcpDefs = plugins[0].mcpServerDefinitions.get();
		assert.deepStrictEqual(mcpDefs.map(d => d.name), ['my-server']);
		assert.strictEqual(mcpDefs[0].defaultCwd?.toString(), uri.toString());
	}));

	test('Open Plugin reads MCP definitions from standalone .mcp.json', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const uri = pluginUri('/plugins/mcp-standalone');
		await writeFile('/plugins/mcp-standalone/.plugin/plugin.json', JSON.stringify({ name: 'mcp-standalone' }));
		await writeFile('/plugins/mcp-standalone/.mcp.json', JSON.stringify({
			mcpServers: {
				'standalone-server': { command: 'python', args: ['serve.py'] },
			},
		}));

		const discovery = createDiscovery();
		discovery.start(mockEnablementModel);
		await discovery.setSourcesAndRefresh([uri]);

		const plugins = getDiscoveredPlugins(discovery);
		assert.strictEqual(plugins.length, 1);

		await waitForState(plugins[0].mcpServerDefinitions, defs => defs.length > 0);
		assert.strictEqual(plugins[0].mcpServerDefinitions.get()[0].name, 'standalone-server');
	}));

	test('reads skills from skills/ subdirectories', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const uri = pluginUri('/plugins/skills-plugin');
		await writeFile('/plugins/skills-plugin/.plugin/plugin.json', JSON.stringify({ name: 'skills-plugin' }));
		await writeFile('/plugins/skills-plugin/skills/deploy/SKILL.md', '# Deploy skill');
		await writeFile('/plugins/skills-plugin/skills/lint/SKILL.md', '# Lint skill');

		const discovery = createDiscovery();
		discovery.start(mockEnablementModel);
		await discovery.setSourcesAndRefresh([uri]);

		const plugins = getDiscoveredPlugins(discovery);
		assert.strictEqual(plugins.length, 1);

		await waitForState(plugins[0].skills, s => s.length > 0);
		const skillNames = plugins[0].skills.get().map(s => s.name).sort();
		assert.deepStrictEqual(skillNames, ['deploy', 'lint']);
	}));

	test('reads root-level SKILL.md as a fallback skill', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const uri = pluginUri('/plugins/root-skill');
		await writeFile('/plugins/root-skill/.plugin/plugin.json', JSON.stringify({ name: 'root-skill' }));
		await writeFile('/plugins/root-skill/SKILL.md', '# Visual Explainer');

		const discovery = createDiscovery();
		discovery.start(mockEnablementModel);
		await discovery.setSourcesAndRefresh([uri]);

		const plugins = getDiscoveredPlugins(discovery);
		assert.strictEqual(plugins.length, 1);

		await waitForState(plugins[0].skills, s => s.length > 0);
		assert.deepStrictEqual(
			plugins[0].skills.get().map(s => s.name),
			['root-skill'],
		);
	}));

	test('root-level SKILL.md is ignored when skills/ has content', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const uri = pluginUri('/plugins/root-skill-ignored');
		await writeFile('/plugins/root-skill-ignored/.plugin/plugin.json', JSON.stringify({ name: 'root-skill-ignored' }));
		await writeFile('/plugins/root-skill-ignored/SKILL.md', '# Root skill');
		await writeFile('/plugins/root-skill-ignored/skills/real/SKILL.md', '# Real skill');

		const discovery = createDiscovery();
		discovery.start(mockEnablementModel);
		await discovery.setSourcesAndRefresh([uri]);

		const plugins = getDiscoveredPlugins(discovery);
		assert.strictEqual(plugins.length, 1);

		await waitForState(plugins[0].skills, s => s.length > 0);
		assert.deepStrictEqual(
			plugins[0].skills.get().map(s => s.name),
			['real'],
		);
	}));

	test('reads agents from agents/ directory', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const uri = pluginUri('/plugins/agents-plugin');
		await writeFile('/plugins/agents-plugin/.plugin/plugin.json', JSON.stringify({ name: 'agents-plugin' }));
		await writeFile('/plugins/agents-plugin/agents/reviewer.md', '---\nname: reviewer\n---\nYou review code.');

		const discovery = createDiscovery();
		discovery.start(mockEnablementModel);
		await discovery.setSourcesAndRefresh([uri]);

		const plugins = getDiscoveredPlugins(discovery);
		assert.strictEqual(plugins.length, 1);

		await waitForState(plugins[0].agents, a => a.length > 0);
		assert.strictEqual(plugins[0].agents.get()[0].name, 'reviewer');
	}));

	test('reads Automation blueprints from Agent Plugin default and configured directories', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const uri = pluginUri('/plugins/automation-plugin');
		await writeFile('/plugins/automation-plugin/plugin.json', JSON.stringify({
			$schema: AGENT_PLUGIN_SCHEMA,
			name: 'automation-plugin',
			extensions: {
				'com.github.copilot': {
					automations: { paths: ['./custom-automations/'] },
				},
			},
		}));
		await writeFile('/plugins/automation-plugin/automations/daily-review.automation.md', [
			'---',
			'version: 1',
			'id: daily-review',
			'name: Daily review',
			'schedule:',
			'  kind: cron',
			'  expression: "0 9 * * *"',
			'  timeZone: local',
			'---',
			'Review the workspace.',
		].join('\n'));
		await writeFile('/plugins/automation-plugin/com.github.copilot/custom-automations/weekly-review.automation.md', [
			'---',
			'version: 1',
			'id: weekly-review',
			'name: Weekly review',
			'schedule:',
			'  kind: cron',
			'  expression: "30 10 * * 5"',
			'  timeZone: local',
			'---',
			'Review the workspace for the past week.',
		].join('\n'));
		await writeFile('/plugins/automation-plugin/automations/invalid.automation.md', 'Not a blueprint');

		const discovery = createDiscovery();
		discovery.start(mockEnablementModel);
		await discovery.setSourcesAndRefresh([uri]);

		const plugins = getDiscoveredPlugins(discovery);
		await waitForState(plugins[0].automations, automations => automations.length === 2);
		assert.deepStrictEqual(plugins[0].automations.get().map(automation => ({
			id: automation.blueprint.id,
			name: automation.blueprint.name,
			schedule: automation.blueprint.schedule,
			path: automation.uri.path,
		})), [
			{
				id: 'daily-review',
				name: 'Daily review',
				schedule: { interval: 'daily', scheduleHour: 9, scheduleMinute: 0, scheduleDay: 0 },
				path: '/plugins/automation-plugin/automations/daily-review.automation.md',
			},
			{
				id: 'weekly-review',
				name: 'Weekly review',
				schedule: { interval: 'weekly', scheduleHour: 10, scheduleMinute: 30, scheduleDay: 5 },
				path: '/plugins/automation-plugin/com.github.copilot/custom-automations/weekly-review.automation.md',
			},
		]);
	}));

	test('manifest skills field adds supplemental skill directories', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const uri = pluginUri('/plugins/custom-skills');
		await writeFile('/plugins/custom-skills/.plugin/plugin.json', JSON.stringify({
			name: 'custom-skills',
			skills: './extra-skills/',
		}));
		await writeFile('/plugins/custom-skills/skills/default-skill/SKILL.md', '# Default skill');
		await writeFile('/plugins/custom-skills/extra-skills/bonus-skill/SKILL.md', '# Bonus skill');

		const discovery = createDiscovery();
		discovery.start(mockEnablementModel);
		await discovery.setSourcesAndRefresh([uri]);

		const plugins = getDiscoveredPlugins(discovery);
		assert.strictEqual(plugins.length, 1);

		await waitForState(plugins[0].skills, s => s.length >= 2);
		assert.deepStrictEqual(
			plugins[0].skills.get().map(s => s.name).sort(),
			['bonus-skill', 'default-skill'],
		);
	}));

	test('manifest skills field with exclusive mode skips default directory', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const uri = pluginUri('/plugins/exclusive-skills');
		await writeFile('/plugins/exclusive-skills/.plugin/plugin.json', JSON.stringify({
			name: 'exclusive-skills',
			skills: { paths: ['./only-here/'], exclusive: true },
		}));
		await writeFile('/plugins/exclusive-skills/skills/ignored/SKILL.md', '# Should be ignored');
		await writeFile('/plugins/exclusive-skills/only-here/visible/SKILL.md', '# Should be visible');

		const discovery = createDiscovery();
		discovery.start(mockEnablementModel);
		await discovery.setSourcesAndRefresh([uri]);

		const plugins = getDiscoveredPlugins(discovery);
		assert.strictEqual(plugins.length, 1);

		await waitForState(plugins[0].skills, s => s.length > 0);
		assert.deepStrictEqual(
			plugins[0].skills.get().map(s => s.name),
			['visible'],
		);
	}));

	test('manifest commands field with string array scans multiple directories', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const uri = pluginUri('/plugins/multi-commands');
		await writeFile('/plugins/multi-commands/.plugin/plugin.json', JSON.stringify({
			name: 'multi-commands',
			commands: ['./cmd1/', './cmd2/'],
		}));
		await writeFile('/plugins/multi-commands/commands/default.md', '# Default');
		await writeFile('/plugins/multi-commands/cmd1/alpha.md', '# Alpha');
		await writeFile('/plugins/multi-commands/cmd2/beta.md', '# Beta');

		const discovery = createDiscovery();
		discovery.start(mockEnablementModel);
		await discovery.setSourcesAndRefresh([uri]);

		const plugins = getDiscoveredPlugins(discovery);
		assert.strictEqual(plugins.length, 1);

		await waitForState(plugins[0].commands, c => c.length >= 3);
		assert.deepStrictEqual(
			plugins[0].commands.get().map(c => c.name).sort(),
			['alpha', 'beta', 'default'],
		);
	}));

	test('manifest agents field adds supplemental agent directories', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const uri = pluginUri('/plugins/custom-agents');
		await writeFile('/plugins/custom-agents/.plugin/plugin.json', JSON.stringify({
			name: 'custom-agents',
			agents: './extra-agents/',
		}));
		await writeFile('/plugins/custom-agents/agents/default-agent.md', '# Default');
		await writeFile('/plugins/custom-agents/extra-agents/bonus-agent.md', '# Bonus');

		const discovery = createDiscovery();
		discovery.start(mockEnablementModel);
		await discovery.setSourcesAndRefresh([uri]);

		const plugins = getDiscoveredPlugins(discovery);
		assert.strictEqual(plugins.length, 1);

		await waitForState(plugins[0].agents, a => a.length >= 2);
		assert.deepStrictEqual(
			plugins[0].agents.get().map(a => a.name).sort(),
			['bonus-agent', 'default-agent'],
		);
	}));

	test('path traversal in manifest is rejected', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const uri = pluginUri('/plugins/traversal');
		await writeFile('/plugins/traversal/.plugin/plugin.json', JSON.stringify({
			name: 'traversal',
			skills: '../outside/',
		}));
		await writeFile('/plugins/outside/evil/SKILL.md', '# Evil skill');

		const discovery = createDiscovery();
		discovery.start(mockEnablementModel);
		await discovery.setSourcesAndRefresh([uri]);

		const plugins = getDiscoveredPlugins(discovery);
		assert.strictEqual(plugins.length, 1);

		// Only default skills/ directory should be scanned; the traversal path is rejected.
		// Since there are no skills in skills/, result should be empty.
		await waitForState(plugins[0].skills, () => true);
		assert.deepStrictEqual(plugins[0].skills.get(), []);
	}));

	test('duplicate names across directories deduplicate (first wins)', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const uri = pluginUri('/plugins/dedup');
		await writeFile('/plugins/dedup/.plugin/plugin.json', JSON.stringify({
			name: 'dedup',
			commands: './extra-commands/',
		}));
		await writeFile('/plugins/dedup/commands/shared.md', '# Default version');
		await writeFile('/plugins/dedup/extra-commands/shared.md', '# Custom version');

		const discovery = createDiscovery();
		discovery.start(mockEnablementModel);
		await discovery.setSourcesAndRefresh([uri]);

		const plugins = getDiscoveredPlugins(discovery);
		assert.strictEqual(plugins.length, 1);

		await waitForState(plugins[0].commands, c => c.length > 0);
		const cmds = plugins[0].commands.get();
		assert.strictEqual(cmds.length, 1);
		assert.strictEqual(cmds[0].name, 'shared');
		// The default directory is scanned first, so the URI should come from commands/
		assert.ok(cmds[0].uri.path.includes('/commands/shared.md'));
	}));

	test('discovers components without a manifest', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const uri = pluginUri('/plugins/no-manifest');
		await writeFile('/plugins/no-manifest/commands/hello.md', '# Hello');
		await writeFile('/plugins/no-manifest/skills/my-skill/SKILL.md', '# My skill');
		await writeFile('/plugins/no-manifest/agents/helper.md', '# Helper');
		await writeFile('/plugins/no-manifest/rules/prefer-const.mdc', '---\ndescription: Prefer const\n---\nUse const.');

		const discovery = createDiscovery();
		discovery.start(mockEnablementModel);
		await discovery.setSourcesAndRefresh([uri]);

		const plugins = getDiscoveredPlugins(discovery);
		assert.strictEqual(plugins.length, 1);
		assert.strictEqual(plugins[0].label, 'no-manifest');

		await waitForState(plugins[0].commands, c => c.length > 0);
		assert.strictEqual(plugins[0].commands.get()[0].name, 'hello');

		await waitForState(plugins[0].skills, s => s.length > 0);
		assert.strictEqual(plugins[0].skills.get()[0].name, 'my-skill');

		await waitForState(plugins[0].agents, a => a.length > 0);
		assert.strictEqual(plugins[0].agents.get()[0].name, 'helper');

		await waitForState(plugins[0].instructions, i => i.length > 0);
		assert.strictEqual(plugins[0].instructions.get()[0].name, 'prefer-const');
	}));

	test('reads hooks from default hooks/hooks.json', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const uri = pluginUri('/plugins/hooks-default');
		await writeFile('/plugins/hooks-default/.plugin/plugin.json', JSON.stringify({ name: 'hooks-default' }));
		await writeFile('/plugins/hooks-default/hooks/hooks.json', JSON.stringify({
			hooks: {
				PostToolUse: [{ matcher: 'Write', hooks: [{ type: 'command', command: 'echo done' }] }],
			},
		}));

		const discovery = createDiscovery();
		discovery.start(mockEnablementModel);
		await discovery.setSourcesAndRefresh([uri]);

		const plugins = getDiscoveredPlugins(discovery);
		assert.strictEqual(plugins.length, 1);
		await waitForState(plugins[0].hooks, h => h.length > 0);
		assert.strictEqual(plugins[0].hooks.get().length, 1);
	}));

	test('reads inline hooks from manifest', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const uri = pluginUri('/plugins/hooks-inline');
		await writeFile('/plugins/hooks-inline/.plugin/plugin.json', JSON.stringify({
			name: 'hooks-inline',
			hooks: {
				hooks: {
					SessionStart: [{ hooks: [{ type: 'command', command: 'echo start' }] }],
				},
			},
		}));

		const discovery = createDiscovery();
		discovery.start(mockEnablementModel);
		await discovery.setSourcesAndRefresh([uri]);

		const plugins = getDiscoveredPlugins(discovery);
		assert.strictEqual(plugins.length, 1);
		await waitForState(plugins[0].hooks, h => h.length > 0);
		assert.strictEqual(plugins[0].hooks.get().length, 1);
	}));

	test('reads hooks from custom path in manifest', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const uri = pluginUri('/plugins/hooks-custom');
		await writeFile('/plugins/hooks-custom/.plugin/plugin.json', JSON.stringify({
			name: 'hooks-custom',
			hooks: './config/my-hooks.json',
		}));
		await writeFile('/plugins/hooks-custom/config/my-hooks.json', JSON.stringify({
			hooks: {
				PostToolUse: [{ matcher: 'Edit', hooks: [{ type: 'command', command: 'echo edited' }] }],
			},
		}));

		const discovery = createDiscovery();
		discovery.start(mockEnablementModel);
		await discovery.setSourcesAndRefresh([uri]);

		const plugins = getDiscoveredPlugins(discovery);
		assert.strictEqual(plugins.length, 1);
		await waitForState(plugins[0].hooks, h => h.length > 0);
		assert.strictEqual(plugins[0].hooks.get().length, 1);
	}));

	test('reads MCP from custom path in manifest', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const uri = pluginUri('/plugins/mcp-custom');
		await writeFile('/plugins/mcp-custom/.plugin/plugin.json', JSON.stringify({
			name: 'mcp-custom',
			mcpServers: './config/servers.json',
		}));
		await writeFile('/plugins/mcp-custom/config/servers.json', JSON.stringify({
			mcpServers: {
				'custom-server': { command: 'node', args: ['custom.js'] },
			},
		}));

		const discovery = createDiscovery();
		discovery.start(mockEnablementModel);
		await discovery.setSourcesAndRefresh([uri]);

		const plugins = getDiscoveredPlugins(discovery);
		assert.strictEqual(plugins.length, 1);
		await waitForState(plugins[0].mcpServerDefinitions, d => d.length > 0);
		assert.strictEqual(plugins[0].mcpServerDefinitions.get()[0].name, 'custom-server');
	}));

	test('inline MCP in manifest takes priority over standalone .mcp.json', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const uri = pluginUri('/plugins/mcp-merged');
		await writeFile('/plugins/mcp-merged/.plugin/plugin.json', JSON.stringify({
			name: 'mcp-merged',
			mcpServers: {
				'inline-server': { command: 'echo', args: ['inline'] },
			},
		}));
		await writeFile('/plugins/mcp-merged/.mcp.json', JSON.stringify({
			mcpServers: {
				'file-server': { command: 'echo', args: ['file'] },
			},
		}));

		const discovery = createDiscovery();
		discovery.start(mockEnablementModel);
		await discovery.setSourcesAndRefresh([uri]);

		const plugins = getDiscoveredPlugins(discovery);
		assert.strictEqual(plugins.length, 1);

		// When inline mcpServers is an object in the manifest, it is treated as
		// embedded configuration and the default .mcp.json file is not read.
		// Wait for the inline server to appear (manifest loads asynchronously).
		await waitForState(plugins[0].mcpServerDefinitions, d =>
			[...d].some(s => s.name === 'inline-server'));
		assert.deepStrictEqual(
			plugins[0].mcpServerDefinitions.get().map(d => d.name),
			['inline-server'],
		);
	}));

	test('PLUGIN_ROOT expansion in hook commands', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const uri = pluginUri('/plugins/root-expansion');
		await writeFile('/plugins/root-expansion/.plugin/plugin.json', JSON.stringify({
			name: 'root-expansion',
			hooks: {
				hooks: {
					PostToolUse: [{
						hooks: [{
							type: 'command',
							command: '${PLUGIN_ROOT}/scripts/format.sh',
						}],
					}],
				},
			},
		}));

		const discovery = createDiscovery();
		discovery.start(mockEnablementModel);
		await discovery.setSourcesAndRefresh([uri]);

		const plugins = getDiscoveredPlugins(discovery);
		assert.strictEqual(plugins.length, 1);
		await waitForState(plugins[0].hooks, h => h.length > 0);

		const hookCommands = plugins[0].hooks.get()[0].hooks;
		assert.ok(hookCommands.length > 0);
		// ${PLUGIN_ROOT} should be expanded to the plugin's fsPath
		const command = hookCommands[0].command;
		assert.ok(command && !command.includes('${PLUGIN_ROOT}'), `Expected PLUGIN_ROOT to be expanded, got: ${command}`);
	}));

	test('Copilot plugin hooks expose PLUGIN_ROOT', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const uri = pluginUri('/plugins/copilot-root-expansion');
		await writeFile('/plugins/copilot-root-expansion/plugin.json', JSON.stringify({
			name: 'copilot-root-expansion',
			hooks: {
				hooks: {
					PostToolUse: [{
						hooks: [{
							type: 'command',
							command: 'echo ${PLUGIN_ROOT}',
						}],
					}],
				},
			},
		}));

		const discovery = createDiscovery();
		discovery.start(mockEnablementModel);
		await discovery.setSourcesAndRefresh([uri]);

		const plugins = getDiscoveredPlugins(discovery);
		await waitForState(plugins[0].hooks, hooks => hooks.length > 0);

		assert.deepStrictEqual(plugins[0].hooks.get()[0].hooks.map(hook => ({
			command: hook.command,
			env: hook.env,
		})), [{
			command: `echo ${uri.fsPath}`,
			env: { PLUGIN_ROOT: uri.fsPath },
		}]);
	}));

	test('manifest commands field pointing to a specific file', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const uri = pluginUri('/plugins/cmd-file');
		await writeFile('/plugins/cmd-file/.plugin/plugin.json', JSON.stringify({
			name: 'cmd-file',
			commands: './special/deploy.md',
		}));
		await writeFile('/plugins/cmd-file/commands/default.md', '# Default');
		await writeFile('/plugins/cmd-file/special/deploy.md', '# Deploy');

		const discovery = createDiscovery();
		discovery.start(mockEnablementModel);
		await discovery.setSourcesAndRefresh([uri]);

		const plugins = getDiscoveredPlugins(discovery);
		assert.strictEqual(plugins.length, 1);

		await waitForState(plugins[0].commands, c => c.length >= 2);
		assert.deepStrictEqual(
			plugins[0].commands.get().map(c => c.name).sort(),
			['default', 'deploy'],
		);
	}));

	test('manifest commands field with array of specific files', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const uri = pluginUri('/plugins/cmd-files');
		await writeFile('/plugins/cmd-files/.plugin/plugin.json', JSON.stringify({
			name: 'cmd-files',
			commands: ['./extras/alpha.md', './extras/beta.md'],
		}));
		await writeFile('/plugins/cmd-files/extras/alpha.md', '# Alpha');
		await writeFile('/plugins/cmd-files/extras/beta.md', '# Beta');

		const discovery = createDiscovery();
		discovery.start(mockEnablementModel);
		await discovery.setSourcesAndRefresh([uri]);

		const plugins = getDiscoveredPlugins(discovery);
		assert.strictEqual(plugins.length, 1);

		await waitForState(plugins[0].commands, c => c.length >= 2);
		assert.deepStrictEqual(
			plugins[0].commands.get().map(c => c.name).sort(),
			['alpha', 'beta'],
		);
	}));

	test('manifest agents field pointing to a specific file', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const uri = pluginUri('/plugins/agent-file');
		await writeFile('/plugins/agent-file/.plugin/plugin.json', JSON.stringify({
			name: 'agent-file',
			agents: './custom/specialist.md',
		}));
		await writeFile('/plugins/agent-file/agents/default.md', '# Default');
		await writeFile('/plugins/agent-file/custom/specialist.md', '# Specialist');

		const discovery = createDiscovery();
		discovery.start(mockEnablementModel);
		await discovery.setSourcesAndRefresh([uri]);

		const plugins = getDiscoveredPlugins(discovery);
		assert.strictEqual(plugins.length, 1);

		await waitForState(plugins[0].agents, a => a.length >= 2);
		assert.deepStrictEqual(
			plugins[0].agents.get().map(a => a.name).sort(),
			['default', 'specialist'],
		);
	}));

	test('manifest skills field pointing to a specific skill directory', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const uri = pluginUri('/plugins/skill-dir');
		await writeFile('/plugins/skill-dir/.plugin/plugin.json', JSON.stringify({
			name: 'skill-dir',
			skills: './custom/my-skill',
		}));
		await writeFile('/plugins/skill-dir/custom/my-skill/SKILL.md', '# My Skill');

		const discovery = createDiscovery();
		discovery.start(mockEnablementModel);
		await discovery.setSourcesAndRefresh([uri]);

		const plugins = getDiscoveredPlugins(discovery);
		assert.strictEqual(plugins.length, 1);

		await waitForState(plugins[0].skills, s => s.length > 0);
		assert.deepStrictEqual(
			plugins[0].skills.get().map(s => s.name),
			['my-skill'],
		);
	}));

	test('manifest hooks field pointing to a specific file', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const uri = pluginUri('/plugins/hook-file');
		await writeFile('/plugins/hook-file/.plugin/plugin.json', JSON.stringify({
			name: 'hook-file',
			hooks: './config/custom-hooks.json',
		}));
		await writeFile('/plugins/hook-file/config/custom-hooks.json', JSON.stringify({
			hooks: {
				SessionStart: [{ hooks: [{ type: 'command', command: 'echo hi' }] }],
			},
		}));

		const discovery = createDiscovery();
		discovery.start(mockEnablementModel);
		await discovery.setSourcesAndRefresh([uri]);

		const plugins = getDiscoveredPlugins(discovery);
		assert.strictEqual(plugins.length, 1);
		await waitForState(plugins[0].hooks, h => h.length > 0);
		assert.strictEqual(plugins[0].hooks.get().length, 1);
	}));

	test('manifest mcpServers field pointing to a specific file', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const uri = pluginUri('/plugins/mcp-file');
		await writeFile('/plugins/mcp-file/.plugin/plugin.json', JSON.stringify({
			name: 'mcp-file',
			mcpServers: './config/servers.json',
		}));
		await writeFile('/plugins/mcp-file/config/servers.json', JSON.stringify({
			mcpServers: {
				'custom-server': { command: 'node', args: ['serve.js'] },
			},
		}));

		const discovery = createDiscovery();
		discovery.start(mockEnablementModel);
		await discovery.setSourcesAndRefresh([uri]);

		const plugins = getDiscoveredPlugins(discovery);
		assert.strictEqual(plugins.length, 1);
		await waitForState(plugins[0].mcpServerDefinitions, d => d.length > 0);
		assert.strictEqual(plugins[0].mcpServerDefinitions.get()[0].name, 'custom-server');
	}));

	test('reads rules from rules/ directory with .mdc extension', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const uri = pluginUri('/plugins/rules-plugin');
		await writeFile('/plugins/rules-plugin/.plugin/plugin.json', JSON.stringify({ name: 'rules-plugin' }));
		await writeFile('/plugins/rules-plugin/rules/prefer-const.mdc', '---\ndescription: Prefer const\n---\nUse const.');
		await writeFile('/plugins/rules-plugin/rules/error-handling.mdc', '---\ndescription: Error handling\n---\nAlways handle errors.');

		const discovery = createDiscovery();
		discovery.start(mockEnablementModel);
		await discovery.setSourcesAndRefresh([uri]);

		const plugins = getDiscoveredPlugins(discovery);
		assert.strictEqual(plugins.length, 1);

		await waitForState(plugins[0].instructions, i => i.length >= 2);
		assert.deepStrictEqual(
			plugins[0].instructions.get().map(i => i.name).sort(),
			['error-handling', 'prefer-const'],
		);
	}));

	test('reads rules with .md and .instructions.md extensions', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const uri = pluginUri('/plugins/rules-mixed');
		await writeFile('/plugins/rules-mixed/.plugin/plugin.json', JSON.stringify({ name: 'rules-mixed' }));
		await writeFile('/plugins/rules-mixed/rules/rule-a.mdc', 'Rule A');
		await writeFile('/plugins/rules-mixed/rules/rule-b.md', 'Rule B');
		await writeFile('/plugins/rules-mixed/rules/rule-c.instructions.md', 'Rule C');

		const discovery = createDiscovery();
		discovery.start(mockEnablementModel);
		await discovery.setSourcesAndRefresh([uri]);

		const plugins = getDiscoveredPlugins(discovery);
		assert.strictEqual(plugins.length, 1);

		await waitForState(plugins[0].instructions, i => i.length >= 3);
		assert.deepStrictEqual(
			plugins[0].instructions.get().map(i => i.name).sort(),
			['rule-a', 'rule-b', 'rule-c'],
		);
	}));

	test('manifest rules field adds supplemental rule directories', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const uri = pluginUri('/plugins/custom-rules');
		await writeFile('/plugins/custom-rules/.plugin/plugin.json', JSON.stringify({
			name: 'custom-rules',
			rules: './extra-rules/',
		}));
		await writeFile('/plugins/custom-rules/rules/default-rule.mdc', 'Default rule');
		await writeFile('/plugins/custom-rules/extra-rules/bonus-rule.mdc', 'Bonus rule');

		const discovery = createDiscovery();
		discovery.start(mockEnablementModel);
		await discovery.setSourcesAndRefresh([uri]);

		const plugins = getDiscoveredPlugins(discovery);
		assert.strictEqual(plugins.length, 1);

		await waitForState(plugins[0].instructions, i => i.length >= 2);
		assert.deepStrictEqual(
			plugins[0].instructions.get().map(i => i.name).sort(),
			['bonus-rule', 'default-rule'],
		);
	}));

	test('manifest rules field with exclusive mode skips default directory', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const uri = pluginUri('/plugins/exclusive-rules');
		await writeFile('/plugins/exclusive-rules/.plugin/plugin.json', JSON.stringify({
			name: 'exclusive-rules',
			rules: { paths: ['./only-here/'], exclusive: true },
		}));
		await writeFile('/plugins/exclusive-rules/rules/ignored.mdc', 'Should be ignored');
		await writeFile('/plugins/exclusive-rules/only-here/visible.mdc', 'Should be visible');

		const discovery = createDiscovery();
		discovery.start(mockEnablementModel);
		await discovery.setSourcesAndRefresh([uri]);

		const plugins = getDiscoveredPlugins(discovery);
		assert.strictEqual(plugins.length, 1);

		await waitForState(plugins[0].instructions, i => i.length === 1 && i[0].name === 'visible');
		assert.deepStrictEqual(
			plugins[0].instructions.get().map(i => i.name),
			['visible'],
		);
	}));

	test('rule name strips longest matching suffix first', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const uri = pluginUri('/plugins/suffix-rules');
		await writeFile('/plugins/suffix-rules/.plugin/plugin.json', JSON.stringify({ name: 'suffix-rules' }));
		await writeFile('/plugins/suffix-rules/rules/coding-standards.instructions.md', 'Standards');

		const discovery = createDiscovery();
		discovery.start(mockEnablementModel);
		await discovery.setSourcesAndRefresh([uri]);

		const plugins = getDiscoveredPlugins(discovery);
		assert.strictEqual(plugins.length, 1);

		await waitForState(plugins[0].instructions, i => i.length > 0);
		// Should strip '.instructions.md' (longest match), not just '.md'
		assert.strictEqual(plugins[0].instructions.get()[0].name, 'coding-standards');
	}));

	test('deduplicates rules with the same base name', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const uri = pluginUri('/plugins/dup-rules');
		await writeFile('/plugins/dup-rules/.plugin/plugin.json', JSON.stringify({
			name: 'dup-rules',
			rules: './extra/',
		}));
		// Default directory has 'my-rule.mdc', supplemental has 'my-rule.md' — first wins
		await writeFile('/plugins/dup-rules/rules/my-rule.mdc', 'From default');
		await writeFile('/plugins/dup-rules/extra/my-rule.md', 'From extra');

		const discovery = createDiscovery();
		discovery.start(mockEnablementModel);
		await discovery.setSourcesAndRefresh([uri]);

		const plugins = getDiscoveredPlugins(discovery);
		assert.strictEqual(plugins.length, 1);

		await waitForState(plugins[0].instructions, i => i.length > 0);
		assert.strictEqual(plugins[0].instructions.get().length, 1);
		const instruction = plugins[0].instructions.get()[0];
		assert.strictEqual(instruction.name, 'my-rule');
		assert.ok(instruction.uri.path.endsWith('/rules/my-rule.mdc'));
	}));

	test('PLUGIN_ROOT expansion in inline MCP server definitions', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const uri = pluginUri('/plugins/mcp-root');
		await writeFile('/plugins/mcp-root/.plugin/plugin.json', JSON.stringify({
			name: 'mcp-root',
			mcpServers: {
				'my-server': {
					command: '${PLUGIN_ROOT}/bin/server',
					args: ['--config', '${PLUGIN_ROOT}/config.json'],
					cwd: '${PLUGIN_ROOT}',
					env: { 'CONFIG_DIR': '${PLUGIN_ROOT}/etc' },
				},
			},
		}));

		const discovery = createDiscovery();
		discovery.start(mockEnablementModel);
		await discovery.setSourcesAndRefresh([uri]);

		const plugins = getDiscoveredPlugins(discovery);
		assert.strictEqual(plugins.length, 1);

		await waitForState(plugins[0].mcpServerDefinitions, d => d.length > 0);
		const server = plugins[0].mcpServerDefinitions.get()[0];
		assert.strictEqual(server.name, 'my-server');
		const config: any = server.configuration;
		assert.ok(!config.command.includes('${PLUGIN_ROOT}'), `Expected PLUGIN_ROOT to be expanded in command, got: ${config.command}`);
		assert.ok(!config.args[1].includes('${PLUGIN_ROOT}'), `Expected PLUGIN_ROOT to be expanded in args, got: ${config.args[1]}`);
		assert.ok(!config.cwd.includes('${PLUGIN_ROOT}'), `Expected PLUGIN_ROOT to be expanded in cwd, got: ${config.cwd}`);
		assert.ok(!config.env['CONFIG_DIR'].includes('${PLUGIN_ROOT}'), `Expected PLUGIN_ROOT to be expanded in env, got: ${config.env['CONFIG_DIR']}`);
		assert.strictEqual(config.env['PLUGIN_ROOT'], uri.fsPath, 'Expected PLUGIN_ROOT env var to be set');
	}));

	test('CLAUDE_PLUGIN_ROOT expansion in MCP server definitions from .mcp.json', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const uri = pluginUri('/plugins/claude-mcp-root');
		await writeFile('/plugins/claude-mcp-root/.claude-plugin/plugin.json', JSON.stringify({ name: 'claude-mcp-root' }));
		await writeFile('/plugins/claude-mcp-root/.mcp.json', JSON.stringify({
			mcpServers: {
				'claude-server': {
					command: '${CLAUDE_PLUGIN_ROOT}/run.sh',
					args: ['--dir', '${CLAUDE_PLUGIN_ROOT}/data'],
				},
			},
		}));

		const discovery = createDiscovery();
		discovery.start(mockEnablementModel);
		await discovery.setSourcesAndRefresh([uri]);

		const plugins = getDiscoveredPlugins(discovery);
		assert.strictEqual(plugins.length, 1);

		await waitForState(plugins[0].mcpServerDefinitions, d => d.length > 0);
		const server = plugins[0].mcpServerDefinitions.get()[0];
		const config: any = server.configuration;
		assert.ok(!config.command.includes('${CLAUDE_PLUGIN_ROOT}'), `Expected CLAUDE_PLUGIN_ROOT to be expanded in command, got: ${config.command}`);
		assert.ok(!config.args[1].includes('${CLAUDE_PLUGIN_ROOT}'), `Expected CLAUDE_PLUGIN_ROOT to be expanded in args, got: ${config.args[1]}`);
		assert.strictEqual(config.env['CLAUDE_PLUGIN_ROOT'], uri.fsPath, 'Expected CLAUDE_PLUGIN_ROOT env var to be set');
	}));

	test('Copilot Plugin MCP servers expand root aliases and default cwd to plugin root', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const uri = pluginUri('/plugins/copilot-mcp-root');
		await writeFile('/plugins/copilot-mcp-root/plugin.json', JSON.stringify({ name: 'copilot-mcp-root' }));
		await writeFile('/plugins/copilot-mcp-root/.mcp.json', JSON.stringify({
			mcpServers: {
				'copilot-server': {
					command: '${PLUGIN_ROOT}/bin/server',
					args: ['--data', '${CLAUDE_PLUGIN_ROOT}/data'],
					env: { CONFIG_DIR: '${PLUGIN_ROOT}/etc' },
				},
				'explicit-cwd-server': {
					command: 'node',
					cwd: '/custom/cwd',
				},
			},
		}));

		const discovery = createDiscovery();
		discovery.start(mockEnablementModel);
		await discovery.setSourcesAndRefresh([uri]);

		const plugins = getDiscoveredPlugins(discovery);
		assert.strictEqual(plugins.length, 1);

		await waitForState(plugins[0].mcpServerDefinitions, d => d.length === 2);
		const servers = new Map(plugins[0].mcpServerDefinitions.get().map(server => [server.name, server]));
		const defaultCwdDefinition = servers.get('copilot-server');
		assert.ok(defaultCwdDefinition);
		const defaultCwdConfig = defaultCwdDefinition?.configuration;
		assert.strictEqual(defaultCwdConfig?.type, McpServerType.LOCAL);
		if (defaultCwdConfig?.type !== McpServerType.LOCAL) {
			assert.fail('Expected a local MCP server configuration');
		}
		const explicitCwdConfig = servers.get('explicit-cwd-server')?.configuration;
		assert.strictEqual(explicitCwdConfig?.type, McpServerType.LOCAL);
		if (explicitCwdConfig?.type !== McpServerType.LOCAL) {
			assert.fail('Expected a local MCP server configuration');
		}
		assert.deepStrictEqual({
			defaultCwd: {
				command: defaultCwdConfig.command,
				args: defaultCwdConfig.args,
				cwd: defaultCwdConfig.cwd,
				defaultCwd: defaultCwdDefinition.defaultCwd?.toString(),
				env: defaultCwdConfig.env,
			},
			explicitCwd: {
				command: explicitCwdConfig.command,
				cwd: explicitCwdConfig.cwd,
			},
		}, {
			defaultCwd: {
				command: `${uri.fsPath}/bin/server`,
				args: ['--data', `${uri.fsPath}/data`],
				cwd: undefined,
				defaultCwd: uri.toString(),
				env: {
					CONFIG_DIR: `${uri.fsPath}/etc`,
					PLUGIN_ROOT: uri.fsPath,
					CLAUDE_PLUGIN_ROOT: uri.fsPath,
				},
			},
			explicitCwd: {
				command: 'node',
				cwd: '/custom/cwd',
			},
		});
	}));

	test('watches nested plugin files recursively for live component updates', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const uri = pluginUri('/plugins/live-nested');
		await writeFile('/plugins/live-nested/plugin.json', JSON.stringify({
			$schema: AGENT_PLUGIN_SCHEMA,
			name: 'live-nested',
			version: '1.0.0',
		}));
		await writeFile('/plugins/live-nested/skills/alpha/SKILL.md', '---\nname: alpha\ndescription: Initial\n---');
		await writeFile('/plugins/live-nested/.git/HEAD', 'ref: refs/heads/main\n');
		await writeFile('/plugins/live-nested/dev/node_modules/pkg/package.json', '{}');

		const discovery = createDiscovery();
		discovery.start(mockEnablementModel);
		await discovery.setSourcesAndRefresh([uri]);

		const plugin = getDiscoveredPlugins(discovery)[0];
		await waitForState(plugin.skills, skills => skills.length === 1);

		// Add a nested agent under com.github.copilot/agents/ (directory did not exist initially)
		// and add a second nested skill under skills/beta/SKILL.md.
		await writeFile('/plugins/live-nested/com.github.copilot/agents/poteto.agent.md', '---\nname: Poteto\n---\n');
		await writeFile('/plugins/live-nested/skills/beta/SKILL.md', '---\nname: beta\ndescription: Added\n---');

		await waitForState(plugin.agents, agents => agents.some(agent => agent.name === 'poteto.agent'));
		await waitForState(plugin.skills, skills => skills.length === 2);

		const versionBeforeAssetEdit = plugin.contentVersion!.get();
		await writeFile('/plugins/live-nested/com.github.copilot/extensions/canvas/index.js', 'export default 1;');
		await waitForState(plugin.contentVersion!, version => version > versionBeforeAssetEdit);
		const versionAfterAssetEdit = plugin.contentVersion!.get();

		// Ignored directories (.git and node_modules) must not bump contentVersion.
		await writeFile('/plugins/live-nested/.git/index', 'lock');
		await writeFile('/plugins/live-nested/dev/node_modules/pkg/index.js', 'module.exports = {};');
		await new Promise(resolve => setTimeout(resolve, 25));

		assert.deepStrictEqual({
			agents: plugin.agents.get().map(agent => agent.name),
			skills: plugin.skills.get().map(skill => skill.name),
			assetEditBumpedVersion: versionAfterAssetEdit > versionBeforeAssetEdit,
			ignoredDirsBumpedVersion: plugin.contentVersion!.get() !== versionAfterAssetEdit,
		}, {
			agents: ['poteto.agent'],
			skills: ['alpha', 'beta'],
			assetEditBumpedVersion: true,
			ignoredDirsBumpedVersion: false,
		});
	}));

	test('skips uncorrelated recursive watch when plugin root is an opened workspace folder while keeping correlated component watches', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		await writeFile('/workspace/plugin.json', JSON.stringify({
			$schema: AGENT_PLUGIN_SCHEMA,
			name: 'workspace-plugin',
			version: '1.0.0',
		}));
		await writeFile('/workspace/skills/alpha/SKILL.md', '---\nname: alpha\ndescription: Initial\n---');
		const onDidChangeFolders = store.add(new Emitter<IWorkspaceFoldersChangeEvent>());
		const mutableContextService = new class extends TestContextService {
			override get onDidChangeWorkspaceFolders() { return onDidChangeFolders.event; }
		}(testWorkspace(workspaceRoot));
		const watchSpy = sinon.spy(fileService, 'watch');
		const createWatcherSpy = sinon.spy(fileService, 'createWatcher');

		const discovery = store.add(new TestPluginDiscovery(
			fileService,
			instantiationService.get(IPathService),
			logService,
			mutableContextService,
		));
		discovery.start(mockEnablementModel);
		await discovery.setSourcesAndRefresh([workspaceRoot]);

		const getUncorrelatedRecursiveWatches = () => watchSpy.getCalls()
			.filter(call => {
				const options: IWatchOptions | undefined = call.args[1];
				return options?.recursive === true && options.correlationId === undefined;
			})
			.map(call => call.args[0].toString());

		const watchedWhileOpen = getUncorrelatedRecursiveWatches();
		const plugin = getDiscoveredPlugins(discovery)[0];
		await waitForState(plugin.skills, skills => skills.length === 1);
		const correlatedTargetsWhileOpen = new Set(createWatcherSpy.getCalls().map(call => call.args[0].toString()));
		const versionBefore = plugin.contentVersion!.get();

		await writeFile('/workspace/com.github.copilot/agents/live.agent.md', '---\nname: Live\n---\n');
		await waitForState(plugin.agents, agents => agents.some(agent => agent.name === 'live.agent'));
		const versionAfterEdit = plugin.contentVersion!.get();

		// Removing the folder from the workspace should start watching it recursively.
		const previousFolders = mutableContextService.getWorkspace().folders;
		const nextWorkspace = testWorkspace(URI.from({ scheme: Schemas.inMemory, path: '/other-workspace' }));
		mutableContextService.setWorkspace(nextWorkspace);
		onDidChangeFolders.fire({ added: nextWorkspace.folders, removed: previousFolders, changed: [] });
		const watchedAfterClose = getUncorrelatedRecursiveWatches();

		assert.deepStrictEqual({
			watchedWhileOpen,
			watchesAgentsWhileOpen: correlatedTargetsWhileOpen.has(URI.from({ scheme: Schemas.inMemory, path: '/workspace/com.github.copilot/agents' }).toString()),
			watchesSkillsWhileOpen: correlatedTargetsWhileOpen.has(URI.from({ scheme: Schemas.inMemory, path: '/workspace/skills' }).toString()),
			watchesSkillSubdirWhileOpen: correlatedTargetsWhileOpen.has(URI.from({ scheme: Schemas.inMemory, path: '/workspace/skills/alpha' }).toString()),
			bumpedWhileOpen: versionAfterEdit > versionBefore,
			watchedAfterClose,
		}, {
			watchedWhileOpen: [],
			watchesAgentsWhileOpen: true,
			watchesSkillsWhileOpen: true,
			watchesSkillSubdirWhileOpen: true,
			bumpedWhileOpen: true,
			watchedAfterClose: [workspaceRoot.toString()],
		});
	}));

	test('uses non-recursive watcher for external component files resolved via repositoryUri', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const repoUri = pluginUri('/repo');
		const uri = pluginUri('/repo/plugins/sub');
		const externalHooksUri = pluginUri('/repo/shared/hooks.json');
		await writeFile('/repo/plugins/sub/.plugin/plugin.json', JSON.stringify({
			name: 'sub-plugin',
			hooks: '../../shared/hooks.json',
		}));
		await writeFile('/repo/shared/hooks.json', JSON.stringify({
			hooks: {
				SessionStart: [{ hooks: [{ type: 'command', command: 'echo v1' }] }],
			},
		}));
		const watchSpy = sinon.spy(fileService, 'watch');
		const createWatcherSpy = sinon.spy(fileService, 'createWatcher');

		const discovery = createDiscovery();
		discovery.start(mockEnablementModel);
		await discovery.setSourcesWithRepositoryAndRefresh([{ uri, repositoryUri: repoUri }]);

		const plugin = getDiscoveredPlugins(discovery)[0];
		await waitForState(plugin.hooks, hooks => hooks.length === 1);
		await new Promise(resolve => setTimeout(resolve, 25));

		const recursiveFileWatches = watchSpy.getCalls()
			.filter(call => call.args[0].toString() === externalHooksUri.toString() && call.args[1]?.recursive === true)
			.map(call => call.args[0].toString());
		const nonRecursiveFileWatches = createWatcherSpy.getCalls()
			.filter(call => call.args[0].toString() === externalHooksUri.toString())
			.map(call => call.args[0].toString());

		assert.deepStrictEqual({
			recursiveFileWatches,
			nonRecursiveFileWatches,
		}, {
			recursiveFileWatches: [],
			nonRecursiveFileWatches: [externalHooksUri.toString()],
		});
	}));

	test('normalizes Windows backslash realpath URIs when watching symlinked component ancestors', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		class WindowsRealpathInMemoryProvider extends InMemoryFileSystemProvider {
			override get capabilities(): FileSystemProviderCapabilities {
				return super.capabilities | FileSystemProviderCapabilities.FileRealpath;
			}

			async realpath(resource: URI): Promise<string> {
				if (resource.path === '/C:/plugins/win-symlink') {
					return '/C:\\plugins\\win-symlink';
				}
				if (resource.path === '/C:/plugins/win-symlink/linked-root') {
					return '/C:\\external-ancestor';
				}
				throw createFileSystemProviderError('not found', FileSystemProviderErrorCode.FileNotFound);
			}
		}

		const winFileService = store.add(new FileService(logService));
		store.add(winFileService.registerProvider(Schemas.inMemory, store.add(new WindowsRealpathInMemoryProvider())));

		const winPluginUri = URI.from({ scheme: Schemas.inMemory, path: '/C:/plugins/win-symlink' });
		const externalAncestorUri = URI.from({ scheme: Schemas.inMemory, path: '/C:/external-ancestor' });
		await winFileService.createFolder(URI.from({ scheme: Schemas.inMemory, path: '/C:/plugins/win-symlink/.claude-plugin' }));
		await winFileService.writeFile(
			URI.from({ scheme: Schemas.inMemory, path: '/C:/plugins/win-symlink/.claude-plugin/plugin.json' }),
			VSBuffer.fromString(JSON.stringify({ name: 'win-symlink', agents: ['./linked-root/agents'] })),
		);
		await winFileService.createFolder(URI.from({ scheme: Schemas.inMemory, path: '/C:/plugins/win-symlink/linked-root' }));
		await winFileService.createFolder(externalAncestorUri);

		const watchSpy = sinon.spy(winFileService, 'watch');
		const winDiscovery = store.add(new TestPluginDiscovery(
			winFileService,
			instantiationService.get(IPathService),
			logService,
			new TestContextService(testWorkspace(URI.from({ scheme: Schemas.inMemory, path: '/C:/unrelated' }))),
		));
		winDiscovery.start(mockEnablementModel);
		await winDiscovery.setSourcesAndRefresh([winPluginUri]);

		const plugin = getDiscoveredPlugins(winDiscovery)[0];
		await new Promise(resolve => setTimeout(resolve, 25));

		const watchedExternal = watchSpy.getCalls().some(call =>
			call.args[0].path === '/C:/external-ancestor' && call.args[1]?.recursive === true
		);
		const versionBefore = plugin.contentVersion!.get();
		await winFileService.createFolder(URI.from({ scheme: Schemas.inMemory, path: '/C:/external-ancestor/agents' }));
		await winFileService.writeFile(
			URI.from({ scheme: Schemas.inMemory, path: '/C:/external-ancestor/agents/nested.agent.md' }),
			VSBuffer.fromString('---\nname: Nested\n---\n'),
		);
		await waitForState(plugin.contentVersion!, version => version > versionBefore);

		assert.deepStrictEqual({
			watchedExternal,
			bumpedVersion: plugin.contentVersion!.get() > versionBefore,
		}, {
			watchedExternal: true,
			bumpedVersion: true,
		});
	}));
});
