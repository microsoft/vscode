/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { ResourceSet } from '../../../../../../base/common/map.js';
import { URI } from '../../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { type ILocalCustomizationFile } from '../../../browser/agentSessions/agentHost/agentHostClientCustomizationsService.js';
import { AICustomizationSources, BUILTIN_STORAGE } from '../../../common/aiCustomizationWorkspaceService.js';
import { type ICustomizationSyncProvider } from '../../../common/customizationHarnessService.js';
import { PromptFileSource, PromptsType } from '../../../common/promptSyntax/promptTypes.js';
import { type IPromptPath, PromptsStorage } from '../../../common/promptSyntax/service/promptsService.js';
import { createClientCustomizationsService, type ILocalCustomizationSources, makeLocalCustomizationSources } from './localCustomizationSourcesTestUtils.js';
import { SessionType } from '../../../common/chatSessionsService.js';
import { constObservable, derived, observableValue } from '../../../../../../base/common/observable.js';
import { upcastPartial } from '../../../../../../base/test/common/mock.js';
import { InMemoryStorageService } from '../../../../../../platform/storage/common/storage.js';
import { IMcpServer, IMcpService, McpCollectionDefinition, McpCollectionProvenance, McpServerDefinition } from '../../../../mcp/common/mcpTypes.js';
import { ExtensionIdentifier, IExtensionDescription } from '../../../../../../platform/extensions/common/extensions.js';
import { IExtensionService } from '../../../../../services/extensions/common/extensions.js';
import { type IAgentPlugin, type IAgentPluginService } from '../../../common/plugins/agentPluginService.js';
import { ContributionEnablementState, EnablementModel, IEnablementModel } from '../../../common/enablement.js';

function makePromptPath(uri: URI, type: PromptsType, storage: PromptsStorage, sessionTypes?: readonly string[]): IPromptPath {
	return { uri, type, storage, sessionTypes } as IPromptPath;
}


class FakeSyncProvider implements ICustomizationSyncProvider {
	private readonly _onDidChange = new Emitter<void>();
	readonly onDidChange: Event<void> = this._onDidChange.event;
	constructor(private readonly _disabled: ReadonlySet<string> = new Set()) { }
	isDisabled(uri: URI): boolean { return this._disabled.has(uri.toString()); }
	setDisabled(): void { /* no-op */ }
}

/** Lists the files that the client customizations service collects for a harness. */
async function enumerateLocalCustomizationsForHarness(sources: ILocalCustomizationSources, syncProvider: ICustomizationSyncProvider, sessionType: string, token: CancellationToken, options: { readonly includeUserStorage?: boolean } | undefined): Promise<readonly ILocalCustomizationFile[]> {
	const snapshot = await createClientCustomizationsService(sources).collect(sessionType, { roots: [], syncProvider, includeUserStorage: options?.includeUserStorage }, token);
	return snapshot.files;
}

