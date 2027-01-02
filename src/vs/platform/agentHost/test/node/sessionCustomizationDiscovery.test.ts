/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CopilotClient } from '@microsoft/copilot-sdk';
import { spy, stub } from 'sinon';
import { DeferredPromise, raceTimeout, timeout } from '../../../../base/common/async.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { CancellationError } from '../../../../base/common/errors.js';
import { Event } from '../../../../base/common/event.js';
import { toDisposable } from '../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../base/common/network.js';
import { URI } from '../../../../base/common/uri.js';
import { basename } from '../../../../base/common/resources.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { FileService } from '../../../files/common/fileService.js';
import { IFileService } from '../../../files/common/files.js';
import { createInMemoryFileService } from '../../../files/test/common/inMemoryFileService.js';
import { TestInstantiationService } from '../../../instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../log/common/log.js';
import { AgentCustomization, CustomizationLoadStatus, CustomizationType, DirectoryCustomization, type SkillCustomization } from '../../common/state/sessionState.js';
import { McpServerStatus } from '../../common/state/protocol/state.js';
import { DEFAULT_MCP_APP } from '../../common/state/protocol/mcpAppDefaults.js';
import { readCustomizationDiscoveryMeta } from '../../common/meta/customizationDiscoveryMeta.js';
import { readCustomizationOrganizationMeta } from '../../common/meta/customizationOrganizationMeta.js';
import { readCustomizationTeamProvided } from '../../common/meta/customizationTeamMeta.js';
import { AGENT_DISCOVERY_CUSTOMIZATION_SCHEME, hasReadableCustomizationContent } from '../../common/agentHostCustomizationUri.js';
import { readSkillArgumentHint } from '../../common/meta/skillCustomizationMeta.js';
import { SessionCustomizationDiscovery, type SessionDiscoveredCustomization } from '../../node/copilot/sessionCustomizationDiscovery.js';
import { AgentConfigurationService, IAgentConfigurationService } from '../../node/agentConfigurationService.js';
import { AgentHostStateManager } from '../../node/agentHostStateManager.js';
import { AgentHostHooksEnabledConfigKey, AgentHostWorkspaceTrustConfigKey, type IAgentHostWorkspaceTrust } from '../../common/agentHostSchema.js';
import { ICopilotHomeService } from '../../../environment/common/copilotHome.js';
import { TestCopilotHomeService } from '../../../environment/test/common/testCopilotHomeService.js';

type AgentsDiscoverRequest = Parameters<CopilotClient['rpc']['agents']['discover']>[0];

