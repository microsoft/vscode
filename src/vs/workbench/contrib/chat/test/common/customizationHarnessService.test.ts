/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { CancellationError } from '../../../../../base/common/errors.js';
import { Emitter } from '../../../../../base/common/event.js';
import { autorun } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { upcastPartial } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AGENT_BUILTIN_CUSTOMIZATION_SCHEME } from '../../../../../platform/agentHost/common/agentHostCustomizationUri.js';
import { toAgentHostUri } from '../../../../../platform/agentHost/common/agentHostUri.js';
import { CustomizationHarnessServiceBase, createVSCodeHarnessDescriptor, ICustomizationItemProvider, IHarnessDescriptor, ICustomizationItem } from '../../common/customizationHarnessService.js';
import { PromptsType, Target } from '../../common/promptSyntax/promptTypes.js';
import { ICustomAgent, IPromptsService, PromptsStorage } from '../../common/promptSyntax/service/promptsService.js';
import { SessionType } from '../../common/chatSessionsService.js';
import { ICustomizationHarnessOperations } from '../../common/customizationHarness/customizationHarness.js';
import { MockPromptsService } from './promptSyntax/service/mockPromptsService.js';

suite('CustomizationHarnessService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function createService(...harnesses: IHarnessDescriptor[]): CustomizationHarnessServiceBase {
		if (harnesses.length === 0) {
			harnesses = [createVSCodeHarnessDescriptor()];
		}
		const promptsService: IPromptsService = new MockPromptsService();
		const service = new CustomizationHarnessServiceBase(harnesses, harnesses[0].id, promptsService);
		store.add(service);
		return service;
	}

	const testSessionType1 = 'test-session-type1';
	//const testSessionType2 = 'test-session-type2';
	const testSessionResource1 = URI.parse('test-session-type1://session1');
	const testSessionResource2 = URI.parse('test-session-type2://session2');

	suite('registerExternalHarness', () => {



		test('forwards item provider changes via onDidChangeSlashCommands with sessionType', () => {
			const service = createService();
			const emitter = new Emitter<void>();
			store.add(emitter);
			const harnessId = 'test-harness';
			const externalDescriptor: IHarnessDescriptor = {
				id: harnessId,
				label: 'Test Harness',
				icon: ThemeIcon.fromId('extensions'),
				itemProvider: {
					onDidChange: emitter.event,
					provideChatSessionCustomizations: async (_sessionResource: URI, _token: CancellationToken) => [],
				},
			};

			store.add(service.registerExternalHarness(externalDescriptor));

			let firedSessionType: string | undefined;
			const listener = store.add(service.onDidChangeSlashCommands(e => firedSessionType = e.sessionType));
			store.add(listener);

			emitter.fire();
			assert.strictEqual(firedSessionType, harnessId);
		});

		test('forwards item provider changes via onDidChangeCustomAgents with sessionType', () => {
			const service = createService();
			const emitter = new Emitter<void>();
			store.add(emitter);
			const harnessId = 'test-harness';
			const externalDescriptor: IHarnessDescriptor = {
				id: harnessId,
				label: 'Test Harness',
				icon: ThemeIcon.fromId('extensions'),
				itemProvider: {
					onDidChange: emitter.event,
					provideChatSessionCustomizations: async (_sessionResource: URI, _token: CancellationToken) => [],
				},
			};

			store.add(service.registerExternalHarness(externalDescriptor));

			let firedSessionType: string | undefined;
			const listener = store.add(service.onDidChangeCustomAgents(e => firedSessionType = e.sessionType));
			store.add(listener);

			emitter.fire();
			assert.strictEqual(firedSessionType, harnessId);
		});

		test('adds harness to available list', () => {
			const service = createService();
			assert.strictEqual(service.availableHarnesses.get().length, 1);

			const emitter = new Emitter<void>();
			store.add(emitter);
			const externalDescriptor: IHarnessDescriptor = {
				id: 'test-ext',
				label: 'Test Extension',
				icon: ThemeIcon.fromId('extensions'),
				itemProvider: {
					onDidChange: emitter.event,
					provideChatSessionCustomizations: async (_sessionResource: URI, _token: CancellationToken) => [],
				},
			};

			const reg = service.registerExternalHarness(externalDescriptor);
			store.add(reg);

			assert.strictEqual(service.availableHarnesses.get().length, 2);
			assert.strictEqual(service.availableHarnesses.get()[1].id, 'test-ext');
		});

		test('removes harness on dispose', () => {
			const service = createService();
			const emitter = new Emitter<void>();
			store.add(emitter);
			const externalDescriptor: IHarnessDescriptor = {
				id: 'test-ext',
				label: 'Test Extension',
				icon: ThemeIcon.fromId('extensions'),
				itemProvider: {
					onDidChange: emitter.event,
					provideChatSessionCustomizations: async (_sessionResource: URI, _token: CancellationToken) => [],
				},
			};

			const reg = service.registerExternalHarness(externalDescriptor);
			assert.strictEqual(service.availableHarnesses.get().length, 2);

			reg.dispose();
			assert.strictEqual(service.availableHarnesses.get().length, 1);
		});

		test.skip('falls back to first harness when active external harness is removed', () => {
			const service = createService();
			const emitter = new Emitter<void>();
			store.add(emitter);
			const externalDescriptor: IHarnessDescriptor = {
				id: 'test-ext',
				label: 'Test Extension',
				icon: ThemeIcon.fromId('extensions'),
				itemProvider: {
					onDidChange: emitter.event,
					provideChatSessionCustomizations: async (_sessionResource: URI, _token: CancellationToken) => [],
				},
			};
			const activeSessionResource = URI.parse('test-ext://session');

			const reg = service.registerExternalHarness(externalDescriptor);
			store.add(service.bindSession(activeSessionResource));
			assert.strictEqual(service.activeHarness.get(), 'test-ext');

			reg.dispose();
			assert.strictEqual(service.activeHarness.get(), SessionType.Local);
		});

		test('allows switching to external harness', () => {
			const service = createService();
			const emitter = new Emitter<void>();
			store.add(emitter);
			const externalDescriptor: IHarnessDescriptor = {
				id: 'test-ext',
				label: 'Test Extension',
				icon: ThemeIcon.fromId('extensions'),
				itemProvider: {
					onDidChange: emitter.event,
					provideChatSessionCustomizations: async (_sessionResource: URI, _token: CancellationToken) => [],
				},
			};
			const activeSessionResource = URI.parse('test-ext://session');

			store.add(service.registerExternalHarness(externalDescriptor));
			store.add(service.bindSession(activeSessionResource));
			assert.strictEqual(service.activeHarness.get(), 'test-ext');

			const activeDescriptor = service.getActiveDescriptor();
			assert.strictEqual(activeDescriptor.id, 'test-ext');
			assert.strictEqual(activeDescriptor.label, 'Test Extension');
			assert.ok(activeDescriptor.itemProvider);
		});

		test('external harness provides storage filter', () => {
			const service = createService();
			const emitter = new Emitter<void>();
			store.add(emitter);
			const externalDescriptor: IHarnessDescriptor = {
				id: 'test-ext',
				label: 'Test Extension',
				icon: ThemeIcon.fromId('extensions'),
				itemProvider: {
					onDidChange: emitter.event,
					provideChatSessionCustomizations: async (_sessionResource: URI, _token: CancellationToken) => [],
				},
			};
			const activeSessionResource = URI.parse('test-ext://session');

			store.add(service.registerExternalHarness(externalDescriptor));
			store.add(service.bindSession(activeSessionResource));
		});

		test('external harness item provider returns items', async () => {
			const service = createService();
			const emitter = new Emitter<void>();
			store.add(emitter);
			const testItems = [
				{ uri: URI.parse('file:///workspace/.claude/SKILL.md'), type: 'skill', name: 'Test Skill', description: 'A test skill', source: 'local', extensionId: undefined, pluginUri: undefined, userInvocable: undefined } satisfies ICustomizationItem,
			];

			const itemProvider: ICustomizationItemProvider = {
				onDidChange: emitter.event,
				provideChatSessionCustomizations: async () => testItems,
			};

			const externalDescriptor: IHarnessDescriptor = {
				id: 'test-ext',
				label: 'Test Extension',
				icon: ThemeIcon.fromId('extensions'),
				itemProvider,
			};
			const activeSessionResource = URI.parse('test-ext://session');

			const testSessionResource = URI.parse('test-ext://session');

			store.add(service.registerExternalHarness(externalDescriptor));
			store.add(service.bindSession(activeSessionResource));

			const items = await service.getActiveDescriptor().itemProvider!.provideChatSessionCustomizations(testSessionResource, CancellationToken.None);
			assert.strictEqual(items?.length, 1);
			assert.strictEqual(items![0].name, 'Test Skill');
			assert.strictEqual(items![0].type, 'skill');
		});

		test('external harness with same id as static harness replaces it', () => {
			const staticDescriptor: IHarnessDescriptor = {
				id: 'cli',
				label: 'Copilot CLI (static)',
				icon: ThemeIcon.fromId('extensions'),
			};
			const service = createService(
				createVSCodeHarnessDescriptor(),
				staticDescriptor,
			);
			assert.strictEqual(service.availableHarnesses.get().length, 2);

			const emitter = new Emitter<void>();
			store.add(emitter);
			const externalDescriptor: IHarnessDescriptor = {
				id: 'cli',
				label: 'Copilot CLI (from API)',
				icon: ThemeIcon.fromId('extensions'),
				itemProvider: {
					onDidChange: emitter.event,
					provideChatSessionCustomizations: async (_sessionResource: URI, _token: CancellationToken) => [],
				},
			};

			const reg = service.registerExternalHarness(externalDescriptor);
			store.add(reg);

			// Should still be 2, not 3 — the external shadows the static
			assert.strictEqual(service.availableHarnesses.get().length, 2);
			const cliHarness = service.availableHarnesses.get().find(h => h.id === 'cli')!;
			assert.strictEqual(cliHarness.label, 'Copilot CLI (from API)');
		});

		test('static harness reappears when shadowing external harness is disposed', () => {
			const staticDescriptor: IHarnessDescriptor = {
				id: 'cli',
				label: 'Copilot CLI (static)',
				icon: ThemeIcon.fromId('extensions'),
			};
			const service = createService(
				createVSCodeHarnessDescriptor(),
				staticDescriptor,
			);

			const emitter = new Emitter<void>();
			store.add(emitter);
			const externalDescriptor: IHarnessDescriptor = {
				id: 'cli',
				label: 'Copilot CLI (from API)',
				icon: ThemeIcon.fromId('extensions'),
				itemProvider: {
					onDidChange: emitter.event,
					provideChatSessionCustomizations: async (_sessionResource: URI, _token: CancellationToken) => [],
				},
			};

			const reg = service.registerExternalHarness(externalDescriptor);
			reg.dispose();

			// Static harness should be back
			assert.strictEqual(service.availableHarnesses.get().length, 2);
			const cliHarness = service.availableHarnesses.get().find(h => h.id === 'cli')!;
			assert.strictEqual(cliHarness.label, 'Copilot CLI (static)');
		});

		test('active harness stays when shadowing external harness is disposed (static restored)', () => {
			const staticDescriptor: IHarnessDescriptor = {
				id: 'cli',
				label: 'Copilot CLI (static)',
				icon: ThemeIcon.fromId('extensions'),
			};
			const service = createService(
				createVSCodeHarnessDescriptor(),
				staticDescriptor,
			);

			const emitter = new Emitter<void>();
			store.add(emitter);
			const externalDescriptor: IHarnessDescriptor = {
				id: 'cli',
				label: 'Copilot CLI (from API)',
				icon: ThemeIcon.fromId('extensions'),
				itemProvider: {
					onDidChange: emitter.event,
					provideChatSessionCustomizations: async (_sessionResource: URI, _token: CancellationToken) => [],
				},
			};
			const sessionResource = URI.parse('cli://session');

			const reg = service.registerExternalHarness(externalDescriptor);
			store.add(service.bindSession(sessionResource));
			assert.strictEqual(service.activeHarness.get(), 'cli');

			reg.dispose();

			// Active stays on 'cli' because the static harness with the same id is restored
			assert.strictEqual(service.activeHarness.get(), 'cli');
		});
	});

	suite('activeOperations', () => {

		test('binds the active harness operations to the active session while observed', () => {
			const events: string[] = [];
			const harness = (id: string): IHarnessDescriptor => ({
				id,
				label: id,
				icon: ThemeIcon.fromId('extensions'),
				operations: {
					id,
					acquire: sessionResource => {
						events.push(`acquire ${sessionResource.toString()}`);
						return { object: upcastPartial<ICustomizationHarnessOperations>({ sessionResource }), dispose: () => events.push(`release ${sessionResource.toString()}`) };
					},
				},
			});
			const service = createService();
			store.add(service.registerExternalHarness(harness(testSessionType1)));
			const observer = store.add(autorun(reader => events.push(`active ${service.activeOperations.read(reader)?.sessionResource.toString() ?? 'none'}`)));

			store.add(service.bindSession(testSessionResource1));
			const otherRegistration = store.add(service.registerExternalHarness(harness('other')));
			store.add(service.bindSession(URI.parse('test-session-type1://session3')));
			store.add(service.bindSession(URI.parse('other://session4')));
			otherRegistration.dispose();
			store.add(service.bindSession(testSessionResource1));
			observer.dispose();

			assert.deepStrictEqual(events, [
				'active none',
				'acquire test-session-type1://session1',
				'active test-session-type1://session1',
				'release test-session-type1://session1',
				'acquire test-session-type1://session3',
				'active test-session-type1://session3',
				'release test-session-type1://session3',
				'acquire other://session4',
				'active other://session4',
				'release other://session4',
				'active none',
				'acquire test-session-type1://session1',
				'active test-session-type1://session1',
				'release test-session-type1://session1',
			]);
		});
	});

	suite('getSlashCommands', () => {
		function createSlashCommandService(uri: URI, promptsService: IPromptsService, argumentHint?: string): CustomizationHarnessServiceBase {
			const testSessionType = 'test-session-type';
			const emitter = new Emitter<void>();
			store.add(emitter);
			const service = new CustomizationHarnessServiceBase([{
				id: testSessionType,
				label: 'Test Extension',
				icon: ThemeIcon.fromId('extensions'),
				itemProvider: {
					onDidChange: emitter.event,
					provideChatSessionCustomizations: async () => [
						{ uri, type: PromptsType.skill, source: 'local', name: 'init', argumentHint, enabled: true, extensionId: undefined, pluginUri: undefined, userInvocable: undefined },
					],
				},
			}], testSessionType, promptsService);
			store.add(service);
			return service;
		}

		test('uses the active harness provider for prompt and skill items', async () => {


			const testSessionType = 'test-session-type';
			const testSessionResource = URI.parse('test-session-type://session');

			const emitter = new Emitter<void>();
			store.add(emitter);
			const service = createService({
				id: testSessionType,
				label: 'Test Extension',
				icon: ThemeIcon.fromId('extensions'),
				itemProvider: {
					onDidChange: emitter.event,
					provideChatSessionCustomizations: async (_sessionResource: URI, _token: CancellationToken) => [
						{ uri: URI.parse('file:///workspace/.test/prompts/fix.prompt.md'), type: PromptsType.prompt, source: 'local', name: 'fix', description: 'Fix something', extensionId: undefined, pluginUri: undefined, userInvocable: undefined },
						{ uri: URI.parse('file:///workspace/.test/skills/lint/SKILL.md'), type: PromptsType.skill, source: 'local', name: 'lint', description: 'Lint skill', extensionId: undefined, pluginUri: undefined, userInvocable: undefined },
						{ uri: URI.parse('file:///workspace/.test/instructions/rule.instructions.md'), type: PromptsType.instructions, source: 'local', name: 'rule', description: 'Ignore me', extensionId: undefined, pluginUri: undefined, userInvocable: undefined },
						{ uri: URI.parse('file:///workspace/.test/skills/disabled/SKILL.md'), type: PromptsType.skill, source: 'local', name: 'disabled', enabled: false, extensionId: undefined, pluginUri: undefined, userInvocable: undefined },
					],
				},
			});

			const commands = await service.getSlashCommands(testSessionResource, CancellationToken.None);
			assert.deepStrictEqual(commands.map(command => ({ name: command.name, type: command.type })), [
				{ name: 'fix', type: PromptsType.prompt },
				{ name: 'lint', type: PromptsType.skill },
			]);
		});

		test('uses plugin label for plugin-scoped commands when provider plugin URI is a pinned SHA path', async () => {
			const testSessionType = 'test-session-type';
			const testSessionResource = URI.parse('test-session-type://session');
			const pluginUri = URI.parse('file:///cache/agentPlugins/github/datadog/sha_b003fcad48c3a935ffe04b6218f5cf58fe2b6760');

			const emitter = new Emitter<void>();
			store.add(emitter);
			const service = createService({
				id: testSessionType,
				label: 'Test Extension',
				icon: ThemeIcon.fromId('extensions'),
				itemProvider: {
					onDidChange: emitter.event,
					provideChatSessionCustomizations: async (_sessionResource: URI, _token: CancellationToken) => [
						{ uri: URI.joinPath(pluginUri, 'skills', 'ddsetup', 'SKILL.md'), type: PromptsType.skill, source: 'plugin', name: 'ddsetup', description: 'Set up Datadog', extensionId: undefined, pluginUri, pluginLabel: 'datadog', userInvocable: undefined },
					],
				},
			});

			const commands = await service.getSlashCommands(testSessionResource, CancellationToken.None);
			assert.deepStrictEqual(commands.map(command => ({ name: command.name, description: command.description, type: command.type })), [
				{ name: 'datadog:ddsetup', description: 'Set up Datadog', type: PromptsType.skill },
			]);
		});

		test('falls back to promptsService when the active harness has no provider', async () => {

			const testSessionType = 'test-session-type';
			const testSessionResource = URI.parse('test-session-type://session');
			const otherSessionResource = URI.parse('other-session-type://session');
			const promptsService = new class extends MockPromptsService {
				override async getPromptSlashCommands() {
					return [
						{ uri: URI.parse('file:///workspace/.github/prompts/explain.prompt.md'), name: 'explain', type: PromptsType.prompt, storage: PromptsStorage.local, userInvocable: false, sessionTypes: [testSessionType] },
						{ uri: URI.parse('file:///workspace/.github/skills/review/SKILL.md'), name: 'review', type: PromptsType.skill, storage: PromptsStorage.user, userInvocable: true },
					];
				}
				override isValidSlashCommandName() { return true; }
			};
			const service = new CustomizationHarnessServiceBase([createVSCodeHarnessDescriptor()], SessionType.Local, promptsService);
			store.add(service);
			{
				const commands = await service.getSlashCommands(testSessionResource, CancellationToken.None);
				assert.deepStrictEqual(commands.map(command => ({ name: command.name, type: command.type, userInvocable: command.userInvocable, sessionTypes: command.sessionTypes })), [
					{ name: 'explain', type: PromptsType.prompt, userInvocable: false, sessionTypes: [testSessionType] },
					{ name: 'review', type: PromptsType.skill, userInvocable: true, sessionTypes: undefined },
				]);
			}
			{
				const commands = await service.getSlashCommands(otherSessionResource, CancellationToken.None);
				assert.deepStrictEqual(commands.map(command => ({ name: command.name, type: command.type, userInvocable: command.userInvocable, sessionTypes: command.sessionTypes })), [
					{ name: 'review', type: PromptsType.skill, userInvocable: true, sessionTypes: undefined },
				]);
			}
		});

		test('preserves argumentHint when resolving built-in or provider-backed slash commands', async () => {
			const promptsService = new MockPromptsService();
			const builtInUri = URI.from({ scheme: AGENT_BUILTIN_CUSTOMIZATION_SCHEME, path: '/skill/init' });
			const service = createSlashCommandService(toAgentHostUri(builtInUri, 'remote'), promptsService, 'Describe a task');

			const command = await service.resolvePromptSlashCommand('init', URI.parse('test-session-type://session'), CancellationToken.None);

			assert.strictEqual(command?.name, 'init');
			assert.strictEqual(command?.argumentHint, 'Describe a task');
		});

		test('resolves file-backed argumentHint with header precedence and provider fallback', async () => {
			const fileUri = URI.file('/workspace/.test/skills/init/SKILL.md');

			// Case 1: header-only hint
			{
				const promptsService = new class extends MockPromptsService {
					override async parseNew(): Promise<any> {
						return { uri: fileUri, header: { argumentHint: 'Header hint' } };
					}
				};
				const service = createSlashCommandService(fileUri, promptsService, undefined);
				const command = await service.resolvePromptSlashCommand('init', URI.parse('test-session-type://session'), CancellationToken.None);
				assert.strictEqual(command?.argumentHint, 'Header hint');
			}

			// Case 2: header precedence over provider hint
			{
				const promptsService = new class extends MockPromptsService {
					override async parseNew(): Promise<any> {
						return { uri: fileUri, header: { argumentHint: 'Header hint' } };
					}
				};
				const service = createSlashCommandService(fileUri, promptsService, 'Provider hint');
				const command = await service.resolvePromptSlashCommand('init', URI.parse('test-session-type://session'), CancellationToken.None);
				assert.strictEqual(command?.argumentHint, 'Header hint');
			}

			// Case 3: provider fallback when header has no hint
			{
				const promptsService = new class extends MockPromptsService {
					override async parseNew(): Promise<any> {
						return { uri: fileUri, header: {} };
					}
				};
				const service = createSlashCommandService(fileUri, promptsService, 'Provider hint');
				const command = await service.resolvePromptSlashCommand('init', URI.parse('test-session-type://session'), CancellationToken.None);
				assert.strictEqual(command?.argumentHint, 'Provider hint');
			}
		});

		test('resolves a wrapped synthetic built-in without reading prompt content', async () => {
			let parseCalls = 0;
			const promptsService = new class extends MockPromptsService {
				override async parseNew(uri: URI, token: CancellationToken) {
					parseCalls++;
					return super.parseNew(uri, token);
				}
			};
			const builtInUri = URI.from({ scheme: AGENT_BUILTIN_CUSTOMIZATION_SCHEME, path: '/skill/init' });
			const service = createSlashCommandService(toAgentHostUri(builtInUri, 'remote'), promptsService);

			const command = await service.resolvePromptSlashCommand('init', URI.parse('test-session-type://session'), CancellationToken.None);

			assert.deepStrictEqual({
				name: command?.name,
				parsedPromptFile: command?.parsedPromptFile,
				parseCalls,
			}, {
				name: 'init',
				parsedPromptFile: undefined,
				parseCalls: 0,
			});
		});

		test('propagates cancellation while resolving file-backed command content', async () => {
			const promptsService = new class extends MockPromptsService {
				override async parseNew(): Promise<never> {
					throw new CancellationError();
				}
			};
			const service = createSlashCommandService(URI.file('/workspace/.test/skills/init/SKILL.md'), promptsService);

			await assert.rejects(
				service.resolvePromptSlashCommand('init', URI.parse('test-session-type://session'), CancellationToken.None),
				error => error instanceof CancellationError
			);
		});
	});

	suite('getCustomAgents', () => {
		const createAgent = (name: string, path: string, sessionTypes: readonly string[] | undefined, enabled: boolean): ICustomAgent => {
			const uri = URI.parse(path);
			return {
				id: uri.toString(),
				uri,
				name,
				target: Target.GitHubCopilot,
				visibility: { userInvocable: true, agentInvocable: true },
				agentInstructions: { content: '', toolReferences: [] },
				source: { storage: PromptsStorage.local },
				sessionTypes,
				enabled,
			};
		};

		test('falls back to promptsService and filters by session type', async () => {
			const promptsService = new MockPromptsService();
			promptsService.setCustomModes([
				createAgent('matching', 'file:///workspace/.github/agents/matching.agent.md', [testSessionType1], true),
				createAgent('global', 'file:///workspace/.github/agents/global.agent.md', undefined, true),
				createAgent('other', 'file:///workspace/.github/agents/other.agent.md', ['other-session'], true),
			]);
			const service = new CustomizationHarnessServiceBase([createVSCodeHarnessDescriptor()], SessionType.Local, promptsService);
			store.add(service);

			const agents = await service.getCustomAgents(testSessionResource1, CancellationToken.None);
			assert.deepStrictEqual(agents.map(agent => agent.name), ['matching', 'global']);
		});

		test('uses provider item URIs to scope resolved custom agents', async () => {

			const promptsService = new MockPromptsService();
			promptsService.setCustomModes([
				createAgent('selected', 'file:///workspace/.test/agents/selected.agent.md', undefined, true),
				createAgent('not-selected', 'file:///workspace/.test/agents/not-selected.agent.md', undefined, false),
			]);

			const emitter = new Emitter<void>();
			store.add(emitter);
			const service = new CustomizationHarnessServiceBase([{
				id: testSessionType1,
				label: 'Test Extension',
				icon: ThemeIcon.fromId('extensions'),
				itemProvider: {
					onDidChange: emitter.event,
					provideChatSessionCustomizations: async (_sessionResource: URI, _token: CancellationToken) => [
						{ uri: URI.parse('file:///workspace/.test/agents/enabled.agent.md'), type: PromptsType.agent, source: 'local', name: 'enabled', enabled: true, extensionId: undefined, pluginUri: undefined, userInvocable: undefined },
						{ uri: URI.parse('file:///workspace/.test/agents/disabled.agent.md'), type: PromptsType.agent, source: 'local', name: 'disabled', enabled: false, extensionId: undefined, pluginUri: undefined, userInvocable: undefined },
					],
				},
			}], testSessionType1, promptsService);
			store.add(service);
			{
				const agents = (await service.getCustomAgents(testSessionResource1, CancellationToken.None));
				assert.deepStrictEqual(agents.map(agent => [agent.name, agent.enabled]), [['enabled', true], ['disabled', false]]);
			}
			{
				const agents = (await service.getCustomAgents(testSessionResource2, CancellationToken.None));
				assert.deepStrictEqual(agents.map(agent => [agent.name, agent.enabled]), [['selected', true], ['not-selected', false]]);
			}
		});
	});

});
