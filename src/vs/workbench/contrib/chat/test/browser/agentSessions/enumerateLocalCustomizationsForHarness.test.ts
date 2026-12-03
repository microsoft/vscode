/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { ResourceSet } from '../../../../../../base/common/map.js';
import { URI } from '../../../../../../base/common/uri.js';
import { ExtensionIdentifier } from '../../../../../../platform/extensions/common/extensions.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { type ILocalCustomizationFile } from '../../../browser/agentSessions/agentHost/agentHostClientCustomizationsService.js';
import { AICustomizationSources, BUILTIN_STORAGE } from '../../../common/aiCustomizationWorkspaceService.js';
import { type ICustomizationSyncProvider } from '../../../common/customizationHarnessService.js';
import { PromptFileSource, PromptsType } from '../../../common/promptSyntax/promptTypes.js';
import { type IPromptPath, type IPromptsService, PromptsStorage } from '../../../common/promptSyntax/service/promptsService.js';
import { type IAgenticSkillsService } from '../../../common/promptSyntax/service/agenticSkillsService.js';
import { type IChatExtensionCustomizationsService } from '../../../common/promptSyntax/service/chatExtensionCustomizationsService.js';
import { createClientCustomizationsService, type ILocalCustomizationSources, makeLocalCustomizationSources } from './localCustomizationSourcesTestUtils.js';
import { SessionType } from '../../../common/chatSessionsService.js';
import { constObservable, observableValue } from '../../../../../../base/common/observable.js';
import { upcastPartial } from '../../../../../../base/test/common/mock.js';
import { type IAgentPlugin, type IAgentPluginService } from '../../../common/plugins/agentPluginService.js';
import { ContributionEnablementState } from '../../../common/enablement.js';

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

	ensureNoDisposablesAreLeakedInTestSuite();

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

	test('lists the locations of every prompt type at once and keeps type order when later types finish first', async () => {
		const sources = makeLocalCustomizationSources(new Map<string, readonly IPromptPath[]>([
			[`${PromptsType.agent}/${PromptsStorage.local}`, [{ uri: URI.file('/workspace/configured/reviewer.agent.md'), type: PromptsType.agent, storage: PromptsStorage.local, source: PromptFileSource.ConfigWorkspace }]],
			[`${PromptsType.skill}/${PromptsStorage.builtIn}`, [makePromptPath(URI.file('/builtin/merge/SKILL.md'), PromptsType.skill, PromptsStorage.builtIn)]],
			[`${PromptsType.instructions}/${PromptsStorage.user}`, [{ uri: URI.file('/home/user/configured/style.instructions.md'), type: PromptsType.instructions, storage: PromptsStorage.user, source: PromptFileSource.ConfigPersonal }]],
			[`${PromptsType.prompt}/${PromptsStorage.extension}`, [makePromptPath(URI.file('/extension/prompts/summarize.prompt.md'), PromptsType.prompt, PromptsStorage.extension)]],
		]));
		const requested: string[] = [];
		const waiting: DeferredPromise<void>[] = [];
		const gate = <T>(key: string, list: () => Promise<T>): Promise<T> => {
			requested.push(key);
			const release = new DeferredPromise<void>();
			waiting.push(release);
			return release.p.then(list);
		};
		const gated: ILocalCustomizationSources = {
			promptsService: upcastPartial<IPromptsService>({ ...sources.promptsService, listPromptFilesForStorage: (type, storage, token) => gate(`${type}/${storage}`, () => sources.promptsService.listPromptFilesForStorage(type, storage, token)) }),
			extensionCustomizations: upcastPartial<IChatExtensionCustomizationsService>({ ...sources.extensionCustomizations, getExtensionPromptFiles: (type, token) => gate(`${type}/${PromptsStorage.extension}`, () => sources.extensionCustomizations.getExtensionPromptFiles(type, token)) }),
			agenticSkills: upcastPartial<IAgenticSkillsService>({ ...sources.agenticSkills, getSkills: token => gate(`${PromptsType.skill}/${PromptsStorage.builtIn}`, () => sources.agenticSkills.getSkills(token)) }),
		};

		const collected = enumerateLocalCustomizationsForHarness(gated, new FakeSyncProvider(), SessionType.CopilotCLI, CancellationToken.None, undefined);
		const listedAtOnce = [...requested];
		// Release the newest listings first, so later types finish before earlier ones.
		while (waiting.length) {
			for (const release of waiting.splice(0).reverse()) {
				release.complete();
			}
			await timeout(0);
		}
		const result = await collected;

		assert.deepStrictEqual({ listedAtOnce, files: result.map(file => `${file.type}: ${file.uri.path}`) }, {
			listedAtOnce: [
				`${PromptsType.agent}/${PromptsStorage.local}`, `${PromptsType.agent}/${PromptsStorage.user}`, `${PromptsType.agent}/${PromptsStorage.extension}`,
				`${PromptsType.skill}/${PromptsStorage.local}`, `${PromptsType.skill}/${PromptsStorage.user}`, `${PromptsType.skill}/${PromptsStorage.extension}`, `${PromptsType.skill}/${PromptsStorage.builtIn}`,
				`${PromptsType.instructions}/${PromptsStorage.local}`, `${PromptsType.instructions}/${PromptsStorage.user}`, `${PromptsType.instructions}/${PromptsStorage.extension}`,
				`${PromptsType.prompt}/${PromptsStorage.extension}`,
			],
			files: [
				`${PromptsType.agent}: /workspace/configured/reviewer.agent.md`,
				`${PromptsType.skill}: /builtin/merge/SKILL.md`,
				`${PromptsType.instructions}: /home/user/configured/style.instructions.md`,
				`${PromptsType.prompt}: /extension/prompts/summarize.prompt.md`,
			],
		});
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
			agentPluginService: upcastPartial<IAgentPluginService>({ plugins }),
		});
		let changes = 0;
		const listener = service.onDidChange(() => changes++);
		plugins.set([upcastPartial<IAgentPlugin>({
			enablement: constObservable(ContributionEnablementState.EnabledProfile),
			hooks: constObservable([]), commands: constObservable([]), skills: constObservable([]),
			agents: constObservable([]), instructions: constObservable([]), mcpServerDefinitions: constObservable([]),
		})], undefined);
		listener.dispose();
		plugins.set([], undefined);
		assert.strictEqual(changes, 1);
	});
});