suite('SessionCustomizationDiscovery', () => {

	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	let fileService: FileService;
	let instantiationService: TestInstantiationService;
	let configurationService: AgentConfigurationService;
	let workspace: URI;
	let userHome: URI;

	test('SDK exposes instruction cache invalidation through internal RPC', async () => {
		const requests: string[] = [];
		const client = Object.create(CopilotClient.prototype) as CopilotClient;
		Object.defineProperty(client, 'connection', {
			value: {
				sendRequest: async (method: string) => {
					requests.push(method);
				},
			},
		});
		const internalRpc = (client as unknown as { readonly internalRpc: { readonly instructions: { clearCache(): Promise<void> } } }).internalRpc;

		await internalRpc.instructions.clearCache();

		assert.deepStrictEqual(requests, ['instructions.clearCache']);
	});

	setup(() => {
		fileService = createInMemoryFileService(disposables, Schemas.inMemory);

		instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(IFileService, fileService);
		instantiationService.stub(ILogService, new NullLogService());
		configurationService = disposables.add(new AgentConfigurationService(disposables.add(new AgentHostStateManager(new NullLogService())), new NullLogService()));
		setWorkspaceTrust({ enabled: false, trustedUris: [] });
		instantiationService.stub(IAgentConfigurationService, configurationService);

		workspace = URI.from({ scheme: Schemas.inMemory, path: '/workspace' });
		userHome = URI.from({ scheme: Schemas.inMemory, path: '/home' });
		instantiationService.stub(ICopilotHomeService, new TestCopilotHomeService(userHome));
	});


	function setWorkspaceTrust(trust: IAgentHostWorkspaceTrust): void {
		configurationService.updateRootConfig({ [AgentHostWorkspaceTrustConfigKey]: trust });
	}

	async function seed(path: string, content = ''): Promise<URI> {
		const uri = URI.from({ scheme: Schemas.inMemory, path });
		await fileService.writeFile(uri, VSBuffer.fromString(content));
		return uri;
	}

	// Mirror `URI.file`'s separator normalization (it rewrites `\` → `/` on Windows) so a
	// round-trip through `.fsPath` — used by `projectPath` attribution in discovery — matches
	// on Windows too, where `URI.fsPath` yields backslashes.
	const inMemoryPathToUri = (path: string) => URI.from({ scheme: Schemas.inMemory, path: path.replace(/\\/g, '/') });

	function hookDiscoveryClient(discover: CopilotClient['rpc']['hooks']['discover']): CopilotClient {
		return {
			rpc: {
				hooks: { discover },
				plugins: { list: async () => ({ plugins: [] }) },
				mcp: { discover: async () => ({ servers: [] }) },
				agents: { getDiscoveryPaths: async () => ({ paths: [] }), discover: async () => ({ agents: [] }) },
				instructions: { getDiscoveryPaths: async () => ({ paths: [] }), discover: async () => ({ sources: [] }) },
				skills: { getDiscoveryPaths: async () => ({ paths: [] }), discover: async () => ({ skills: [] }) },
			},
		} as unknown as CopilotClient;
	}

	/** The load state of the directory that reports hook files the runtime failed to load. */
	function hookLoadDiagnostics(customizations: readonly SessionDiscoveredCustomization[]) {
		const directory = customizations.find(item => item.uri.endsWith('/hooks/diagnostics'));
		return directory?.type === CustomizationType.Directory ? directory.load : undefined;
	}

	test('groups discovered customizations by parent folder', async () => {
		await seed('/workspace/.github/agents/one.agent.md', '---\nmodel-policy: required\nvscode:\n  welcome-message: Hello\n---\n');
		await seed('/workspace/.github/agents/two.agent.md', '---\nreasoning-effort: medium\n---\n');
		const discovery = disposables.add(instantiationService.createInstance(SessionCustomizationDiscovery, [workspace], userHome, inMemoryPathToUri));
		const client = {
			rpc: {
				hooks: { discover: async () => ({ hooks: [], warnings: [], errors: [] }) },
				mcp: { discover: async () => ({ servers: [] }) },
				agents: {
					discover: async () => ({
						agents: [
							{ id: 'one', name: 'One', description: '', path: '/workspace/.github/agents/one.agent.md', userInvocable: false, model: 'missing', models: ['missing', 'sonnet'], reasoningEffort: 'low' },
							{ id: 'two', name: 'Two', description: '', path: '/workspace/.github/agents/two.agent.md', userInvocable: true },
							{ id: 'three', name: 'Three', description: '', path: '/workspace/.github/other/three.agent.md', userInvocable: false },
						],
					}),
				},
				instructions: { discover: async () => ({ sources: [] }) },
				skills: { discover: async () => ({ skills: [] }) },
			},
		} as unknown as CopilotClient;

		const customizations = await discovery.discover(client, CancellationToken.None);
		const agentDirectories = customizations.filter(customization => customization.contents === 'agent');

		const getPath = (uri: string) => URI.parse(uri).path;

		assert.strictEqual(agentDirectories.length, 2);
		assert.deepStrictEqual(agentDirectories.map(customization => getPath(customization.uri)).sort(), [
			'/workspace/.github/agents',
			'/workspace/.github/other',
		]);
		const agentsInAgentsDir = agentDirectories.find(customization => getPath(customization.uri) === '/workspace/.github/agents');
		assert.ok(agentsInAgentsDir);
		assert.deepStrictEqual(agentsInAgentsDir.children?.map(child => getPath(child.uri)).sort(), [
			'/workspace/.github/agents/one.agent.md',
			'/workspace/.github/agents/two.agent.md',
		]);
		const agent = agentsInAgentsDir.children?.find(child => child.name === 'One');
		assert.deepStrictEqual(agent?.type === CustomizationType.Agent ? { model: agent.model, meta: agent._meta } : undefined, {
			model: 'missing', meta: { userInvocable: false, 'vscode.models': ['missing', 'sonnet'], 'vscode.reasoningEffort': 'low', 'vscode.modelPolicy': 'required', 'vscode.welcomeMessage': 'Hello' },
		});
		assert.deepStrictEqual(agentsInAgentsDir.children?.find(child => child.name === 'Two')?._meta, {
			userInvocable: true, 'vscode.reasoningEffort': 'medium',
		});
	});

	test('projects SDK-native GitHub marketplace plugin customizations as a plugin container', async () => {
		const errors: string[] = [];
		const logService = new class extends NullLogService {
			override error(message: string | Error): void {
				errors.push(String(message));
			}
		}();
		instantiationService.stub(ILogService, logService);

		const pluginRoot = '/home/.copilot/installed-plugins/example';
		await seed(`${pluginRoot}/.github/plugin/plugin.json`, JSON.stringify({ name: 'example-plugin', version: '1.2.3' }));
		const pluginAgent = await seed(`${pluginRoot}/agents/reviewer.agent.md`, '---\nname: reviewer\ndescription: Reviews changes\nuser-invocable: false\ndisable-model-invocation: true\nmodel: test-model\ntools: [read, search]\n---\n');
		await seed(`${pluginRoot}/agents/not-discovered.agent.md`, '---\nname: not-discovered\n---\n');
		const pluginSkill = await seed(`${pluginRoot}/skills/example/SKILL.md`, '---\nname: example\ndescription: Example skill\n---\n');
		const pluginRule = await seed(`${pluginRoot}/rules/example.instructions.md`, '---\nname: Example instruction\n---\n');
		await seed(`${pluginRoot}/skills/not-discovered/SKILL.md`, '---\nname: not-discovered\n---\n');
		await seed(`${pluginRoot}/rules/not-discovered.instructions.md`, 'not discovered');
		const builtinSkill = await seed('/runtime/skills/builtin/SKILL.md', '---\nname: builtin\n---\n');
		const projectSkill = await seed('/workspace/.github/skills/project/SKILL.md', '---\nname: project\n---\n');
		const discovery = disposables.add(instantiationService.createInstance(SessionCustomizationDiscovery, [workspace], userHome, inMemoryPathToUri));
		const client = {
			rpc: {
				plugins: { list: async () => ({ plugins: [{ id: 'opaque-plugin', rootPath: pluginRoot, name: 'example-plugin', version: '1.2.3', enabled: true, marketplace: 'marketplace' }] }) },
				hooks: { discover: async () => ({ hooks: [], warnings: [], errors: [] }) },
				mcp: { discover: async () => ({ servers: [] }) },
				agents: {
					getDiscoveryPaths: async () => ({ paths: [] }),
					discover: async () => ({
						agents: [{ id: 'example-plugin@marketplace:reviewer', name: 'example-plugin:reviewer', description: 'Reviews changes', path: pluginAgent.path, source: 'plugin', pluginId: 'opaque-plugin', userInvocable: false }],
					}),
				},
				instructions: {
					getDiscoveryPaths: async () => ({ paths: [] }),
					discover: async () => ({
						sources: [{ id: 'example-instruction', label: 'Example instruction', description: '', sourcePath: pluginRule.path, type: 'plugin', location: 'plugin', pluginId: 'opaque-plugin' }],
					}),
				},
				skills: {
					getDiscoveryPaths: async () => ({ paths: [{ path: '/workspace/.github/skills' }] }),
					discover: async () => ({
						skills: [
							{ name: 'example', description: '', path: pluginSkill.path, source: 'plugin', pluginId: 'opaque-plugin', enabled: true, userInvocable: true },
							{ name: 'builtin', description: '', path: builtinSkill.path, source: 'builtin', enabled: true, userInvocable: true },
							{ name: 'project', description: '', path: projectSkill.path, source: 'project', enabled: true, userInvocable: true },
						],
					}),
				},
			},
		} as unknown as CopilotClient;

		const customizations = await discovery.discover(client, CancellationToken.None);

		assert.deepStrictEqual({
			errors,
			nativeAgents: customizations.flatMap(customization => customization.type === CustomizationType.Plugin
				? customization.children?.filter(child => child.type === CustomizationType.Agent).map(child => ({
					id: child.id, name: child.name, meta: child._meta,
					disableUserInvocation: child.disableUserInvocation, disableModelInvocation: child.disableModelInvocation,
					model: child.model, tools: child.tools,
				})) ?? []
				: []),
			skillDirectories: customizations
				.filter(customization => customization.type === CustomizationType.Directory && customization.contents === 'skill')
				.map(customization => ({
					uri: customization.uri,
					children: customization.children?.map(child => child.uri),
				})),
			plugins: customizations
				.filter(customization => customization.type === CustomizationType.Plugin)
				.map(customization => ({
					uri: customization.uri,
					name: customization.name,
					version: customization.version,
					children: customization.children?.map(child => ({ type: child.type, uri: child.uri })),
				})),
		}, {
			errors: [],
			nativeAgents: [{
				id: 'example-plugin@marketplace:reviewer', name: 'reviewer', meta: { userInvocable: false, 'vscode.customizationDiscovery': { source: 'plugin', pluginId: 'opaque-plugin' } },
				disableUserInvocation: true, disableModelInvocation: true, model: 'test-model', tools: ['read', 'search'],
			}],
			skillDirectories: [{
				uri: URI.from({ scheme: Schemas.inMemory, path: '/workspace/.github/skills' }).toString(),
				children: [projectSkill.toString()],
			}],
			plugins: [{
				uri: URI.from({ scheme: Schemas.inMemory, path: pluginRoot }).toString(),
				name: 'example-plugin',
				version: '1.2.3',
				children: [
					{ type: CustomizationType.Agent, uri: pluginAgent.toString() },
					{ type: CustomizationType.Skill, uri: pluginSkill.toString() },
					{ type: CustomizationType.Rule, uri: pluginRule.toString() },
				],
			}],
		});
	});

	test('publishes remote agents without local files as selectable native agents', async () => {
		const localAgent = await seed('/workspace/.github/agents/local.agent.md', '---\nname: local\n---\n');
		const discovery = disposables.add(instantiationService.createInstance(SessionCustomizationDiscovery, [workspace], userHome, inMemoryPathToUri));
		const client = {
			rpc: {
				plugins: { list: async () => ({ plugins: [] }) },
				hooks: { discover: async () => ({ hooks: [], warnings: [], errors: [] }) },
				mcp: { discover: async () => ({ servers: [] }) },
				agents: {
					getDiscoveryPaths: async () => ({ paths: [{ path: '/workspace/.github/agents' }] }),
					discover: async () => ({
						agents: [
							{ id: 'local', name: 'local', displayName: 'local', description: '', path: localAgent.path, source: 'project' },
							{ id: 'security-reviewer', name: 'security-reviewer', displayName: 'Security Reviewer', description: 'From org B', source: 'remote', model: 'test-model', tools: ['read'], userInvocable: true },
							{ id: 'docs-writer', name: 'docs-writer', displayName: 'Docs Writer', description: 'From org A', source: 'remote' },
						],
					}),
				},
				instructions: {
					getDiscoveryPaths: async () => ({ paths: [] }),
					discover: async () => ({ sources: [] }),
				},
				skills: {
					getDiscoveryPaths: async () => ({ paths: [] }),
					discover: async () => ({ skills: [] }),
				},
			},
		} as unknown as CopilotClient;

		const customizations = await discovery.discover(client, CancellationToken.None);
		const directories = customizations.filter((customization): customization is DirectoryCustomization => customization.type === CustomizationType.Directory && customization.contents === CustomizationType.Agent);

		assert.deepStrictEqual(directories.map(directory => ({
			uri: directory.uri,
			enabled: directory.enabled,
			children: directory.children?.filter((child): child is AgentCustomization => child.type === CustomizationType.Agent).map(child => ({ id: child.id, uri: child.uri, name: child.name, description: child.description, model: child.model, tools: child.tools })),
		})), [{
			uri: URI.from({ scheme: Schemas.inMemory, path: '/workspace/.github/agents' }).toString(),
			enabled: true,
			children: [{ id: 'local', uri: localAgent.toString(), name: 'local', description: '', model: undefined, tools: undefined }],
		}, {
			uri: 'agent-discovery://copilot/agents/remote',
			enabled: true,
			children: [
				{ id: 'docs-writer', uri: 'agent-discovery://copilot/agents/remote#docs-writer', name: 'Docs Writer', description: 'From org A', model: undefined, tools: undefined },
				{ id: 'security-reviewer', uri: 'agent-discovery://copilot/agents/remote#security-reviewer', name: 'Security Reviewer', description: 'From org B', model: 'test-model', tools: ['read'] },
			],
		}]);
	});

	test('does not infer native plugin roots from contribution paths when inventory has no resolved root', async () => {
		const warnings: string[] = [];
		instantiationService.stub(ILogService, new class extends NullLogService {
			override warn(message: string): void {
				warnings.push(message);
			}
		}());
		const pluginAgent = await seed('/workspace/.github/agents/native.agent.md', '---\nname: native\n---\n');
		await seed('/workspace/.plugin/plugin.json', '{"name":"native"}');
		const discovery = disposables.add(instantiationService.createInstance(SessionCustomizationDiscovery, [workspace], userHome, inMemoryPathToUri));
		const client = {
			rpc: {
				plugins: { list: async () => ({ plugins: [{ id: 'opaque-plugin', name: 'native', enabled: true, marketplace: '', installedFrom: '/workspace' }] }) },
				hooks: { discover: async () => ({ hooks: [], warnings: [], errors: [] }) },
				mcp: { discover: async () => ({ servers: [] }) },
				agents: {
					getDiscoveryPaths: async () => ({ paths: [] }),
					discover: async () => ({
						agents: [{ id: 'plugin:native', name: 'native', path: pluginAgent.path, source: 'plugin', pluginId: 'opaque-plugin' }],
					}),
				},
				instructions: {
					getDiscoveryPaths: async () => ({ paths: [] }),
					discover: async () => ({ sources: [] }),
				},
				skills: {
					getDiscoveryPaths: async () => ({ paths: [] }),
					discover: async () => ({ skills: [] }),
				},
			},
		} as unknown as CopilotClient;
		const customizations = await discovery.discover(client, CancellationToken.None);
		assert.deepStrictEqual({
			agents: customizations.flatMap(customization => customization.children?.filter(child => child.type === CustomizationType.Agent) ?? []),
			warned: warnings.some(message => message.includes('No resolved plugin root')),
		}, {
			agents: [],
			warned: true,
		});
	});

	test('keeps plugin, workspace, and user agents in their source containers', async () => {
		const pluginRoot = '/home/.copilot/installed-plugins/multi-agent';
		await seed(`${pluginRoot}/.github/plugin/plugin.json`, JSON.stringify({ name: 'multi-agent-plugin', version: '1.0.0' }));
		const pluginParent = await seed(`${pluginRoot}/agents/parent.agent.md`, '---\nname: plugin-parent\ndescription: Delegates work\n---\n');
		const pluginSibling = await seed(`${pluginRoot}/agents/sibling.agent.md`, '---\nname: plugin-sibling\ndescription: Completes delegated work\n---\n');
		const workspaceAgent = await seed('/workspace/.github/agents/workspace.agent.md', '---\nname: workspace-agent\ndescription: Works in the repository\n---\n');
		const userAgent = await seed('/home/.copilot/agents/user.agent.md', '---\nname: user-agent\ndescription: Works across repositories\n---\n');
		const discovery = disposables.add(instantiationService.createInstance(SessionCustomizationDiscovery, [workspace], userHome, inMemoryPathToUri));
		const client = {
			rpc: {
				plugins: { list: async () => ({ plugins: [{ id: 'opaque-plugin', rootPath: pluginRoot, name: 'multi-agent-plugin', version: '1.0.0', enabled: true, marketplace: '' }] }) },
				hooks: { discover: async () => ({ hooks: [], warnings: [], errors: [] }) },
				mcp: { discover: async () => ({ servers: [] }) },
				agents: {
					getDiscoveryPaths: async () => ({ paths: [] }),
					discover: async () => ({
						agents: [
							{ id: 'plugin-parent', name: 'plugin-parent', description: 'Delegates work', path: pluginParent.path, source: 'plugin', pluginId: 'opaque-plugin', userInvocable: true },
							{ id: 'plugin-sibling', name: 'plugin-sibling', description: 'Completes delegated work', path: pluginSibling.path, source: 'plugin', pluginId: 'opaque-plugin', userInvocable: true },
							{ id: 'workspace-agent', name: 'workspace-agent', description: 'Works in the repository', path: workspaceAgent.path, source: 'project', userInvocable: true },
							{ id: 'user-agent', name: 'user-agent', description: 'Works across repositories', path: userAgent.path, source: 'user', userInvocable: true },
						],
					}),
				},
				instructions: {
					getDiscoveryPaths: async () => ({ paths: [] }),
					discover: async () => ({ sources: [] }),
				},
				skills: {
					getDiscoveryPaths: async () => ({ paths: [] }),
					discover: async () => ({ skills: [] }),
				},
			},
		} as unknown as CopilotClient;

		const customizations = await discovery.discover(client, CancellationToken.None);

		assert.deepStrictEqual({
			agentDirectories: customizations
				.filter(customization => customization.type === CustomizationType.Directory
					&& customization.contents === CustomizationType.Agent
					&& customization.children?.length)
				.map(customization => ({
					uri: URI.parse(customization.uri).path,
					children: customization.children?.map(child => ({ name: child.name, uri: URI.parse(child.uri).path })),
				}))
				.sort((a, b) => a.uri.localeCompare(b.uri)),
			plugins: customizations
				.filter(customization => customization.type === CustomizationType.Plugin)
				.map(customization => ({
					uri: URI.parse(customization.uri).path,
					name: customization.name,
					children: customization.children?.map(child => ({ name: child.name, uri: URI.parse(child.uri).path })),
				})),
		}, {
			agentDirectories: [
				{
					uri: '/home/.copilot/agents',
					children: [{ name: 'user-agent', uri: '/home/.copilot/agents/user.agent.md' }],
				},
				{
					uri: '/workspace/.github/agents',
					children: [{ name: 'workspace-agent', uri: '/workspace/.github/agents/workspace.agent.md' }],
				},
			],
			plugins: [{
				uri: pluginRoot,
				name: 'multi-agent-plugin',
				children: [
					{ name: 'plugin-parent', uri: `${pluginRoot}/agents/parent.agent.md` },
					{ name: 'plugin-sibling', uri: `${pluginRoot}/agents/sibling.agent.md` },
				],
			}],
		});
	});

	test('discover does not publish hook files absent from SDK discovery', async () => {
		await seed('/workspace/.github/hooks/pre-tool.json', '{"PreToolUse": []}');
		await seed('/workspace/.github/copilot/settings.json', '{"hooks": {"PreToolUse": []}}');

		const discovery = disposables.add(instantiationService.createInstance(SessionCustomizationDiscovery, [workspace], userHome, inMemoryPathToUri));
		const client = {
			rpc: {
				hooks: { discover: async () => ({ hooks: [], warnings: [], errors: [] }) },
				mcp: { discover: async () => ({ servers: [] }) },
				agents: {
					getDiscoveryPaths: async () => ({ paths: [] }),
					discover: async () => ({ agents: [] }),
				},
				instructions: {
					getDiscoveryPaths: async () => ({ paths: [] }),
					discover: async () => ({ sources: [] }),
				},
				skills: {
					getDiscoveryPaths: async () => ({ paths: [] }),
					discover: async () => ({ skills: [] }),
				},
			},
		} as unknown as CopilotClient;

		const customizations = await discovery.discover(client, CancellationToken.None);
		const hookDirectories = customizations
			.filter(customization => customization.contents === 'hook')
			.map(customization => ({
				uri: URI.parse(customization.uri).path,
				name: customization.name,
				children: (customization.children ?? []).map(child => URI.parse(child.uri).path).sort(),
			}))
			.sort((a, b) => a.uri.localeCompare(b.uri));

		assert.deepStrictEqual(hookDirectories, [
			{ uri: '/home/.copilot/hooks', name: '~/.copilot', children: [] },
			{ uri: '/workspace/.github/hooks', name: '.github', children: [] },
		]);
	});

	test('resolves the user hook directory under COPILOT_HOME and watches it', async () => {
		instantiationService.stub(ICopilotHomeService, new TestCopilotHomeService(userHome, inMemoryPathToUri('/custom-copilot')));
		await fileService.createFolder(inMemoryPathToUri('/custom-copilot/hooks'));
		const discovery = disposables.add(instantiationService.createInstance(SessionCustomizationDiscovery, [workspace], userHome, inMemoryPathToUri));
		const hookDirectories = (await discovery.discover(hookDiscoveryClient(async () => ({ hooks: [], warnings: [], errors: [] })), CancellationToken.None))
			.filter(customization => customization.contents === 'hook')
			.map(customization => ({ uri: URI.parse(customization.uri).path, name: customization.name }))
			.sort((a, b) => a.uri.localeCompare(b.uri));
		await timeout(50);

		let changed = false;
		disposables.add(discovery.onDidChange(() => changed = true));
		await seed('/custom-copilot/hooks/new.json', '{}');
		await timeout(50);

		assert.deepStrictEqual({ hookDirectories, changed }, {
			hookDirectories: [
				{ uri: '/custom-copilot/hooks', name: 'custom-copilot' },
				{ uri: '/workspace/.github/hooks', name: '.github' },
			],
			changed: true,
		});
	});

	test('excludes Claude Code worktrees from workspace and home watches but not custom skill roots', async () => {
		await fileService.createFolder(inMemoryPathToUri('/workspace/.claude/worktrees/topic'));
		await fileService.createFolder(inMemoryPathToUri('/workspace/.github/hooks'));
		await fileService.createFolder(inMemoryPathToUri('/home/.claude'));
		await seed('/custom/.claude/worktrees/SKILL.md', 'skill body');
		const watch = spy(fileService, 'watch');
		disposables.add(toDisposable(() => watch.restore()));
		const discovery = disposables.add(instantiationService.createInstance(SessionCustomizationDiscovery, [workspace], userHome, inMemoryPathToUri));
		const client = hookDiscoveryClient(async () => ({ hooks: [], warnings: [], errors: [] }));
		client.rpc.skills.getDiscoveryPaths = async () => ({
			paths: [
				{ path: '/home/.claude', scope: 'custom', preferredForCreation: false },
				{ path: '/custom/.claude', scope: 'custom', preferredForCreation: false },
			]
		});
		await discovery.discover(client, CancellationToken.None);

		const recursiveWatches = watch.args
			.filter(([, options]) => options?.recursive)
			.map(([uri, options]) => ({ path: uri.path, excludes: options?.excludes }))
			.sort((a, b) => a.path.localeCompare(b.path));
		assert.deepStrictEqual(recursiveWatches, [
			{ path: '/custom/.claude', excludes: [] },
			{ path: '/home/.claude', excludes: ['worktrees'] },
			{ path: '/workspace/.claude', excludes: ['worktrees'] },
			{ path: '/workspace/.github/hooks', excludes: [] },
		]);
	});

	test('excludes worktrees when the SDK reports the real workspace or home Claude directory', async () => {
		const opened = inMemoryPathToUri('/alias');
		for (const path of ['/alias/.claude', '/workspace/.claude', '/real-home/.CLAUDE']) {
			await fileService.createFolder(inMemoryPathToUri(path));
		}
		const targets = new Map([
			['/alias/.claude', '/workspace/.claude'],
			['/home/.claude', '/real-home/.claude'],
		]);
		const realpath = stub(fileService, 'realpath').callsFake(async uri => inMemoryPathToUri(targets.get(uri.path) ?? uri.path));
		disposables.add(toDisposable(() => realpath.restore()));
		const watch = spy(fileService, 'watch');
		disposables.add(toDisposable(() => watch.restore()));
		const client = hookDiscoveryClient(async () => ({ hooks: [], warnings: [], errors: [] }));
		client.rpc.skills.getDiscoveryPaths = async () => ({
			paths: [
				{ path: '/workspace/.claude', scope: 'custom', preferredForCreation: false },
				{ path: '/real-home/.CLAUDE', scope: 'custom', preferredForCreation: false },
			]
		});
		const discovery = disposables.add(instantiationService.createInstance(SessionCustomizationDiscovery, [opened], userHome, inMemoryPathToUri));
		await discovery.discover(client, CancellationToken.None);

		const recursiveWatches = () => watch.args.filter(([, options]) => options?.recursive).map(([uri, options]) => [uri.path, options?.excludes]).sort();
		const initial = recursiveWatches();
		watch.resetHistory();
		targets.set('/alias/.claude', '/other/.claude');
		await discovery.discover(client, CancellationToken.None);
		assert.deepStrictEqual({ initial, replaced: recursiveWatches() }, {
			initial: [
				['/alias/.claude', ['worktrees']],
				['/real-home/.CLAUDE', ['worktrees']],
				['/workspace/.claude', ['worktrees']],
			],
			replaced: [['/workspace/.claude', []]],
		});
	});

	test('watches COPILOT_HOME settings for hook changes without offering the home as a hook directory', async () => {
		const copilotHome = inMemoryPathToUri('/custom-copilot');
		instantiationService.stub(ICopilotHomeService, new TestCopilotHomeService(userHome, copilotHome));
		const discovery = disposables.add(instantiationService.createInstance(SessionCustomizationDiscovery, [workspace], userHome, inMemoryPathToUri));
		const client = hookDiscoveryClient(async () => ({ hooks: [], warnings: [], errors: [] }));
		await discovery.discover(client, CancellationToken.None);
		await timeout(50);

		let changed = false;
		disposables.add(discovery.onDidChange(() => changed = true));
		const triggersRefresh = async (action: () => Promise<unknown>) => {
			changed = false;
			await action();
			await timeout(50);
			return changed;
		};

		const settingsPath = '/custom-copilot/settings.json';
		const homeCreated = await triggersRefresh(() => fileService.createFolder(copilotHome));
		await discovery.discover(client, CancellationToken.None);
		const unrelated = await triggersRefresh(() => seed('/custom-copilot/state.json', '{}'));
		const created = await triggersRefresh(() => seed(settingsPath, '{}'));
		const updated = await triggersRefresh(() => seed(settingsPath, '{"disableAllHooks": true}'));
		const hookDirectories = (await discovery.discover(client, CancellationToken.None))
			.filter(customization => customization.contents === 'hook')
			.map(customization => URI.parse(customization.uri).path)
			.sort();
		const deleted = await triggersRefresh(() => fileService.del(inMemoryPathToUri(settingsPath)));

		assert.deepStrictEqual({ homeCreated, unrelated, created, updated, deleted, hookDirectories }, {
			homeCreated: true,
			unrelated: false,
			created: true,
			updated: true,
			deleted: true,
			hookDirectories: ['/custom-copilot/hooks', '/workspace/.github/hooks'],
		});
	});

	test('watches COPILOT_HOME MCP configuration for rediscovery', async () => {
		const copilotHome = inMemoryPathToUri('/custom-copilot');
		instantiationService.stub(ICopilotHomeService, new TestCopilotHomeService(userHome, copilotHome));
		await fileService.createFolder(copilotHome);
		const discovery = disposables.add(instantiationService.createInstance(SessionCustomizationDiscovery, [workspace], userHome, inMemoryPathToUri));
		await discovery.discover(hookDiscoveryClient(async () => ({ hooks: [], warnings: [], errors: [] })), CancellationToken.None);
		await timeout(50);

		let changed = false;
		disposables.add(discovery.onDidChange(() => changed = true));
		const triggersRefresh = async (action: () => Promise<unknown>) => {
			changed = false;
			await action();
			await timeout(50);
			return changed;
		};

		const configPath = '/custom-copilot/mcp-config.json';
		const unrelated = await triggersRefresh(() => seed('/custom-copilot/state.json', '{}'));
		const created = await triggersRefresh(() => seed(configPath, '{"mcpServers": {}}'));
		const updated = await triggersRefresh(() => seed(configPath, '{"mcpServers": {"test": {}}}'));
		const deleted = await triggersRefresh(() => fileService.del(inMemoryPathToUri(configPath)));

		assert.deepStrictEqual({ unrelated, created, updated, deleted }, {
			unrelated: false,
			created: true,
			updated: true,
			deleted: true,
		});
	});

	for (const nativeRepositoryHook of [false, true]) {
		test(`workspace hook fallback preserves SDK identities and disabled state (native repository hook: ${nativeRepositoryHook})`, async () => {
			await seed('/workspace/.github/hooks/test.json', 'must be parsed by the SDK, not the host');
			await seed('/workspace2/.github/hooks/secondary.json');
			const secondWorkspace = inMemoryPathToUri('/workspace2');
			const discovery = disposables.add(instantiationService.createInstance(SessionCustomizationDiscovery, [workspace, secondWorkspace], userHome, inMemoryPathToUri));
			const requests: Parameters<CopilotClient['rpc']['hooks']['discover']>[0][] = [];
			const client = hookDiscoveryClient(async request => {
				requests.push(request);
				const hooks: Awaited<ReturnType<CopilotClient['rpc']['hooks']['discover']>>['hooks'] = [
					{ id: 'opaque-plugin', hookType: 'sessionStart', origin: 'plugin', enabled: false },
					{ id: 'opaque-user', hookType: 'sessionStart', origin: 'user', enabled: false },
				];
				if (nativeRepositoryHook || request.hookDirectories) {
					hooks.push({ id: 'opaque-workspace', hookType: 'preToolUse', origin: nativeRepositoryHook ? 'repository' : 'user', projectPath: nativeRepositoryHook ? workspace.fsPath : undefined, enabled: false });
				}
				if (request.hookDirectories) {
					hooks.push({ id: 'opaque-workspace', hookType: 'preToolUse', origin: 'user', enabled: true });
				}
				return { hooks, warnings: ['SDK warning'], errors: ['SDK partial error'] };
			});
			const result = await discovery.discover(client, CancellationToken.None);
			const hooks = result.find(item => item.contents === CustomizationType.Hook && item.children?.length);
			assert.deepStrictEqual({
				hooks: hooks?.children?.map(hook => ({
					id: hook.id, source: readCustomizationDiscoveryMeta(hook)?.source,
					enabled: hook.type === CustomizationType.Hook ? hook.enabled : undefined,
					readable: hasReadableCustomizationContent(URI.parse(hook.uri)),
				})),
				load: hooks?.type === CustomizationType.Directory ? hooks.load : undefined,
				loadDiagnostics: hookLoadDiagnostics(result),
				requests,
			}, {
				hooks: [
					{ id: 'opaque-plugin', source: 'plugin', enabled: false, readable: false },
					{ id: 'opaque-user', source: 'user', enabled: false, readable: false },
					{ id: 'opaque-workspace', source: 'repository', enabled: false, readable: false },
				],
				load: { kind: CustomizationLoadStatus.Loaded },
				loadDiagnostics: { kind: CustomizationLoadStatus.Degraded, message: 'SDK partial error\nSDK warning' },
				requests: [
					{ projectPaths: [workspace.fsPath, secondWorkspace.fsPath] },
					// A folder the runtime already reports repository hooks for needs no fallback.
					{ projectPaths: [workspace.fsPath, secondWorkspace.fsPath], hookDirectories: [...nativeRepositoryHook ? [] : [inMemoryPathToUri('/workspace/.github/hooks').fsPath], inMemoryPathToUri('/workspace2/.github/hooks').fsPath] },
				],
			});
		});
	}

	test('lists hooks of a folder not trusted in VS Code as not running, without the fallback or its repository rows', async () => {
		setWorkspaceTrust({ enabled: true, trustedUris: [] });
		await seed('/workspace/.github/hooks/a.json');
		await seed('/workspace/.github/hooks/nested/b.json');
		await seed('/workspace/.github/hooks/readme.md');
		const discovery = disposables.add(instantiationService.createInstance(SessionCustomizationDiscovery, [workspace], userHome, inMemoryPathToUri));
		const requests: Parameters<CopilotClient['rpc']['hooks']['discover']>[0][] = [];
		const client = hookDiscoveryClient(async request => {
			requests.push(request);
			// The runtime reports repository hooks when its own trusted folders cover the folder.
			return {
				hooks: [
					{ id: 'runtime-trusted-repository', hookType: 'sessionStart', origin: 'repository', projectPath: workspace.fsPath, enabled: true },
					{ id: 'runtime-repository-without-location', hookType: 'sessionStart', origin: 'repository', enabled: true },
					{ id: 'user', hookType: 'sessionStart', origin: 'user', enabled: true },
				], warnings: [], errors: [],
			};
		});
		const result = await discovery.discover(client, CancellationToken.None);
		assert.deepStrictEqual({
			requests,
			directories: result.filter(item => item.contents === CustomizationType.Hook && item.children?.length).map(item => ({
				enabled: item.type === CustomizationType.Directory ? item.enabled : undefined,
				load: item.type === CustomizationType.Directory ? item.load : undefined,
				children: item.children?.map(child => ({ id: child.id, path: child.uri.startsWith('inmemory') ? URI.parse(child.uri).path : undefined, enabled: child.type === CustomizationType.Hook ? child.enabled : undefined, source: readCustomizationDiscoveryMeta(child)?.source })),
			})),
		}, {
			requests: [{ projectPaths: [workspace.fsPath] }],
			directories: [
				{ enabled: true, load: { kind: CustomizationLoadStatus.Loaded }, children: [{ id: 'user', path: undefined, enabled: true, source: 'user' }] },
				{
					enabled: false,
					load: { kind: CustomizationLoadStatus.Degraded, message: 'Won\'t run until you trust this folder.' },
					children: [
						{ id: result.find(item => item.uri.endsWith('/hooks/untrusted'))?.children?.[0].id, path: '/workspace/.github/hooks/a.json', enabled: false, source: 'repository' },
						{ id: result.find(item => item.uri.endsWith('/hooks/untrusted'))?.children?.[1].id, path: '/workspace/.github/hooks/nested/b.json', enabled: false, source: 'repository' },
					],
				},
			],
		});
	});

	test('lists custom agent files that declare hooks as not running when any session folder is untrusted', async () => {
		const second = inMemoryPathToUri('/second');
		const guard = await seed('/second/.github/agents/guard.agent.md', '---\nname: guard\nhooks:\n  sessionStart:\n    - type: command\n      bash: echo hi\n---\nBody');
		const helper = await seed('/home/.copilot/agents/helper.agent.md', '---\nname: helper\nhooks:\n  sessionStart:\n    - type: command\n      bash: echo hi\n---\nBody');
		const plain = await seed('/workspace/.github/agents/plain.agent.md', '---\nname: plain\n---\nBody');
		const notRunningFor = async (trustedUris: readonly URI[]) => {
			setWorkspaceTrust({ enabled: true, trustedUris: trustedUris.map(uri => uri.toString()) });
			const discovery = disposables.add(instantiationService.createInstance(SessionCustomizationDiscovery, [workspace, second], userHome, inMemoryPathToUri));
			const client = hookDiscoveryClient(async () => ({ hooks: [], warnings: [], errors: [] }));
			client.rpc.agents.discover = async () => ({ agents: [guard, helper, plain].map(uri => ({ id: uri.path, name: basename(uri), description: '', path: uri.fsPath, source: 'project' })) }) as unknown as Awaited<ReturnType<CopilotClient['rpc']['agents']['discover']>>;
			const result = await discovery.discover(client, CancellationToken.None);
			return result.find(item => item.uri.endsWith('/hooks/untrusted'))?.children?.map(child => URI.parse(child.uri).path).sort() ?? [];
		};
		assert.deepStrictEqual({
			allTrusted: await notRunningFor([workspace, second]),
			secondUntrusted: await notRunningFor([workspace]),
		}, {
			allTrusted: [],
			secondUntrusted: ['/home/.copilot/agents/helper.agent.md', '/second/.github/agents/guard.agent.md'],
		});
	});

	test('with chat.useHooks off, lists repository, user and plugin hooks and custom agent files that declare hooks as turned off, and keeps policy hooks', async () => {
		const guard = await seed('/workspace/.github/agents/guard.agent.md', '---\nname: guard\nhooks:\n  sessionStart:\n    - type: command\n      bash: echo hi\n---\nBody');
		const helper = await seed('/home/.copilot/agents/helper.agent.md', '---\nname: helper\nhooks:\n  sessionStart:\n    - type: command\n      bash: echo hi\n---\nBody');
		const discovery = disposables.add(instantiationService.createInstance(SessionCustomizationDiscovery, [workspace], userHome, inMemoryPathToUri));
		let changes = 0;
		const changeListener = discovery.onDidChange(() => changes++);
		configurationService.updateRootConfig({ [AgentHostHooksEnabledConfigKey]: false });
		// The seeded files' change events can arrive once discovery watches their folders.
		changeListener.dispose();
		const client = hookDiscoveryClient(async () => ({
			hooks: [
				{ id: 'repository', hookType: 'sessionStart', origin: 'repository', projectPath: workspace.fsPath, definitionFileUri: URI.file('/workspace/.github/hooks/a.json').toString(), enabled: true },
				{ id: 'user', hookType: 'sessionStart', origin: 'user', enabled: true },
				{ id: 'policy', hookType: 'sessionStart', origin: 'policy', enabled: true },
				{ id: 'plugin', hookType: 'preToolUse', origin: 'plugin', pluginId: 'opaque-plugin', enabled: true },
			], warnings: [], errors: [],
		}));
		client.rpc.plugins.list = async () => ({ plugins: [{ id: 'opaque-plugin', rootPath: '/plugins/example', name: 'example', enabled: true, marketplace: '' }] });
		client.rpc.agents.discover = async () => ({ agents: [guard, helper].map(uri => ({ id: uri.path, name: basename(uri), description: '', path: uri.fsPath, source: 'project' })) }) as unknown as Awaited<ReturnType<CopilotClient['rpc']['agents']['discover']>>;
		const result = await discovery.discover(client, CancellationToken.None);
		// Sessions also leave out the hooks of custom agents the host doesn't list, so the reason is published without hooks too.
		const withoutHooks = await discovery.discover(hookDiscoveryClient(async () => ({ hooks: [], warnings: [], errors: [] })), CancellationToken.None);
		assert.deepStrictEqual({
			changes,
			withoutHooks: withoutHooks.find(item => item.uri === 'agent-discovery://copilot/hooks/turnedOff')?.children,
			// A plugin hook that won't run is published once, in the turned-off directory; its plugin is still listed.
			pluginHooks: result.filter(item => item.type === CustomizationType.Plugin).map(item => item.children?.map(child => ({ id: child.id, enabled: child.type === CustomizationType.Hook ? child.enabled : undefined }))),
			directories: result.filter(item => item.contents === CustomizationType.Hook && item.children?.length).map(item => ({
				enabled: item.type === CustomizationType.Directory ? item.enabled : undefined,
				load: item.type === CustomizationType.Directory ? item.load : undefined,
				children: item.children?.map(child => ({ name: child.name, enabled: child.type === CustomizationType.Hook ? child.enabled : undefined, source: readCustomizationDiscoveryMeta(child)?.source })),
			})),
		}, {
			changes: 1,
			withoutHooks: [],
			pluginHooks: [[]],
			directories: [
				{ enabled: true, load: { kind: CustomizationLoadStatus.Loaded }, children: [{ name: 'sessionStart', enabled: true, source: 'policy' }] },
				{
					enabled: false,
					load: { kind: CustomizationLoadStatus.Degraded, message: 'Won\'t run because hooks are turned off in the chat.useHooks setting.' },
					children: [
						{ name: 'sessionStart', enabled: false, source: 'repository' },
						{ name: 'sessionStart', enabled: false, source: 'user' },
						{ name: 'preToolUse', enabled: false, source: 'plugin' },
						{ name: 'guard.agent.md', enabled: false, source: 'repository' },
						{ name: 'helper.agent.md', enabled: false, source: 'user' },
					],
				},
			],
		});
	});

	test('reports hook load errors and warnings in their own directory instead of on the hooks that loaded', async () => {
		const discovery = disposables.add(instantiationService.createInstance(SessionCustomizationDiscovery, [workspace], userHome, inMemoryPathToUri));
		const hooksFor = async (hooks: Awaited<ReturnType<CopilotClient['rpc']['hooks']['discover']>>['hooks'], errors: string[], warnings: string[]) => {
			const result = await discovery.discover(hookDiscoveryClient(async () => ({ hooks, errors, warnings })), CancellationToken.None);
			return result.filter(item => item.contents === CustomizationType.Hook && URI.parse(item.uri).scheme === AGENT_DISCOVERY_CUSTOMIZATION_SCHEME).map(item => ({
				path: URI.parse(item.uri).path,
				name: item.name,
				load: item.type === CustomizationType.Directory ? item.load : undefined,
				children: item.children?.map(child => child.id),
			}));
		};
		const loaded = [{ id: 'guard', hookType: 'preToolUse' as const, origin: 'user' as const, enabled: true }];
		assert.deepStrictEqual({
			errorsAndWarnings: await hooksFor(loaded, ['Invalid hook configuration in broken.json', 'Invalid hook configuration in other.json'], ['Recovered source']),
			warningsOnly: await hooksFor(loaded, [], ['Recovered source']),
			nothingLoaded: await hooksFor([], ['Invalid hook configuration in broken.json'], []),
		}, {
			errorsAndWarnings: [
				{ path: '/hooks', name: 'Copilot hooks', load: { kind: CustomizationLoadStatus.Loaded }, children: ['guard'] },
				{ path: '/hooks/diagnostics', name: 'Some hook files could not be loaded', load: { kind: CustomizationLoadStatus.Degraded, message: 'Invalid hook configuration in broken.json\nInvalid hook configuration in other.json\nRecovered source' }, children: [] },
			],
			warningsOnly: [
				{ path: '/hooks', name: 'Copilot hooks', load: { kind: CustomizationLoadStatus.Loaded }, children: ['guard'] },
				{ path: '/hooks/diagnostics', name: 'Some hook files have warnings', load: { kind: CustomizationLoadStatus.Degraded, message: 'Recovered source' }, children: [] },
			],
			nothingLoaded: [
				{ path: '/hooks/diagnostics', name: 'Some hook files could not be loaded', load: { kind: CustomizationLoadStatus.Degraded, message: 'Invalid hook configuration in broken.json' }, children: [] },
			],
		});
	});

	test('rediscovers hooks when workspace trust changes', async () => {
		setWorkspaceTrust({ enabled: true, trustedUris: [] });
		const discovery = disposables.add(instantiationService.createInstance(SessionCustomizationDiscovery, [workspace], userHome, inMemoryPathToUri));
		let changes = 0;
		disposables.add(discovery.onDidChange(() => changes++));
		setWorkspaceTrust({ enabled: true, trustedUris: [] });
		setWorkspaceTrust({ enabled: true, trustedUris: [workspace.toString()] });
		assert.strictEqual(changes, 1);
	});

	test('lists a user hook once when the runtime reports it for every project path', async () => {
		const secondWorkspace = inMemoryPathToUri('/workspace2');
		const discovery = disposables.add(instantiationService.createInstance(SessionCustomizationDiscovery, [workspace, secondWorkspace], userHome, inMemoryPathToUri));
		const client = hookDiscoveryClient(async request => ({
			hooks: (request.projectPaths ?? []).map(() => ({ id: 'user', hookType: 'sessionStart' as const, origin: 'user' as const, enabled: true })),
			warnings: [], errors: [],
		}));
		const result = await discovery.discover(client, CancellationToken.None);
		assert.deepStrictEqual(result.filter(item => item.contents === CustomizationType.Hook).flatMap(item => item.children?.map(child => child.id) ?? []), ['user']);
	});

	test('reports hook files of a folder opened through a symbolic link under the opened path, leaving other files unchanged', async () => {
		const opened = inMemoryPathToUri('/links/link');
		class LinkedDiscovery extends SessionCustomizationDiscovery {
			protected override async _realpath(path: string): Promise<string> {
				return path.replace(/^([\\/])links[\\/]link/, '$1workspace');
			}
		}
		const discovery = disposables.add(instantiationService.createInstance(LinkedDiscovery, [opened], userHome, inMemoryPathToUri));
		const result = await discovery.discover(hookDiscoveryClient(async () => ({
			hooks: [
				{ id: 'root', hookType: 'sessionStart', origin: 'repository', projectPath: opened.fsPath, definitionFileUri: inMemoryPathToUri('/workspace/.github/hooks/a.json').toString(), enabled: true },
				{ id: 'user', hookType: 'sessionStart', origin: 'user', definitionFileUri: inMemoryPathToUri('/home/.copilot/hooks/u.json').toString(), enabled: true },
				{ id: 'sibling', hookType: 'sessionStart', origin: 'user', definitionFileUri: inMemoryPathToUri('/workspace-other/hooks/s.json').toString(), enabled: true },
			],
			warnings: [], errors: [],
		})), CancellationToken.None);
		assert.deepStrictEqual(result.flatMap(item => item.contents === CustomizationType.Hook ? item.children?.map(child => URI.parse(child.uri).path) ?? [] : []).sort(), ['/home/.copilot/hooks/u.json', '/links/link/.github/hooks/a.json', '/workspace-other/hooks/s.json']);
	});

	test('workspace hook fallback failure preserves successful native discovery', async () => {
		await seed('/workspace/.github/hooks/test.json');
		const discovery = disposables.add(instantiationService.createInstance(SessionCustomizationDiscovery, [workspace], userHome, inMemoryPathToUri));
		const client = hookDiscoveryClient(async request => {
			if (request.hookDirectories) {
				throw new Error('SDK fallback unavailable');
			}
			return { hooks: [{ id: 'native', hookType: 'sessionStart', origin: 'plugin', enabled: true }], errors: [], warnings: [] };
		});
		const result = await discovery.discover(client, CancellationToken.None);
		const hooks = result.find(item => item.contents === CustomizationType.Hook && item.children?.length);
		assert.deepStrictEqual({
			ids: hooks?.children?.map(hook => hook.id),
			load: hooks?.type === CustomizationType.Directory ? hooks.load : undefined,
			loadDiagnostics: hookLoadDiagnostics(result),
		}, {
			ids: ['native'],
			load: { kind: CustomizationLoadStatus.Loaded },
			loadDiagnostics: { kind: CustomizationLoadStatus.Degraded, message: 'Workspace hook discovery failed: SDK fallback unavailable' },
		});
	});

	test('workspace hook fallback propagates cancellation', async () => {
		await seed('/workspace/.github/hooks/test.json');
		const discovery = disposables.add(instantiationService.createInstance(SessionCustomizationDiscovery, [workspace], userHome, inMemoryPathToUri));
		const cancellation = disposables.add(new CancellationTokenSource());
		const enteredFallback = new DeferredPromise<void>();
		const pendingFallback = new DeferredPromise<Awaited<ReturnType<CopilotClient['rpc']['hooks']['discover']>>>();
		const client = hookDiscoveryClient(async request => {
			if (request.hookDirectories) {
				await enteredFallback.complete();
				return pendingFallback.p;
			}
			return { hooks: [], errors: [], warnings: [] };
		});
		const result = discovery.discover(client, cancellation.token);
		await enteredFallback.p;
		cancellation.cancel();
		try {
			await assert.rejects(result, CancellationError);
		} finally {
			await pendingFallback.complete({ hooks: [], errors: [], warnings: [] });
		}
	});

	test('publishes hooks-only and MCP-only native contributions with SDK provenance and partial diagnostics', async () => {
		const messages: string[] = [];
		instantiationService.stub(ILogService, new class extends NullLogService {
			override warn(message: string): void { messages.push(message); }
			override error(message: string | Error): void { messages.push(String(message)); }
		}());
		const discovery = disposables.add(instantiationService.createInstance(SessionCustomizationDiscovery, [workspace], userHome, inMemoryPathToUri));
		const mcpRequests: Parameters<CopilotClient['rpc']['mcp']['discover']>[0][] = [];
		const client = {
			rpc: {
				plugins: { list: async () => ({ plugins: [] }) },
				agents: { getDiscoveryPaths: async () => ({ paths: [] }), discover: async () => ({ agents: [] }) },
				instructions: { getDiscoveryPaths: async () => ({ paths: [] }), discover: async () => ({ sources: [] }) },
				skills: { getDiscoveryPaths: async () => ({ paths: [] }), discover: async () => ({ skills: [] }) },
				hooks: {
					discover: async () => ({
						hooks: [
							{ id: 'opaque:one', hookType: 'sessionStart', origin: 'plugin', source: 'hooks-only', enabled: true },
							{ id: 'opaque:two', hookType: 'sessionStart', origin: 'plugin', source: 'hooks-only', enabled: false },
						],
						warnings: ['Recovered source'], errors: ['Another source failed'],
					})
				},
				mcp: {
					discover: async (request: Parameters<CopilotClient['rpc']['mcp']['discover']>[0]) => {
						mcpRequests.push(request);
						return {
							servers: [{
								name: 'native', source: 'plugin', enabled: false,
								effectiveSource: { kind: 'plugin', id: 'do-not-parse', editability: 'read-only', plugin: { id: 'opaque-plugin', name: 'mcp-only' }, file: { uri: 'file:///host/plugins/mcp.json' } },
							}]
						};
					}
				},
			},
		} as unknown as CopilotClient;
		const customizations = await discovery.discover(client, CancellationToken.None);
		const hooks = customizations.find(customization => customization.contents === CustomizationType.Hook && customization.children?.length);
		const mcp = customizations.find(customization => customization.type === CustomizationType.McpServer);
		assert.deepStrictEqual({
			hooks: hooks?.children?.map(hook => ({ id: hook.id, name: hook.name, enabled: hook.type === CustomizationType.Hook ? hook.enabled : undefined, readable: hasReadableCustomizationContent(URI.parse(hook.uri)), provenance: readCustomizationDiscoveryMeta(hook) })),
			load: hooks?.type === CustomizationType.Directory ? hooks.load : undefined,
			loadDiagnostics: hookLoadDiagnostics(customizations),
			mcp: mcp?.type === CustomizationType.McpServer ? { name: mcp.name, uri: mcp.uri, state: mcp.state, provenance: readCustomizationDiscoveryMeta(mcp) } : undefined,
			requests: mcpRequests,
			diagnostics: messages.filter(message => message.includes('Hook discovery:')),
		}, {
			hooks: [true, false].map((enabled, index) => ({
				id: index === 0 ? 'opaque:one' : 'opaque:two', name: 'sessionStart', enabled, readable: false,
				provenance: { source: 'plugin', sourceLabel: 'hooks-only', hookType: 'sessionStart', defaultEnabled: undefined, sourceId: undefined, pluginId: undefined },
			})),
			load: { kind: CustomizationLoadStatus.Loaded },
			loadDiagnostics: { kind: CustomizationLoadStatus.Degraded, message: 'Another source failed\nRecovered source' },
			mcp: { name: 'native', uri: inMemoryPathToUri('/host/plugins/mcp.json').toString(), state: { kind: McpServerStatus.Stopped }, provenance: { source: 'plugin', sourceLabel: undefined, hookType: undefined, defaultEnabled: false, sourceId: 'do-not-parse', pluginId: 'opaque-plugin' } },
			requests: [{ workingDirectory: workspace.fsPath, includeEffectiveSource: true }],
			diagnostics: ['[SessionCustomizationDiscovery] Hook discovery: Recovered source', '[SessionCustomizationDiscovery] Hook discovery: Another source failed'],
		});
		client.rpc.hooks.discover = async () => ({ hooks: [], errors: [], warnings: [] });
		client.rpc.mcp.discover = async () => ({ servers: [] });
		const refreshed = await discovery.discover(client, CancellationToken.None);
		assert.deepStrictEqual(refreshed.flatMap(customization => customization.type === CustomizationType.McpServer ? [customization.name] : customization.children?.map(child => child.name) ?? []), []);

		for (const name of ['mcp-only', 'mixed']) {
			await seed(`/host/plugins/${name}/.plugin/plugin.json`, JSON.stringify({ name }));
			await seed(`/host/plugins/${name}/.mcp.json`, JSON.stringify({ mcpServers: { [name]: { command: 'node' } } }));
		}
		client.rpc.plugins.list = async () => ({
			plugins: ['mcp-only', 'mixed'].map(name => ({ id: name, name, marketplace: '', enabled: true, rootPath: `/host/plugins/${name}` })),
		});
		await seed('/host/plugins/mixed/agents/review.agent.md', '---\nname: review\n---\nReview');
		await seed('/host/plugins/mixed/hooks/hooks.json', '{"hooks":{"sessionStart":[{"type":"command","bash":"echo hook"}]}}');
		client.rpc.agents.discover = async () => ({ agents: [{ id: 'native-review', name: 'review', displayName: 'review', description: '', path: '/host/plugins/mixed/agents/review.agent.md', source: 'plugin', pluginId: 'mixed' }] });
		client.rpc.hooks.discover = async () => ({
			hooks: [{ id: 'mixed-hook', hookType: 'sessionStart', origin: 'plugin', enabled: true, source: 'mixed', pluginId: 'mixed' }], errors: [], warnings: [],
		});
		client.rpc.mcp.discover = async () => ({
			servers: ['mcp-only', 'mixed'].map(name => ({
				name, type: 'stdio', source: 'plugin', enabled: false,
				effectiveSource: { kind: 'plugin', id: `opaque:${name}`, editability: 'read-only', plugin: { id: name }, file: { uri: URI.file(`/host/plugins/${name}/.mcp.json`).toString() } },
			}))
		});
		const native = await discovery.discover(client, CancellationToken.None);
		assert.deepStrictEqual(native.flatMap(item => {
			if (item.type === CustomizationType.Plugin) {
				return [{ name: item.name, children: item.children?.map(child => ({ name: child.name, type: child.type })) }];
			}
			if (item.type === CustomizationType.McpServer || item.children?.length) {
				return [{ name: item.name, children: item.children?.map(child => ({ name: child.name, type: child.type })) }];
			}
			return [];
		}), [
			{ name: 'mcp-only', children: [{ name: 'mcp-only', type: CustomizationType.McpServer }] },
			{ name: 'mixed', children: [{ name: 'review', type: CustomizationType.Agent }, { name: 'sessionStart', type: CustomizationType.Hook }, { name: 'mixed', type: CustomizationType.McpServer }] },
		]);

		client.rpc.hooks.discover = async () => { throw new Error('hooks unavailable'); };
		client.rpc.mcp.discover = async () => { throw new Error('MCP unavailable'); };
		const partial = await discovery.discover(client, CancellationToken.None);
		assert.deepStrictEqual({
			failures: partial.filter(item => item.type === CustomizationType.Directory && item.load?.kind === CustomizationLoadStatus.Error).map(item => item.type === CustomizationType.Directory && item.load),
			agents: partial.flatMap(item => item.children?.filter(child => child.type === CustomizationType.Agent).map(child => child.id) ?? []),
		}, {
			failures: [{ kind: CustomizationLoadStatus.Error, message: 'hooks unavailable' }, { kind: CustomizationLoadStatus.Error, message: 'MCP unavailable' }],
			agents: ['native-review'],
		});
	});

	test('uses hook definition URIs rather than source labels and leaves fileless hooks non-navigable', async () => {
		const discovery = disposables.add(instantiationService.createInstance(SessionCustomizationDiscovery, [workspace], userHome, inMemoryPathToUri));
		const definition = URI.file('/host/settings with spaces.json').toString();
		const client = hookDiscoveryClient(async () => ({
			hooks: [
				{ id: 'inline-one', hookType: 'sessionStart', origin: 'user', enabled: true, definitionFileUri: definition, source: '/not/the/definition' },
				{ id: 'inline-two', hookType: 'sessionStart', origin: 'user', enabled: false, definitionFileUri: definition },
				{ id: 'registry-policy', hookType: 'preToolUse', origin: 'policy', enabled: true, source: '/not/a/file.json' },
			],
			errors: [], warnings: [],
		}));
		const result = await discovery.discover(client, CancellationToken.None);
		assert.deepStrictEqual(result.flatMap(item => item.children ?? []).map(child => ({
			id: child.id, uri: child.uri, readable: hasReadableCustomizationContent(URI.parse(child.uri)),
		})), [
			{ id: 'inline-one', uri: inMemoryPathToUri('/host/settings with spaces.json').toString(), readable: true },
			{ id: 'inline-two', uri: inMemoryPathToUri('/host/settings with spaces.json').toString(), readable: true },
			{ id: 'registry-policy', uri: 'agent-discovery://copilot/hooks#registry-policy', readable: false },
		]);
	});

	test('joins hooks and MCP servers by opaque plugin identity without reading plugin manifests or inferring ownership from paths', async () => {
		const discovery = disposables.add(instantiationService.createInstance(SessionCustomizationDiscovery, [workspace], userHome, inMemoryPathToUri));
		const client = hookDiscoveryClient(async () => ({
			hooks: [{ id: 'opaque-hook', hookType: 'sessionStart', origin: 'plugin', source: 'same-name', enabled: false, pluginId: 'opaque:a', definitionFileUri: URI.file('/definitions/hook.json').toString() }],
			errors: [], warnings: [],
		}));
		client.rpc.plugins.list = async () => ({
			plugins: [
				{ id: 'opaque:a', name: 'same-name', marketplace: '', enabled: true, rootPath: '/resolved/one' },
				{ id: 'opaque:a:other', name: 'same-name', marketplace: '', enabled: true, rootPath: '/resolved/two' },
			],
		});
		client.rpc.mcp.discover = async () => ({
			servers: [{
				name: 'server', source: 'plugin', type: 'stdio', enabled: false,
				effectiveSource: { kind: 'plugin', id: 'opaque-source', editability: 'read-only', plugin: { id: 'opaque:a:other', name: 'same-name' }, file: { uri: URI.file('/resolved/one/not-the-owner.json').toString() } },
			}],
		});
		const result = await discovery.discover(client, CancellationToken.None);
		assert.deepStrictEqual(result.filter(item => item.type === CustomizationType.Plugin).map(plugin => ({
			uri: plugin.uri,
			children: plugin.children?.map(child => ({
				name: child.name, pluginId: readCustomizationDiscoveryMeta(child)?.pluginId,
				enabled: child.type === CustomizationType.Hook ? child.enabled : readCustomizationDiscoveryMeta(child)?.defaultEnabled,
				...(child.type === CustomizationType.McpServer ? { mcpApp: child.mcpApp } : {}),
			})),
		})), [
			{ uri: inMemoryPathToUri('/resolved/one').toString(), children: [{ name: 'sessionStart', pluginId: 'opaque:a', enabled: false }] },
			{ uri: inMemoryPathToUri('/resolved/two').toString(), children: [{ name: 'server', pluginId: 'opaque:a:other', enabled: false, mcpApp: DEFAULT_MCP_APP }] },
		]);
		client.rpc.plugins.list = async () => { throw new Error('plugin inventory unavailable'); };
		const partial = await discovery.discover(client, CancellationToken.None);
		assert.deepStrictEqual(partial.flatMap(item => item.type === CustomizationType.McpServer ? [item.name] : item.children?.map(child => child.name) ?? []), ['sessionStart', 'server']);
	});

	test('publishes organization control for plugins managed by enterprise settings', async () => {
		const discovery = disposables.add(instantiationService.createInstance(SessionCustomizationDiscovery, [workspace], userHome, inMemoryPathToUri));
		const client = hookDiscoveryClient(async () => ({
			hooks: ['required', 'blocked', 'supplied', 'unmanaged'].map(name => ({ id: `${name}-hook`, hookType: 'sessionStart', origin: 'plugin', source: name, enabled: true, pluginId: name })),
			errors: [], warnings: [],
		}));
		client.rpc.plugins.list = async () => ({
			plugins: [
				{ id: 'required', name: 'required', marketplace: 'enterprise', enabled: true, rootPath: '/plugins/required', managed: true, managedDesiredEnabled: true },
				{ id: 'blocked', name: 'blocked', marketplace: 'enterprise', enabled: false, rootPath: '/plugins/blocked', managed: true, managedDesiredEnabled: false },
				{ id: 'supplied', name: 'supplied', marketplace: 'enterprise', enabled: true, rootPath: '/plugins/supplied', managed: true, team: true },
				{ id: 'unmanaged', name: 'unmanaged', marketplace: 'public', enabled: true, rootPath: '/plugins/unmanaged', managed: false, managedDesiredEnabled: true, team: true },
				{ id: 'childless', name: 'childless', marketplace: 'enterprise', enabled: true, rootPath: '/plugins/childless', managed: true, managedDesiredEnabled: true },
				{ id: 'not-installed', name: 'not-installed', marketplace: 'enterprise', enabled: false, managed: true, managedDesiredEnabled: true, installed: false },
				{ id: 'blocked-not-installed', name: 'blocked-not-installed', marketplace: 'enterprise', enabled: false, managed: true, managedDesiredEnabled: false, installed: false },
				{ id: 'unmanaged-childless', name: 'unmanaged-childless', marketplace: 'public', enabled: true, rootPath: '/plugins/unmanaged-childless' },
			],
		});
		const result = await discovery.discover(client, CancellationToken.None);
		assert.deepStrictEqual(Object.fromEntries(result.filter(item => item.type === CustomizationType.Plugin).map(plugin => [plugin.name, {
			organization: readCustomizationOrganizationMeta(plugin),
			// Team assignment is provenance only, so it is published alongside organization control rather than instead of it.
			team: readCustomizationTeamProvided(plugin),
			uri: plugin.uri,
			load: plugin.load?.kind,
			children: plugin.children?.length,
		}])), {
			required: { organization: { requiredEnabled: true }, team: false, uri: inMemoryPathToUri('/plugins/required').toString(), load: CustomizationLoadStatus.Loaded, children: 1 },
			blocked: { organization: { requiredEnabled: false }, team: false, uri: inMemoryPathToUri('/plugins/blocked').toString(), load: CustomizationLoadStatus.Loaded, children: 1 },
			supplied: { organization: {}, team: true, uri: inMemoryPathToUri('/plugins/supplied').toString(), load: CustomizationLoadStatus.Loaded, children: 1 },
			unmanaged: { organization: undefined, team: true, uri: inMemoryPathToUri('/plugins/unmanaged').toString(), load: CustomizationLoadStatus.Loaded, children: 1 },
			childless: { organization: { requiredEnabled: true }, team: false, uri: inMemoryPathToUri('/plugins/childless').toString(), load: CustomizationLoadStatus.Loaded, children: 0 },
			'not-installed': { organization: { requiredEnabled: true }, team: false, uri: 'agent-discovery://copilot/plugins/not-installed', load: CustomizationLoadStatus.Error, children: 0 },
		});
	});

	test('publishes a required plugin that failed to install from the session inventory, since global records omit it', async () => {
		const discovery = disposables.add(instantiationService.createInstance(SessionCustomizationDiscovery, [workspace], userHome, inMemoryPathToUri));
		const client = hookDiscoveryClient(async () => ({ hooks: [], errors: [], warnings: [] }));
		client.rpc.plugins.list = async () => ({ plugins: [{ id: 'installed', name: 'installed', marketplace: 'enterprise', enabled: false, rootPath: '/plugins/installed' }] });
		const sessionPlugins = async () => [
			{ id: 'installed', name: 'installed', marketplace: 'enterprise', enabled: true, rootPath: '/plugins/installed', managed: true, managedDesiredEnabled: true, installed: true },
			{ id: 'missing', name: 'missing', marketplace: 'enterprise', enabled: false, managed: true, managedDesiredEnabled: true, installed: false },
			{ id: 'blocked-missing', name: 'blocked-missing', marketplace: 'enterprise', enabled: false, managed: true, managedDesiredEnabled: false, installed: false },
			{ id: 'session-only', name: 'session-only', marketplace: '', enabled: true, rootPath: '/plugins/session-only' },
		];
		const discover = async (plugins?: () => Promise<Awaited<ReturnType<typeof sessionPlugins>> | undefined>) => (await discovery.discover(client, CancellationToken.None, plugins))
			.filter(item => item.type === CustomizationType.Plugin)
			.map(plugin => ({ name: plugin.name, uri: plugin.uri, load: plugin.load?.kind, organization: readCustomizationOrganizationMeta(plugin) }));
		assert.deepStrictEqual({
			withoutSession: await discover(),
			sessionNotReady: await discover(async () => undefined),
			sessionFailed: await discover(async () => { throw new Error('session closed'); }),
			session: await discover(sessionPlugins),
		}, {
			withoutSession: [], sessionNotReady: [], sessionFailed: [],
			session: [{ name: 'missing', uri: 'agent-discovery://copilot/plugins/missing', load: CustomizationLoadStatus.Error, organization: { requiredEnabled: true } }],
		});
	});

	test('marks plugins the runtime registers as built in', async () => {
		const discovery = disposables.add(instantiationService.createInstance(SessionCustomizationDiscovery, [workspace], userHome, inMemoryPathToUri));
		const client = hookDiscoveryClient(async () => ({
			hooks: ['computer-use', 'installed'].map(name => ({ id: `${name}-hook`, hookType: 'sessionStart', origin: 'plugin', source: name, enabled: true, pluginId: name })),
			errors: [], warnings: [],
		}));
		client.rpc.plugins.list = async () => ({
			plugins: [
				{ id: 'computer-use', name: 'computer-use', marketplace: '', enabled: true, rootPath: '/plugins/computer-use', source: 'builtin' },
				{ id: 'installed', name: 'installed', marketplace: 'public', enabled: true, rootPath: '/plugins/installed' },
			],
		});
		const result = await discovery.discover(client, CancellationToken.None);
		assert.deepStrictEqual(Object.fromEntries(result.filter(item => item.type === CustomizationType.Plugin).map(plugin => [plugin.name, readCustomizationDiscoveryMeta(plugin)?.source])), {
			'computer-use': 'builtin',
			installed: undefined,
		});
	});

	test('marks agent instruction rule sources as always apply', async () => {
		await seed('/workspace/AGENTS.md', 'workspace agents instructions');
		await seed('/workspace/.github/instructions/rule.instructions.md', 'scoped instruction');

		const discovery = disposables.add(instantiationService.createInstance(SessionCustomizationDiscovery, [workspace], userHome, inMemoryPathToUri));
		const client = {
			rpc: {
				hooks: { discover: async () => ({ hooks: [], warnings: [], errors: [] }) },
				mcp: { discover: async () => ({ servers: [] }) },
				agents: {
					getDiscoveryPaths: async () => ({ paths: [] }),
					discover: async () => ({ agents: [] }),
				},
				instructions: {
					getDiscoveryPaths: async () => ({
						paths: [
							{ path: '/workspace/.github/instructions', kind: 'directory' },
							{ path: '/workspace/AGENTS.md', kind: 'file' },
						],
					}),
					discover: async () => ({
						sources: [
							{ id: 'agentInstruction', label: 'AGENTS.md', sourcePath: '/workspace/AGENTS.md', applyTo: [], type: 'repo' },
							{ id: 'scopedInstruction', label: 'Rule', sourcePath: '/workspace/.github/instructions/rule.instructions.md', applyTo: ['src/**'], type: 'child-instructions' },
						],
					}),
				},
				skills: {
					getDiscoveryPaths: async () => ({ paths: [] }),
					discover: async () => ({ skills: [] }),
				},
			},
		} as unknown as CopilotClient;

		const customizations = await discovery.discover(client, CancellationToken.None);
		const rules = customizations
			.filter(customization => customization.contents === 'rule')
			.flatMap(customization => customization.children ?? [])
			.map(child => ({
				uri: URI.parse(child.uri).path,
				alwaysApply: child.type === 'rule' ? child.alwaysApply : undefined,
			}))
			.sort((a, b) => a.uri.localeCompare(b.uri));

		assert.deepStrictEqual(rules, [
			{ uri: '/workspace/.github/instructions/rule.instructions.md', alwaysApply: false },
			{ uri: '/workspace/AGENTS.md', alwaysApply: true },
		]);
	});

	test('drops missing agent instruction files and empty agent instruction directories', async () => {
		await seed('/workspace/.github/instructions/rule.instructions.md', 'scoped instruction');

		const discovery = disposables.add(instantiationService.createInstance(SessionCustomizationDiscovery, [workspace], userHome, inMemoryPathToUri));
		const client = {
			rpc: {
				hooks: { discover: async () => ({ hooks: [], warnings: [], errors: [] }) },
				mcp: { discover: async () => ({ servers: [] }) },
				agents: {
					getDiscoveryPaths: async () => ({ paths: [] }),
					discover: async () => ({ agents: [] }),
				},
				instructions: {
					getDiscoveryPaths: async () => ({
						paths: [
							{ path: '/workspace/.github/instructions', kind: 'directory' },
							{ path: '/workspace/AGENTS.md', kind: 'file' },
						],
					}),
					discover: async () => ({
						sources: [
							{ id: 'agentInstruction', label: 'AGENTS.md', sourcePath: '/workspace/AGENTS.md', applyTo: [], type: 'repo' },
							{ id: 'scopedInstruction', label: 'Rule', sourcePath: '/workspace/.github/instructions/rule.instructions.md', applyTo: ['src/**'], type: 'child-instructions' },
						],
					}),
				},
				skills: {
					getDiscoveryPaths: async () => ({ paths: [] }),
					discover: async () => ({ skills: [] }),
				},
			},
		} as unknown as CopilotClient;

		const customizations = await discovery.discover(client, CancellationToken.None);
		const ruleDirectories = customizations
			.filter(customization => customization.contents === 'rule')
			.map(customization => ({
				uri: URI.parse(customization.uri).path,
				children: (customization.children ?? []).map(child => URI.parse(child.uri).path).sort(),
			}))
			.sort((a, b) => a.uri.localeCompare(b.uri));

		assert.deepStrictEqual(ruleDirectories, [
			{ uri: '/workspace/.github/instructions', children: ['/workspace/.github/instructions/rule.instructions.md'] },
		]);
	});

	test('discover returns working-directory agents, skills, instructions, hooks, and agent instructions', async () => {
		await seed('/workspace/.github/agents/foo.agent.md', 'agent body');
		await seed('/workspace/.github/skills/bar/SKILL.md', 'skill body');
		await seed('/workspace/.github/instructions/baz.instructions.md', 'instruction body');
		await seed('/workspace/.github/hooks/pre-tool.json', '{"PreToolUse": []}');
		await seed('/workspace/.github/copilot/settings.json', '{"hooks": {"PreToolUse": []}}');
		await seed('/workspace/.github/copilot-instructions.md', 'workspace copilot instructions');
		await seed('/workspace/AGENTS.md', 'workspace agents instructions');
		await seed('/home/.copilot/copilot-instructions.md', 'user copilot instructions');

		const discovery = disposables.add(instantiationService.createInstance(SessionCustomizationDiscovery, [workspace], userHome, inMemoryPathToUri));
		const client = {
			rpc: {
				hooks: { discover: async () => ({ hooks: [], warnings: [], errors: [] }) },
				mcp: { discover: async () => ({ servers: [] }) },
				agents: {
					getDiscoveryPaths: async () => ({ paths: [{ path: '/workspace/.github/agents' }] }),
					discover: async () => ({
						agents: [
							{ id: 'agent', name: 'Agent', description: 'agent description', path: '/workspace/.github/agents/foo.agent.md', userInvocable: true },
						],
					}),
				},
				instructions: {
					getDiscoveryPaths: async () => ({
						paths: [
							{ path: '/workspace/.github/instructions', kind: 'directory' },
							{ path: '/workspace/.github/copilot-instructions.md', kind: 'file' },
							{ path: '/workspace/AGENTS.md', kind: 'file' },
							{ path: '/home/.copilot/copilot-instructions.md', kind: 'file' },
						],
					}),
					discover: async () => ({
						sources: [
							{ id: 'rule', label: 'Rule', description: 'rule description', sourcePath: '/workspace/.github/instructions/baz.instructions.md', applyTo: [] },
						],
					}),
				},
				skills: {
					getDiscoveryPaths: async () => ({ paths: [{ path: '/workspace/.github/skills' }] }),
					discover: async () => ({
						skills: [
							{ name: 'Skill', description: 'skill description', path: '/workspace/.github/skills/bar/SKILL.md' },
						],
					}),
				},
			},
		} as unknown as CopilotClient;

		const customizations = await discovery.discover(client, CancellationToken.None);
		const directories = customizations
			.map(customization => ({
				contents: customization.contents,
				uri: URI.parse(customization.uri).path,
				writable: customization.writable,
				children: (customization.children ?? []).map(child => URI.parse(child.uri).path).sort(),
			}))
			.sort((a, b) => a.uri.localeCompare(b.uri));

		assert.deepStrictEqual(directories, [
			{ contents: 'rule', uri: '/home/.copilot', writable: false, children: ['/home/.copilot/copilot-instructions.md'] },
			{ contents: 'hook', uri: '/home/.copilot/hooks', writable: true, children: [] },
			{ contents: 'rule', uri: '/workspace', writable: false, children: ['/workspace/.github/copilot-instructions.md', '/workspace/AGENTS.md'] },
			{ contents: 'agent', uri: '/workspace/.github/agents', writable: true, children: ['/workspace/.github/agents/foo.agent.md'] },
			{ contents: 'hook', uri: '/workspace/.github/hooks', writable: true, children: [] },
			{ contents: 'rule', uri: '/workspace/.github/instructions', writable: true, children: ['/workspace/.github/instructions/baz.instructions.md'] },
			{ contents: 'skill', uri: '/workspace/.github/skills', writable: true, children: ['/workspace/.github/skills/bar/SKILL.md'] },
		]);
	});

	test('discover preserves SDK skill visibility and file-backed model invocation metadata', async () => {
		await seed('/workspace/.github/skills/bar/SKILL.md', '---\nname: bar\ndisable-model-invocation: true\n---\nskill body');
		await seed('/workspace/.github/skills/default/SKILL.md', '---\nname: default\n---\nskill body');
		await seed('/workspace/.github/skills/visible/SKILL.md', '---\nname: visible\nuser-invocable: true\ndisable-model-invocation: false\n---\nskill body');

		const discovery = disposables.add(instantiationService.createInstance(SessionCustomizationDiscovery, [workspace], userHome, inMemoryPathToUri));
		const client = {
			rpc: {
				hooks: { discover: async () => ({ hooks: [], warnings: [], errors: [] }) },
				mcp: { discover: async () => ({ servers: [] }) },
				agents: {
					getDiscoveryPaths: async () => ({ paths: [] }),
					discover: async () => ({ agents: [] }),
				},
				instructions: {
					getDiscoveryPaths: async () => ({ paths: [] }),
					discover: async () => ({ sources: [] }),
				},
				skills: {
					getDiscoveryPaths: async () => ({ paths: [{ path: '/workspace/.github/skills' }] }),
					discover: async () => ({
						skills: [{
							name: 'bar',
							description: 'skill description',
							path: '/workspace/.github/skills/bar/SKILL.md',
							enabled: false,
							userInvocable: false,
						}, {
							name: 'default',
							description: 'default skill',
							path: '/workspace/.github/skills/default/SKILL.md',
							enabled: true,
						}, {
							name: 'visible',
							description: 'visible skill',
							path: '/workspace/.github/skills/visible/SKILL.md',
							enabled: true,
							userInvocable: true,
						}],
					}),
				},
			},
		} as unknown as CopilotClient;

		const customizations = await discovery.discover(client, CancellationToken.None);
		const skills = customizations
			.flatMap(customization => customization.children ?? [])
			.filter((child): child is SkillCustomization => child.type === CustomizationType.Skill)
			.map(skill => ({
				name: skill.name,
				description: skill.description,
				enabled: skill.enabled,
				disableModelInvocation: skill.disableModelInvocation,
				disableUserInvocation: skill.disableUserInvocation,
			}))
			.sort((a, b) => a.name.localeCompare(b.name));

		assert.deepStrictEqual(skills, [{
			name: 'bar',
			description: 'skill description',
			enabled: false,
			disableModelInvocation: true,
			disableUserInvocation: true,
		}, {
			name: 'default',
			description: 'default skill',
			enabled: true,
			disableModelInvocation: undefined,
			disableUserInvocation: undefined,
		}, {
			name: 'visible',
			description: 'visible skill',
			enabled: true,
			disableModelInvocation: undefined,
			disableUserInvocation: undefined,
		}]);
	});

	test('discover publishes skill argument hints from the SDK or the skill frontmatter', async () => {
		await seed('/workspace/.github/skills/sdk/SKILL.md', '---\nname: sdk\nargument-hint: from file\n---\nskill body');
		await seed('/workspace/.github/skills/file/SKILL.md', '---\nname: file\nargument-hint: "<problem> [offline]"\n---\nskill body');
		await seed('/workspace/.github/skills/none/SKILL.md', '---\nname: none\n---\nskill body');

		const discovery = disposables.add(instantiationService.createInstance(SessionCustomizationDiscovery, [workspace], userHome, inMemoryPathToUri));
		const client = {
			rpc: {
				hooks: { discover: async () => ({ hooks: [], warnings: [], errors: [] }) },
				mcp: { discover: async () => ({ servers: [] }) },
				agents: {
					getDiscoveryPaths: async () => ({ paths: [] }),
					discover: async () => ({ agents: [] }),
				},
				instructions: {
					getDiscoveryPaths: async () => ({ paths: [] }),
					discover: async () => ({ sources: [] }),
				},
				skills: {
					getDiscoveryPaths: async () => ({ paths: [{ path: '/workspace/.github/skills' }] }),
					discover: async () => ({
						skills: [
							{ name: 'sdk', description: '', path: '/workspace/.github/skills/sdk/SKILL.md', enabled: true, userInvocable: true, argumentHint: 'from sdk' },
							{ name: 'file', description: '', path: '/workspace/.github/skills/file/SKILL.md', enabled: true, userInvocable: true },
							{ name: 'none', description: '', path: '/workspace/.github/skills/none/SKILL.md', enabled: true, userInvocable: true },
						],
					}),
				},
			},
		} as unknown as CopilotClient;

		const customizations = await discovery.discover(client, CancellationToken.None);
		const hints = customizations
			.flatMap(customization => customization.children ?? [])
			.filter((child): child is SkillCustomization => child.type === CustomizationType.Skill)
			.map(skill => ({ name: skill.name, argumentHint: readSkillArgumentHint(skill) }))
			.sort((a, b) => a.name.localeCompare(b.name));

		assert.deepStrictEqual(hints, [
			{ name: 'file', argumentHint: '<problem> [offline]' },
			{ name: 'none', argumentHint: undefined },
			{ name: 'sdk', argumentHint: 'from sdk' },
		]);
	});

	test('discover groups case-variant instructions and nested skills under their roots', async () => {
		const copilotHome = inMemoryPathToUri('/COPILOT-HOME');
		instantiationService.stub(ICopilotHomeService, new TestCopilotHomeService(userHome, copilotHome));
		await seed('/copilot-home/copilot-instructions.md', 'user copilot instructions');
		await seed('/workspace/.github/skills/bar/SKILL.md', 'skill body');

		const discovery = disposables.add(instantiationService.createInstance(SessionCustomizationDiscovery, [workspace], userHome, inMemoryPathToUri));
		const client = {
			rpc: {
				hooks: { discover: async () => ({ hooks: [], warnings: [], errors: [] }) },
				mcp: { discover: async () => ({ servers: [] }) },
				agents: {
					getDiscoveryPaths: async () => ({ paths: [] }),
					discover: async () => ({ agents: [] }),
				},
				instructions: {
					getDiscoveryPaths: async () => ({ paths: [{ path: '/copilot-home/copilot-instructions.md', kind: 'file' }] }),
					discover: async () => ({ sources: [{ id: 'userInstruction', label: 'User instruction', sourcePath: '/copilot-home/copilot-instructions.md', type: 'home' }] }),
				},
				skills: {
					getDiscoveryPaths: async () => ({
						paths: [
							{ path: '/workspace/.github/skills' },
							{ path: '/workspace/.github/skills/bar' },
						]
					}),
					discover: async () => ({ skills: [{ name: 'Skill', description: 'skill description', path: '/workspace/.github/skills/bar/SKILL.md' }] }),
				},
			},
		} as unknown as CopilotClient;

		const customizations = await discovery.discover(client, CancellationToken.None);
		const directories = customizations
			.filter(customization => customization.contents === 'rule' || customization.contents === 'skill')
			.map(customization => ({
				contents: customization.contents,
				uri: URI.parse(customization.uri).path,
				children: (customization.children ?? []).map(child => URI.parse(child.uri).path),
			}));

		assert.deepStrictEqual(directories, [
			{ contents: 'rule', uri: '/COPILOT-HOME', children: ['/copilot-home/copilot-instructions.md'] },
			{ contents: 'skill', uri: '/workspace/.github/skills', children: ['/workspace/.github/skills/bar/SKILL.md'] },
		]);
	});

	test('watches the discovered skill root so new skills fire onDidChange', async () => {
		// The skill root exists but is empty; getDiscoveryPaths still reports it.
		await fileService.createFolder(URI.from({ scheme: Schemas.inMemory, path: '/workspace/.github/skills' }));

		const discovery = disposables.add(instantiationService.createInstance(SessionCustomizationDiscovery, [workspace], userHome, inMemoryPathToUri));
		const client = {
			rpc: {
				hooks: { discover: async () => ({ hooks: [], warnings: [], errors: [] }) },
				mcp: { discover: async () => ({ servers: [] }) },
				agents: {
					getDiscoveryPaths: async () => ({ paths: [] }),
					discover: async () => ({ agents: [] }),
				},
				instructions: {
					getDiscoveryPaths: async () => ({ paths: [] }),
					discover: async () => ({ sources: [] }),
				},
				skills: {
					getDiscoveryPaths: async () => ({ paths: [{ path: '/workspace/.github/skills' }] }),
					discover: async () => ({ skills: [] }),
				},
			},
		} as unknown as CopilotClient;

		await discovery.discover(client, CancellationToken.None);
		await timeout(50);

		let changeCount = 0;
		const fired = new DeferredPromise<void>();
		disposables.add(discovery.onDidChange(() => {
			changeCount++;
			fired.complete();
		}));

		await seed('/workspace/.github/skills/new-skill/SKILL.md', 'new workspace skill');
		await raceTimeout(fired.p, 500);

		assert.strictEqual(changeCount, 1, 'expected onDidChange to fire when a skill is added under the discovered skill root');
	});

	test('does not fire onDidChange for unrelated changes under the workspace or user home', async () => {
		instantiationService.stub(ICopilotHomeService, new TestCopilotHomeService(userHome, inMemoryPathToUri('/custom-copilot')));
		await seed('/custom-copilot/copilot-instructions.md', 'copilot instructions');
		await seed('/home/.claude/CLAUDE.md', 'user instructions');
		await seed('/workspace/AGENTS.md', 'workspace instructions');
		await fileService.createFolder(URI.from({ scheme: Schemas.inMemory, path: '/home/.copilot/skills' }));
		await fileService.createFolder(URI.from({ scheme: Schemas.inMemory, path: '/workspace/src' }));

		const discovery = disposables.add(instantiationService.createInstance(SessionCustomizationDiscovery, [workspace], userHome, inMemoryPathToUri));
		const client = {
			rpc: {
				hooks: { discover: async () => ({ hooks: [], warnings: [], errors: [] }) },
				mcp: { discover: async () => ({ servers: [] }) },
				agents: {
					getDiscoveryPaths: async () => ({ paths: [] }),
					discover: async () => ({ agents: [] }),
				},
				instructions: {
					getDiscoveryPaths: async () => ({
						paths: [
							{ path: '/workspace/AGENTS.md', kind: 'file' },
							{ path: '/home/.claude/CLAUDE.md', kind: 'file' },
							{ path: '/custom-copilot/copilot-instructions.md', kind: 'file' },
						],
					}),
					discover: async () => ({ sources: [] }),
				},
				skills: {
					getDiscoveryPaths: async () => ({ paths: [{ path: '/home/.copilot/skills' }] }),
					discover: async () => ({ skills: [] }),
				},
			},
		} as unknown as CopilotClient;

		await discovery.discover(client, CancellationToken.None);
		await timeout(50);

		const changes: string[] = [];
		disposables.add(discovery.onDidChange(() => changes.push('changed')));

		const expectChange = async (label: string, action: () => Promise<unknown>) => {
			changes.length = 0;
			await action();
			await timeout(50);
			return `${label}: ${changes.length > 0}`;
		};

		const results = [
			await expectChange('unrelated file in user home', () => seed('/home/unrelated.txt')),
			await expectChange('unrelated file in ~/.copilot', () => seed('/home/.copilot/state.json')),
			await expectChange('unrelated file in workspace', () => seed('/workspace/src/file.ts')),
			await expectChange('instruction file outside Copilot home', () => seed('/home/.claude/CLAUDE.md', 'changed')),
			await expectChange('Copilot home instruction file', () => seed('/custom-copilot/copilot-instructions.md', 'changed')),
			await expectChange('workspace instruction file', () => seed('/workspace/AGENTS.md', 'changed')),
			await expectChange('user skill', () => seed('/home/.copilot/skills/new/SKILL.md', 'skill')),
		];

		assert.deepStrictEqual(results, [
			'unrelated file in user home: false',
			'unrelated file in ~/.copilot: false',
			'unrelated file in workspace: false',
			'instruction file outside Copilot home: false',
			'Copilot home instruction file: true',
			'workspace instruction file: true',
			'user skill: true',
		]);
	});

	test('clears the runtime instruction cache before rediscovering after a watched file changes, but not after a settings change', async () => {
		await seed('/workspace/AGENTS.md', 'workspace instructions');

		const discovery = disposables.add(instantiationService.createInstance(SessionCustomizationDiscovery, [workspace], userHome, inMemoryPathToUri));
		const calls: string[] = [];
		const client = {
			rpc: {
				hooks: { discover: async () => ({ hooks: [], warnings: [], errors: [] }) },
				mcp: { discover: async () => ({ servers: [] }) },
				agents: { getDiscoveryPaths: async () => ({ paths: [] }), discover: async () => ({ agents: [] }) },
				instructions: {
					getDiscoveryPaths: async () => ({ paths: [{ path: '/workspace/AGENTS.md', kind: 'file' }] }),
					discover: async () => { calls.push('discover'); return { sources: [] }; },
				},
				skills: { getDiscoveryPaths: async () => ({ paths: [] }), discover: async () => ({ skills: [] }) },
			},
			internalRpc: {
				instructions: { clearCache: async () => { calls.push('clearCache'); } },
			},
		} as unknown as CopilotClient;

		const discoverAfter = async (label: string, action: () => Promise<unknown>) => {
			const changed = Event.toPromise(discovery.onDidChange);
			await action();
			await changed;
			calls.length = 0;
			await discovery.discover(client, CancellationToken.None);
			return `${label}: ${calls.join(', ')}`;
		};

		await discovery.discover(client, CancellationToken.None);
		await timeout(50);
		const initialCalls = calls.join(', ');
		const results = [
			await discoverAfter('instruction file edited', () => seed('/workspace/AGENTS.md', 'changed')),
			await discoverAfter('trust changed', async () => setWorkspaceTrust({ enabled: true, trustedUris: [workspace.toString()] })),
		];

		assert.deepStrictEqual([`initial: ${initialCalls}`, ...results], [
			'initial: discover',
			'instruction file edited: clearCache, discover',
			'trust changed: discover',
		]);
	});

	test('discover propagates cancellation without logging an error', async () => {
		const errors: string[] = [];
		const logService = new class extends NullLogService {
			override error(message: string | Error): void {
				errors.push(String(message));
			}
		}();
		instantiationService.stub(ILogService, logService);

		const agentDiscoveryStarted = new DeferredPromise<void>();
		const agentDiscovery = new DeferredPromise<{ agents: [] }>();
		const client = {
			rpc: {
				hooks: { discover: async () => ({ hooks: [], warnings: [], errors: [] }) },
				mcp: { discover: async () => ({ servers: [] }) },
				agents: {
					getDiscoveryPaths: async () => ({ paths: [] }),
					discover: () => {
						agentDiscoveryStarted.complete();
						return agentDiscovery.p;
					},
				},
				instructions: {
					getDiscoveryPaths: async () => ({ paths: [] }),
					discover: async () => ({ sources: [] }),
				},
				skills: {
					getDiscoveryPaths: async () => ({ paths: [] }),
					discover: async () => ({ skills: [] }),
				},
			},
		} as unknown as CopilotClient;

		const discovery = disposables.add(instantiationService.createInstance(SessionCustomizationDiscovery, [workspace], userHome, inMemoryPathToUri));
		const cancelSource = disposables.add(new CancellationTokenSource());
		const discovering = discovery.discover(client, cancelSource.token).then(
			() => false,
			error => error instanceof CancellationError,
		);

		await agentDiscoveryStarted.p;
		cancelSource.cancel();
		const wasCancellationError = await discovering;
		agentDiscovery.complete({ agents: [] });

		assert.deepStrictEqual({ wasCancellationError, errors }, { wasCancellationError: true, errors: [] });
	});

	test('discover includes hooks from every working directory', async () => {
		const secondWorkspace = URI.from({ scheme: Schemas.inMemory, path: '/workspace2' });
		await seed('/workspace/.github/hooks/pre-tool.json', '{"PreToolUse": []}');
		await seed('/workspace2/.github/hooks/pre-tool.json', '{"PreToolUse": []}');

		const discovery = disposables.add(instantiationService.createInstance(SessionCustomizationDiscovery, [workspace, secondWorkspace], userHome, inMemoryPathToUri));
		const client = {
			rpc: {
				hooks: { discover: async () => ({ hooks: [], warnings: [], errors: [] }) },
				mcp: { discover: async () => ({ servers: [] }) },
				agents: { getDiscoveryPaths: async () => ({ paths: [] }), discover: async () => ({ agents: [] }) },
				instructions: { getDiscoveryPaths: async () => ({ paths: [] }), discover: async () => ({ sources: [] }) },
				skills: { getDiscoveryPaths: async () => ({ paths: [] }), discover: async () => ({ skills: [] }) },
			},
		} as unknown as CopilotClient;

		const requests: Parameters<CopilotClient['rpc']['hooks']['discover']>[0][] = [];
		client.rpc.hooks.discover = async request => {
			requests.push(request);
			return { hooks: [], warnings: [], errors: [] };
		};
		await discovery.discover(client, CancellationToken.None);
		assert.deepStrictEqual(requests, [
			{ projectPaths: [workspace.fsPath, secondWorkspace.fsPath] },
			{ projectPaths: [workspace.fsPath, secondWorkspace.fsPath], hookDirectories: [inMemoryPathToUri('/workspace/.github/hooks').fsPath, inMemoryPathToUri('/workspace2/.github/hooks').fsPath] },
		]);
	});

	test('discover resolves relative instructions against their attributed project root and groups per root', async () => {
		const secondWorkspace = URI.from({ scheme: Schemas.inMemory, path: '/workspace2' });
		const firstFile = await seed('/workspace/.github/copilot-instructions.md', 'first');
		const secondFile = await seed('/workspace2/.github/copilot-instructions.md', 'second');

		let requestedProjectPaths: string[] | undefined;
		const discovery = disposables.add(instantiationService.createInstance(SessionCustomizationDiscovery, [workspace, secondWorkspace], userHome, inMemoryPathToUri));
		const client = {
			rpc: {
				hooks: { discover: async () => ({ hooks: [], warnings: [], errors: [] }) },
				mcp: { discover: async () => ({ servers: [] }) },
				agents: { getDiscoveryPaths: async () => ({ paths: [] }), discover: async () => ({ agents: [] }) },
				instructions: {
					getDiscoveryPaths: async () => ({
						paths: [
							{ path: '/workspace/.github/copilot-instructions.md', kind: 'file' },
							{ path: '/workspace2/.github/copilot-instructions.md', kind: 'file' },
						],
					}),
					discover: async (request: AgentsDiscoverRequest) => {
						requestedProjectPaths = request.projectPaths;
						// Same RELATIVE sourcePath from two roots, disambiguated only by projectPath.
						return {
							sources: [
								{ id: 'a', label: 'A', sourcePath: '.github/copilot-instructions.md', applyTo: undefined, type: 'repo', projectPath: workspace.fsPath },
								{ id: 'b', label: 'B', sourcePath: '.github/copilot-instructions.md', applyTo: undefined, type: 'repo', projectPath: secondWorkspace.fsPath },
							],
						};
					},
				},
				skills: { getDiscoveryPaths: async () => ({ paths: [] }), discover: async () => ({ skills: [] }) },
			},
		} as unknown as CopilotClient;

		const customizations = await discovery.discover(client, CancellationToken.None);
		const ruleDirectories = customizations
			.filter(customization => customization.contents === 'rule')
			.map(customization => ({
				uri: customization.uri,
				children: (customization.children ?? []).map(child => child.uri).sort(),
			}))
			.sort((a, b) => a.uri.localeCompare(b.uri));

		assert.deepStrictEqual({ requestedProjectPaths, ruleDirectories }, {
			requestedProjectPaths: [workspace.fsPath, secondWorkspace.fsPath],
			ruleDirectories: [
				{ uri: workspace.toString(), children: [firstFile.toString()] },
				{ uri: secondWorkspace.toString(), children: [secondFile.toString()] },
			].sort((a, b) => a.uri.localeCompare(b.uri)),
		});
	});

	test('discover resolves relative instructions using the SDK repository targets', async () => {
		const firstWorkspace = URI.from({ scheme: Schemas.inMemory, path: '/home/project' });
		const secondWorkspace = URI.from({ scheme: Schemas.inMemory, path: '/repo/extensions' });
		const parentRule = await seed('/home/.github/instructions/parent.instructions.md', 'parent');
		const localRule = await seed('/home/project/.github/instructions/local.instructions.md', 'local');
		const parentAgents = await seed('/home/AGENTS.md', 'parent agents');
		const nestedAgents = await seed('/repo/extensions/AGENTS.md', 'nested');
		const secondRule = await seed('/repo/.github/instructions/second.instructions.md', 'second');
		await seed('/home/project/.github/instructions/parent.instructions.md', 'unrelated local file');
		await seed('/home/.github/instructions/local.instructions.md', 'unrelated parent file');
		await seed('/home/project/.github/instructions/missing.instructions.md', 'unrelated local file');
		await seed('/repo/extensions/extensions/AGENTS.md', 'unrelated nested file');

		const discovery = disposables.add(instantiationService.createInstance(SessionCustomizationDiscovery, [firstWorkspace, secondWorkspace], userHome, inMemoryPathToUri));
		const client = {
			rpc: {
				hooks: { discover: async () => ({ hooks: [], warnings: [], errors: [] }) },
				mcp: { discover: async () => ({ servers: [] }) },
				agents: { getDiscoveryPaths: async () => ({ paths: [] }), discover: async () => ({ agents: [] }) },
				instructions: {
					getDiscoveryPaths: async () => ({
						paths: [
							{ path: '/home/.github/copilot-instructions.md', kind: 'file', location: 'repository', projectPath: firstWorkspace.fsPath },
							{ path: '/repo/.github/copilot-instructions.md', kind: 'file', location: 'repository', projectPath: secondWorkspace.fsPath },
						]
					}),
					discover: async () => ({
						sources: [
							{ id: 'parent', label: 'parent', sourcePath: '.github/instructions/parent.instructions.md', type: 'vscode', location: 'repository', projectPath: firstWorkspace.fsPath },
							{ id: 'local', label: 'local', sourcePath: '.github/instructions/local.instructions.md', type: 'vscode', location: 'working-directory', projectPath: firstWorkspace.fsPath },
							{ id: 'missing', label: 'missing', sourcePath: '.github/instructions/missing.instructions.md', type: 'vscode', location: 'repository', projectPath: firstWorkspace.fsPath },
							{ id: 'parentAgents', label: 'agents', sourcePath: 'AGENTS.md', type: 'repo', location: 'repository', projectPath: firstWorkspace.fsPath },
							{ id: 'agents', label: 'agents', sourcePath: 'extensions/AGENTS.md', type: 'model', location: 'working-directory', projectPath: secondWorkspace.fsPath },
							{ id: 'second', label: 'second', sourcePath: '.github/instructions/second.instructions.md', type: 'vscode', location: 'repository', projectPath: secondWorkspace.fsPath },
						]
					}),
				},
				skills: { getDiscoveryPaths: async () => ({ paths: [] }), discover: async () => ({ skills: [] }) },
			},
		} as unknown as CopilotClient;

		const customizations = await discovery.discover(client, CancellationToken.None);
		assert.deepStrictEqual(
			customizations.filter(customization => customization.contents === 'rule').flatMap(customization => (customization.children ?? []).map(child => child.uri)).sort(),
			[parentRule, localRule, inMemoryPathToUri('/home/.github/instructions/missing.instructions.md'), parentAgents, nestedAgents, secondRule].map(uri => uri.toString()).sort(),
		);
	});

	test('discover refreshes repository targets on rediscovery and watched changes', async () => {
		const nestedWorkspace = inMemoryPathToUri('/repo/extensions');
		// The in-memory file system reports changes a few milliseconds after they happen. Wait for the seeded
		// files to be reported so that discovery does not take them for changes of the files it watches.
		const seeded = new DeferredPromise<void>();
		const localRule = inMemoryPathToUri('/repo/extensions/.github/instructions/rule.instructions.md');
		disposables.add(fileService.onDidFilesChange(e => {
			if (e.contains(localRule)) {
				seeded.complete();
			}
		}));
		await seed('/repo/.github/instructions/rule.instructions.md', 'parent');
		await seed(localRule.path, 'local');
		await seeded.p;
		let repositoryRoot = '/repo';
		let agentPathRequests = 0;
		const discovery = disposables.add(instantiationService.createInstance(SessionCustomizationDiscovery, [nestedWorkspace], userHome, inMemoryPathToUri));
		const client = {
			rpc: {
				hooks: { discover: async () => ({ hooks: [], warnings: [], errors: [] }) },
				mcp: { discover: async () => ({ servers: [] }) },
				agents: { getDiscoveryPaths: async () => { agentPathRequests++; return { paths: [] }; }, discover: async () => ({ agents: [] }) },
				instructions: {
					getDiscoveryPaths: async () => ({
						paths: [
							{ path: `${repositoryRoot}/.github/copilot-instructions.md`, kind: 'file', location: 'repository', projectPath: nestedWorkspace.fsPath },
							{ path: '/repo/extensions/.github/instructions', kind: 'directory' },
						]
					}),
					discover: async () => ({
						sources: [
							{ id: 'rule', label: 'rule', sourcePath: '.github/instructions/rule.instructions.md', type: 'vscode', location: 'repository', projectPath: nestedWorkspace.fsPath },
						]
					}),
				},
				skills: { getDiscoveryPaths: async () => ({ paths: [] }), discover: async () => ({ skills: [] }) },
			},
		} as unknown as CopilotClient;
		const ruleUri = async () => (await discovery.discover(client, CancellationToken.None))
			.filter(customization => customization.contents === 'rule')
			.flatMap(customization => (customization.children ?? []).map(child => URI.parse(child.uri).path));

		const before = await ruleUri();
		repositoryRoot = '/repo/extensions';
		const rediscovered = await ruleUri();
		const cachedRequests = agentPathRequests;
		await timeout(50);
		const changed = new DeferredPromise<boolean>();
		disposables.add(discovery.onDidChange(() => changed.complete(true)));
		repositoryRoot = '/repo';
		await seed('/repo/extensions/.github/instructions/rule.instructions.md', 'changed');
		const changeReported = await raceTimeout(changed.p, 1000);
		assert.deepStrictEqual({ before, rediscovered, cachedRequests, changeReported, afterChange: await ruleUri(), agentPathRequests }, {
			before: ['/repo/.github/instructions/rule.instructions.md'],
			rediscovered: ['/repo/extensions/.github/instructions/rule.instructions.md'],
			cachedRequests: 1,
			changeReported: true,
			afterChange: ['/repo/.github/instructions/rule.instructions.md'],
			agentPathRequests: 2,
		});
	});

	test('discover surfaces agents and skills from every working directory in one call', async () => {
		const secondWorkspace = URI.from({ scheme: Schemas.inMemory, path: '/workspace2' });
		let agentProjectPaths: string[] | undefined;
		const discovery = disposables.add(instantiationService.createInstance(SessionCustomizationDiscovery, [workspace, secondWorkspace], userHome, inMemoryPathToUri));
		const client = {
			rpc: {
				hooks: { discover: async () => ({ hooks: [], warnings: [], errors: [] }) },
				mcp: { discover: async () => ({ servers: [] }) },
				agents: {
					getDiscoveryPaths: async () => ({ paths: [] }),
					discover: async (request: AgentsDiscoverRequest) => {
						agentProjectPaths = request.projectPaths;
						return {
							agents: [
								{ id: 'one', name: 'One', description: '', path: '/workspace/.github/agents/one.agent.md', userInvocable: false },
								{ id: 'two', name: 'Two', description: '', path: '/workspace2/.github/agents/two.agent.md', userInvocable: false },
							],
						};
					},
				},
				instructions: { getDiscoveryPaths: async () => ({ paths: [] }), discover: async () => ({ sources: [] }) },
				skills: {
					getDiscoveryPaths: async () => ({ paths: [] }),
					discover: async () => ({
						skills: [
							{ path: '/workspace/.github/skills/a', name: 'A', description: '' },
							{ path: '/workspace2/.github/skills/b', name: 'B', description: '' },
						],
					}),
				},
			},
		} as unknown as CopilotClient;

		const customizations = await discovery.discover(client, CancellationToken.None);
		const childUris = customizations
			.flatMap(customization => (customization.children ?? []).map(child => URI.parse(child.uri).path))
			.sort();

		assert.deepStrictEqual({ agentProjectPaths, childUris }, {
			agentProjectPaths: [workspace.fsPath, secondWorkspace.fsPath],
			childUris: [
				'/workspace/.github/agents/one.agent.md',
				'/workspace/.github/skills/a',
				'/workspace2/.github/agents/two.agent.md',
				'/workspace2/.github/skills/b',
			],
		});
	});
});