suite('enumerateLocalCustomizationsForHarness', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('emits built-in skills with BUILTIN_STORAGE even when no other storage source has files', async () => {
		const builtin = URI.file('/builtin/create-pr/SKILL.md');
		const sources = makeLocalCustomizationSources(new Map([
			[`${PromptsType.skill}/${BUILTIN_STORAGE}`, [makePromptPath(builtin, PromptsType.skill, BUILTIN_STORAGE as unknown as PromptsStorage)]],
		]));

		const result = await enumerateLocalCustomizationsForHarness(sources, new FakeSyncProvider(), SessionType.CopilotCLI, CancellationToken.None, undefined);

		assert.deepStrictEqual(result, [{
			uri: builtin,
			type: PromptsType.skill,
			source: AICustomizationSources.builtin,
			extensionId: undefined,
			extensionLabel: undefined,
			disabled: false,
		}]);
	});

	test('combines extension and built-in storage entries without workspace-local files', async () => {
		const extensionAgent = URI.file('/extension/agents/foo.agent.md');
		const builtinSkill = URI.file('/builtin/merge/SKILL.md');
		const workspaceAgent = URI.file('/workspace/.github/agents/local.agent.md');
		const sources = makeLocalCustomizationSources(new Map([
			[`${PromptsType.agent}/${PromptsStorage.extension}`, [{ ...makePromptPath(extensionAgent, PromptsType.agent, PromptsStorage.extension), extension: { identifier: new ExtensionIdentifier('acme.acme-chat-kit'), displayName: 'Acme Chat Kit' } } as IPromptPath]],
			[`${PromptsType.agent}/${PromptsStorage.local}`, [makePromptPath(workspaceAgent, PromptsType.agent, PromptsStorage.local)]],
			[`${PromptsType.skill}/${BUILTIN_STORAGE}`, [makePromptPath(builtinSkill, PromptsType.skill, BUILTIN_STORAGE as unknown as PromptsStorage)]],
		]));

		const result = await enumerateLocalCustomizationsForHarness(sources, new FakeSyncProvider(), SessionType.CopilotCLI, CancellationToken.None, undefined);

		assert.deepStrictEqual(result.map(e => ({ uri: e.uri.toString(), type: e.type, source: e.source, extensionLabel: e.extensionLabel, disabled: e.disabled })), [
			{ uri: extensionAgent.toString(), type: PromptsType.agent, source: AICustomizationSources.extension, extensionLabel: 'Acme Chat Kit', disabled: false },
			{ uri: builtinSkill.toString(), type: PromptsType.skill, source: AICustomizationSources.builtin, extensionLabel: undefined, disabled: false },
		]);
	});

	test('retains built-in skills alongside same-named workspace and user skills', async () => {
		const workspaceSkill = URI.file('/workspace/.github/skills/code-review/SKILL.md');
		const userSkill = URI.file('/home/user/.copilot/skills/merge/SKILL.md');
		const builtins = ['code-review', 'merge'].map(name => URI.file(`/builtin/${name}/SKILL.md`));
		const sources = makeLocalCustomizationSources(new Map([
			[`${PromptsType.skill}/${PromptsStorage.local}`, [{ uri: workspaceSkill, type: PromptsType.skill, storage: PromptsStorage.local, source: PromptFileSource.GitHubWorkspace }]],
			[`${PromptsType.skill}/${PromptsStorage.user}`, [{ uri: userSkill, type: PromptsType.skill, storage: PromptsStorage.user, source: PromptFileSource.CopilotPersonal }]],
			[`${PromptsType.skill}/${BUILTIN_STORAGE}`, builtins.map(uri => makePromptPath(uri, PromptsType.skill, PromptsStorage.builtIn))],
		]));

		const results = await Promise.all([undefined, { includeUserStorage: true }].map(async options =>
			(await enumerateLocalCustomizationsForHarness(sources, new FakeSyncProvider(), SessionType.CopilotCLI, CancellationToken.None, options)).map(item => item.uri)
		));

		assert.deepStrictEqual(results, [builtins, [userSkill, ...builtins]]);
	});

	test('matches logical harness types for local and remote agent-host resource schemes', async () => {
		const copilotSkill = URI.file('/extension/skills/copilot/SKILL.md');
		const claudeSkill = URI.file('/extension/skills/claude/SKILL.md');
		const sources = makeLocalCustomizationSources(new Map([
			[`${PromptsType.skill}/${PromptsStorage.extension}`, [
				makePromptPath(copilotSkill, PromptsType.skill, PromptsStorage.extension, [SessionType.CopilotCLI]),
				makePromptPath(claudeSkill, PromptsType.skill, PromptsStorage.extension, ['claude']),
			]],
		]));

		const sessionTypes = [
			SessionType.CopilotCLI,
			SessionType.AgentHostCopilot,
			'remote-devbox-copilotcli',
			'agent-host-claude',
			'remote-devbox-claude',
		];
		const results = await Promise.all(sessionTypes.map(async sessionType =>
			(await enumerateLocalCustomizationsForHarness(sources, new FakeSyncProvider(), sessionType, CancellationToken.None, undefined))
				.map(item => item.uri.toString())
		));

		assert.deepStrictEqual(results, [
			[copilotSkill.toString()],
			[copilotSkill.toString()],
			[copilotSkill.toString()],
			[claudeSkill.toString()],
			[claudeSkill.toString()],
		]);
	});

	test('marks built-in skills disabled when the sync provider says so', async () => {
		const builtin = URI.file('/builtin/create-pr/SKILL.md');
		const sources = makeLocalCustomizationSources(new Map([
			[`${PromptsType.skill}/${BUILTIN_STORAGE}`, [makePromptPath(builtin, PromptsType.skill, BUILTIN_STORAGE as unknown as PromptsStorage)]],
		]));
		const syncProvider = new FakeSyncProvider(new Set([builtin.toString()]));

		const result = await enumerateLocalCustomizationsForHarness(sources, syncProvider, SessionType.CopilotCLI, CancellationToken.None, undefined);

		assert.strictEqual(result.length, 1);
		assert.strictEqual(result[0].disabled, true);
	});

	test('honors user enablement only for built-in skills', async () => {
		const builtinSkill = URI.file('/builtin/create-pr/SKILL.md');
		const extensionAgent = URI.file('/extension/agents/reviewer.agent.md');
		const sources = makeLocalCustomizationSources(
			new Map([
				[`${PromptsType.skill}/${BUILTIN_STORAGE}`, [makePromptPath(builtinSkill, PromptsType.skill, PromptsStorage.builtIn)]],
				[`${PromptsType.agent}/${PromptsStorage.extension}`, [makePromptPath(extensionAgent, PromptsType.agent, PromptsStorage.extension)]],
			]),
			new Map([
				[PromptsType.skill, new ResourceSet([builtinSkill])],
				[PromptsType.agent, new ResourceSet([extensionAgent])],
			]),
		);

		const result = await enumerateLocalCustomizationsForHarness(sources, new FakeSyncProvider(), SessionType.CopilotCLI, CancellationToken.None, undefined);

		assert.deepStrictEqual(result.map(item => ({ uri: item.uri.toString(), disabled: item.disabled })), [
			{ uri: extensionAgent.toString(), disabled: false },
			{ uri: builtinSkill.toString(), disabled: true },
		]);
	});

	test('includes all user prompt types only when user storage is enabled', async () => {
		const userAgent = URI.file('/home/user/.copilot/agents/user.agent.md');
		const userSkill = URI.file('/home/user/.claude/skills/user-skill/SKILL.md');
		const userInstructions = URI.file('/home/user/.claude/rules/user.instructions.md');
		const userPrompt = URI.file('/profile/prompts/user.prompt.md');
		const sources = makeLocalCustomizationSources(new Map([
			[`${PromptsType.agent}/${PromptsStorage.user}`, [makePromptPath(userAgent, PromptsType.agent, PromptsStorage.user)]],
			[`${PromptsType.skill}/${PromptsStorage.user}`, [makePromptPath(userSkill, PromptsType.skill, PromptsStorage.user)]],
			[`${PromptsType.instructions}/${PromptsStorage.user}`, [makePromptPath(userInstructions, PromptsType.instructions, PromptsStorage.user)]],
			[`${PromptsType.prompt}/${PromptsStorage.user}`, [makePromptPath(userPrompt, PromptsType.prompt, PromptsStorage.user)]],
		]));

		const localResult = await enumerateLocalCustomizationsForHarness(sources, new FakeSyncProvider(), SessionType.CopilotCLI, CancellationToken.None, undefined);
		const remoteResult = await enumerateLocalCustomizationsForHarness(sources, new FakeSyncProvider(), SessionType.CopilotCLI, CancellationToken.None, { includeUserStorage: true });

		assert.deepStrictEqual({
			local: localResult,
			remote: remoteResult.map(item => ({ uri: item.uri.toString(), type: item.type, source: item.source })),
		}, {
			local: [],
			remote: [
				{ uri: userAgent.toString(), type: PromptsType.agent, source: AICustomizationSources.user },
				{ uri: userSkill.toString(), type: PromptsType.skill, source: AICustomizationSources.user },
				{ uri: userInstructions.toString(), type: PromptsType.instructions, source: AICustomizationSources.user },
				{ uri: userPrompt.toString(), type: PromptsType.prompt, source: AICustomizationSources.user },
			],
		});
	});

	test('keeps per-file user opt-out when user storage is enabled', async () => {
		const enabled = URI.file('/home/user/.copilot/instructions/enabled.instructions.md');
		const disabled = URI.file('/home/user/.claude/rules/disabled.instructions.md');
		const sources = makeLocalCustomizationSources(new Map([
			[`${PromptsType.instructions}/${PromptsStorage.user}`, [
				makePromptPath(enabled, PromptsType.instructions, PromptsStorage.user),
				makePromptPath(disabled, PromptsType.instructions, PromptsStorage.user),
			]],
		]));

		const result = await enumerateLocalCustomizationsForHarness(
			sources,
			new FakeSyncProvider(new Set([disabled.toString()])),
			SessionType.CopilotCLI,
			CancellationToken.None,
			{ includeUserStorage: true },
		);

		assert.deepStrictEqual(result.map(item => ({ uri: item.uri.toString(), disabled: item.disabled })), [
			{ uri: enabled.toString(), disabled: false },
			{ uri: disabled.toString(), disabled: true },
		]);
	});

	for (const sessionType of [SessionType.AgentHostCopilot, 'agent-host-claude', 'agent-host-codex', 'remote-devbox-copilotcli']) {
		test(`adapts only non-default configured locations for ${sessionType}`, async () => {
			const files = new Map<string, readonly IPromptPath[]>();
			const expected: { uri: URI; type: PromptsType; source: PromptsStorage }[] = [];
			for (const type of [PromptsType.agent, PromptsType.skill, PromptsType.instructions, PromptsType.prompt, PromptsType.hook]) {
				for (const storage of [PromptsStorage.local, PromptsStorage.user] as const) {
					const configured: IPromptPath = {
						uri: URI.file(`/${storage}/configured/${type}.md`), type, storage,
						source: storage === PromptsStorage.local ? PromptFileSource.ConfigWorkspace : PromptFileSource.ConfigPersonal,
					};
					files.set(`${type}/${storage}`, [
						configured,
						{ uri: URI.file(`/${storage}/default/${type}.md`), type, storage, source: PromptFileSource.GitHubWorkspace },
						{ uri: URI.file(`/${storage}/profile/${type}.md`), type, storage, source: PromptFileSource.UserData },
					]);
					if (type !== PromptsType.prompt && type !== PromptsType.hook) {
						expected.push({ uri: configured.uri, type, source: storage });
					}
				}
			}

			const result = await enumerateLocalCustomizationsForHarness(makeLocalCustomizationSources(files), new FakeSyncProvider(), sessionType, CancellationToken.None, undefined);

			assert.deepStrictEqual(result.map(({ uri, type, source }) => ({ uri, type, source })), expected);
		});
	}

	test('deduplicates configured files and preserves sync opt-outs and session filtering', async () => {
		const enabled = URI.file('/configured/enabled.agent.md');
		const disabled = URI.file('/configured/disabled.agent.md');
		const otherHarness = URI.file('/configured/other.agent.md');
		const configuredFiles: IPromptPath[] = [enabled, disabled, otherHarness].map((uri, index) => ({
			uri,
			type: PromptsType.agent,
			storage: PromptsStorage.local,
			sessionTypes: index === 2 ? ['claude'] : undefined,
			source: PromptFileSource.ConfigWorkspace,
		}));
		const sources = makeLocalCustomizationSources(new Map<string, readonly IPromptPath[]>([
			[`${PromptsType.agent}/${PromptsStorage.local}`, configuredFiles],
			[`${PromptsType.agent}/${PromptsStorage.user}`, configuredFiles.map(file => ({ ...file, storage: PromptsStorage.user }))],
		]));

		const results = await Promise.all([undefined, { includeUserStorage: true }].map(options =>
			enumerateLocalCustomizationsForHarness(sources, new FakeSyncProvider(new Set([disabled.toString()])), SessionType.AgentHostCopilot, CancellationToken.None, options)
		));

		assert.deepStrictEqual(results.map(result => result.map(({ uri, disabled }) => ({ uri, disabled }))), [
			[{ uri: enabled, disabled: false }, { uri: disabled, disabled: true }],
			[{ uri: enabled, disabled: false }, { uri: disabled, disabled: true }],
		]);
	});

	test('returns empty when the agentic skills service exposes no built-in skills (regular workbench)', async () => {
		// The regular workbench's PromptsServiceImpl treats `builtin` as a
		// first-class storage that simply yields no files (rather than
		// throwing). Model that here to confirm enumeration is a no-op outside
		// Sessions.
		const sources = makeLocalCustomizationSources(new Map());
		const result = await enumerateLocalCustomizationsForHarness(sources, new FakeSyncProvider(), SessionType.CopilotCLI, CancellationToken.None, undefined);
		assert.deepStrictEqual(result, []);
	});

	test('fires onDidChange when a plugin changes, until the listener is disposed', () => {
		const plugins = observableValue<readonly IAgentPlugin[]>('plugins', []);
		const service = createClientCustomizationsService(makeLocalCustomizationSources(new Map()), {
			agentPluginService: upcastPartial<IAgentPluginService>({ plugins, enablementModel: upcastPartial<IEnablementModel>({ readProfileEnabled: () => true }) }),
		});
		let changes = 0;
		const listener = service.onDidChange(() => changes++);
		plugins.set([upcastPartial<IAgentPlugin>({
			uri: URI.file('/plugins/a'),
			enablement: constObservable(ContributionEnablementState.EnabledProfile),
			hooks: constObservable([]), commands: constObservable([]), skills: constObservable([]),
			agents: constObservable([]), instructions: constObservable([]), mcpServerDefinitions: constObservable([]),
		})], undefined);
		listener.dispose();
		plugins.set([], undefined);
		assert.strictEqual(changes, 1);
	});

	test('fires onDidChange when the published global decision changes behind a workspace override', () => {
		const pluginEnablement = store.add(new EnablementModel('test.pluginEnablement', store.add(new InMemoryStorageService())));
		const mcpEnablement = store.add(new EnablementModel('test.mcpEnablement', store.add(new InMemoryStorageService())));
		const pluginKey = URI.file('/plugins/a').toString();
		const plugin = upcastPartial<IAgentPlugin>({
			uri: URI.file('/plugins/a'),
			enablement: derived(reader => pluginEnablement.readEnabled(pluginKey, reader)),
			hooks: constObservable([]), commands: constObservable([]), skills: constObservable([]),
			agents: constObservable([]), instructions: constObservable([]), mcpServerDefinitions: constObservable([]),
		});
		const server = upcastPartial<IMcpServer>({
			definition: upcastPartial<McpServerDefinition>({ id: 'server' }),
			enablement: derived(reader => mcpEnablement.readEnabled('server', reader)),
			readDefinitions: () => constObservable({ server: undefined, collection: undefined }),
		});
		const service = createClientCustomizationsService(makeLocalCustomizationSources(new Map()), {
			agentPluginService: upcastPartial<IAgentPluginService>({ plugins: constObservable([plugin]), enablementModel: pluginEnablement }),
			mcpService: upcastPartial<IMcpService>({ servers: constObservable([server]), enablementModel: mcpEnablement }),
		});
		pluginEnablement.setEnabled(pluginKey, ContributionEnablementState.DisabledWorkspace);
		mcpEnablement.setEnabled('server', ContributionEnablementState.DisabledWorkspace);
		let changes = 0;
		const listener = service.onDidChange(() => changes++);

		// The effective enablement stays disabled by the workspace override.
		pluginEnablement.setGlobalEnabled(pluginKey, false);
		mcpEnablement.setGlobalEnabled('server', false);
		listener.dispose();

		assert.deepStrictEqual({
			changes,
			workspace: [pluginEnablement.readWorkspaceEnabled(pluginKey), mcpEnablement.readWorkspaceEnabled('server')],
		}, { changes: 2, workspace: [false, false] });
	});

	test('changes the global decision of a forwarded plugin only', async () => {
		const pluginEnablement = store.add(new EnablementModel('test.pluginEnablement', store.add(new InMemoryStorageService())));
		const forwarded = upcastPartial<IAgentPlugin>({ uri: URI.file('/plugins/a'), discovery: 'configured' });
		const managed = upcastPartial<IAgentPlugin>({ uri: URI.file('/plugins/managed'), discovery: 'configured', policyEnablement: constObservable(true) });
		const runtimeOwned = upcastPartial<IAgentPlugin>({ uri: URI.file('/plugins/runtime'), discovery: 'harness' });
		const service = createClientCustomizationsService(makeLocalCustomizationSources(new Map()), {
			agentPluginService: upcastPartial<IAgentPluginService>({ plugins: constObservable([forwarded, managed, runtimeOwned]), enablementModel: pluginEnablement }),
		});
		const key = forwarded.uri.toString();
		pluginEnablement.setEnabled(key, ContributionEnablementState.DisabledWorkspace);

		await service.getPluginEnablement(forwarded.uri)!.setEnabled(false);

		assert.deepStrictEqual({
			global: pluginEnablement.readProfileEnabled(key),
			workspace: pluginEnablement.readWorkspaceEnabled(key),
			managed: service.getPluginEnablement(managed.uri)?.organizationRequiredEnabled,
			runtimeOwned: service.getPluginEnablement(runtimeOwned.uri),
			unknown: service.getPluginEnablement(URI.file('/plugins/unknown')),
		}, { global: false, workspace: false, managed: true, runtimeOwned: undefined, unknown: undefined });
	});

	test('describes an MCP server it bundles by where it comes from, and changes only its global decision', async () => {
		const mcpEnablement = store.add(new EnablementModel('test.mcpEnablement', store.add(new InMemoryStorageService())));
		const server = (id: string, label: string, collection: Partial<McpCollectionDefinition> & Pick<McpCollectionDefinition, 'id'>) => upcastPartial<IMcpServer>({
			definition: upcastPartial<McpServerDefinition>({ id, label }),
			collection: { id: collection.id, label: 'collection', order: 0 },
			readDefinitions: () => constObservable({ server: undefined, collection: upcastPartial<McpCollectionDefinition>(collection) }),
		});
		const service = createClientCustomizationsService(makeLocalCustomizationSources(new Map()), {
			mcpService: upcastPartial<IMcpService>({
				servers: constObservable([
					server('mcp.config.ws.fetch', 'fetch', { id: 'mcp.config.ws', provenance: McpCollectionProvenance.WorkspaceFolderConfiguration, presentation: { origin: URI.file('/workspace/.vscode/mcp.json') } }),
					server('acme', 'acme', { id: 'acme.tools/servers', provenance: McpCollectionProvenance.Extension, source: new ExtensionIdentifier('acme.tools') }),
					server('docs', 'docs', { id: 'plugin.file:///plugins/docs', provenance: McpCollectionProvenance.Plugin }),
				]),
				enablementModel: mcpEnablement,
			}),
			extensionService: upcastPartial<IExtensionService>({ extensions: [upcastPartial<IExtensionDescription>({ identifier: new ExtensionIdentifier('acme.tools'), displayName: 'Acme Tools' })] }),
		});
		mcpEnablement.setEnabled('mcp.config.ws.fetch', ContributionEnablementState.DisabledWorkspace);
		const fetch = service.getMcpServer('fetch')!;
		const acme = service.getMcpServer('acme')!;

		await fetch.setEnabled(false);

		assert.deepStrictEqual({
			fetch: { scope: fetch.scope, definition: fetch.definitionUri?.path },
			acme: { scope: acme.scope, supplier: acme.supplier },
			// Servers of plugins are delivered with their plugin, not bundled.
			plugin: service.getMcpServer('docs'),
			unknown: service.getMcpServer('unknown'),
			global: mcpEnablement.readProfileEnabled('mcp.config.ws.fetch'),
			workspace: mcpEnablement.readWorkspaceEnabled('mcp.config.ws.fetch'),
		}, {
			fetch: { scope: 'workspace', definition: '/workspace/.vscode/mcp.json' },
			acme: { scope: 'user', supplier: { kind: 'extension', id: 'acme.tools', label: 'Acme Tools' } },
			plugin: undefined,
			unknown: undefined,
			global: false,
			workspace: false,
		});
	});
});
