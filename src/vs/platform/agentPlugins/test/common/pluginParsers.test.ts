/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../base/common/network.js';
import { OperatingSystem } from '../../../../base/common/platform.js';
import { URI } from '../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { FileService } from '../../../files/common/fileService.js';
import { FileSystemProviderCapabilities } from '../../../files/common/files.js';
import { InMemoryFileSystemProvider } from '../../../files/common/inMemoryFilesystemProvider.js';
import { createInMemoryFileService } from '../../../files/test/common/inMemoryFileService.js';
import { NullLogService } from '../../../log/common/log.js';
import { McpServerType } from '../../../mcp/common/mcpPlatformTypes.js';
import { CustomizationType, McpServerStatus, type McpServerCustomization } from '../../../agentHost/common/state/protocol/state.js';
import { DEFAULT_MCP_APP } from '../../../agentHost/common/state/protocol/mcpAppDefaults.js';
import { customizationId } from '../../../agentHost/common/state/sessionState.js';

function stubMcpCustomization(): McpServerCustomization {
	return { type: CustomizationType.McpServer, id: 'stub', uri: 'file:///plugin', name: 'test', state: { kind: McpServerStatus.Starting } };
}
import {
	IParsedHookCommand,
	makeMcpServerCustomization,
	parseComponentPathConfig,
	parseHooksJson,
	resolveComponentDirs,
	normalizeMcpServerConfiguration,
	shellQuotePluginRootInCommand,
	interpolateHookPluginRoot,
	interpolateMcpPluginRoot,
	parseMcpServerDefinitionMap,
	type IPluginFormatConfig,
	convertBareEnvVarsToVsCodeSyntax,
	toParsedAgent,
	toParsedSkill,
	parsePlugin,
	readAgentComponents,
	readSkills,
	PluginFormat,
} from '../../common/pluginParsers.js';
import { AGENT_PLUGIN_MCP_SCHEMA, AGENT_PLUGIN_SCHEMA } from '../../common/agentPluginParser.js';

suite('pluginParsers', () => {

	ensureNoDisposablesAreLeakedInTestSuite();

	// ---- parseComponentPathConfig ---------------------------------------

	suite('parseComponentPathConfig', () => {

		test('returns empty config for undefined', () => {
			const result = parseComponentPathConfig(undefined);
			assert.deepStrictEqual(result, { paths: [], exclusive: false });
		});

		test('returns empty config for null', () => {
			const result = parseComponentPathConfig(null);
			assert.deepStrictEqual(result, { paths: [], exclusive: false });
		});

		test('parses a string to single-element paths', () => {
			const result = parseComponentPathConfig('custom/skills');
			assert.deepStrictEqual(result, { paths: ['custom/skills'], exclusive: false });
		});

		test('trims whitespace from string', () => {
			const result = parseComponentPathConfig('  spaced  ');
			assert.deepStrictEqual(result, { paths: ['spaced'], exclusive: false });
		});

		test('returns empty for blank string', () => {
			const result = parseComponentPathConfig('   ');
			assert.deepStrictEqual(result, { paths: [], exclusive: false });
		});

		test('parses a string array', () => {
			const result = parseComponentPathConfig(['a', 'b', 'c']);
			assert.deepStrictEqual(result, { paths: ['a', 'b', 'c'], exclusive: false });
		});

		test('filters non-string entries from arrays', () => {
			const result = parseComponentPathConfig(['valid', 42, null, 'ok']);
			assert.deepStrictEqual(result, { paths: ['valid', 'ok'], exclusive: false });
		});

		test('parses object with paths and exclusive', () => {
			const result = parseComponentPathConfig({ paths: ['x', 'y'], exclusive: true });
			assert.deepStrictEqual(result, { paths: ['x', 'y'], exclusive: true });
		});

		test('object without exclusive defaults to false', () => {
			const result = parseComponentPathConfig({ paths: ['z'] });
			assert.deepStrictEqual(result, { paths: ['z'], exclusive: false });
		});

		test('returns empty for unrecognized types', () => {
			const result = parseComponentPathConfig(42);
			assert.deepStrictEqual(result, { paths: [], exclusive: false });
		});
	});

	// ---- resolveComponentDirs -------------------------------------------

	suite('resolveComponentDirs', () => {

		const pluginUri = URI.file('/workspace/.plugin-root');

		test('includes default directory when not exclusive', () => {
			const dirs = resolveComponentDirs(pluginUri, 'skills', { paths: [], exclusive: false });
			assert.strictEqual(dirs.length, 1);
			assert.ok(dirs[0].path.endsWith('/skills'));
		});

		test('excludes default directory when exclusive', () => {
			const dirs = resolveComponentDirs(pluginUri, 'skills', { paths: ['custom'], exclusive: true });
			assert.ok(!dirs.some(d => d.path.endsWith('/skills')));
			assert.ok(dirs.some(d => d.path.endsWith('/custom')));
		});

		test('resolves relative paths from plugin root', () => {
			const dirs = resolveComponentDirs(pluginUri, 'skills', { paths: ['other/skills'], exclusive: false });
			assert.strictEqual(dirs.length, 2);
			assert.ok(dirs[1].path.endsWith('/other/skills'));
		});

		test('rejects paths that escape plugin root', () => {
			const dirs = resolveComponentDirs(pluginUri, 'skills', { paths: ['../../outside'], exclusive: false });
			// Should only have the default dir, the traversal path is rejected
			assert.strictEqual(dirs.length, 1);
		});

		test('allows paths that escape plugin root but stay within boundaryUri', () => {
			const boundaryUri = URI.file('/workspace');
			const dirs = resolveComponentDirs(pluginUri, 'skills', { paths: ['../shared-skills'], exclusive: false }, boundaryUri);
			assert.strictEqual(dirs.length, 2);
			assert.ok(dirs[1].path.endsWith('/shared-skills'));
		});

		test('rejects paths that escape boundaryUri', () => {
			const boundaryUri = URI.file('/workspace');
			const dirs = resolveComponentDirs(pluginUri, 'skills', { paths: ['../../outside'], exclusive: false }, boundaryUri);
			assert.strictEqual(dirs.length, 1);
		});

		test('falls back to pluginUri when boundaryUri is not an ancestor of pluginUri', () => {
			const boundaryUri = URI.file('/unrelated/directory');
			const dirs = resolveComponentDirs(pluginUri, 'skills', { paths: ['custom'], exclusive: false }, boundaryUri);
			assert.strictEqual(dirs.length, 2);
			assert.ok(dirs[1].path.endsWith('/custom'));
		});
	});

	// ---- normalizeMcpServerConfiguration --------------------------------

	suite('normalizeMcpServerConfiguration', () => {

		test('returns undefined for non-object input', () => {
			assert.strictEqual(normalizeMcpServerConfiguration(null), undefined);
			assert.strictEqual(normalizeMcpServerConfiguration('string'), undefined);
			assert.strictEqual(normalizeMcpServerConfiguration(42), undefined);
		});

		test('parses local server with command', () => {
			const result = normalizeMcpServerConfiguration({
				type: 'stdio',
				command: 'node',
				args: ['server.js'],
				env: { KEY: 'value' },
				cwd: '/workspace',
			});
			assert.ok(result);
			assert.strictEqual(result!.type, McpServerType.LOCAL);
			assert.strictEqual((result as { command: string }).command, 'node');
		});

		test('infers local type from command without explicit type', () => {
			const result = normalizeMcpServerConfiguration({ command: 'python' });
			assert.ok(result);
			assert.strictEqual(result!.type, McpServerType.LOCAL);
		});

		test('parses remote server with url', () => {
			const result = normalizeMcpServerConfiguration({
				type: 'sse',
				url: 'https://example.com',
				headers: { 'X-Key': 'val' },
			});
			assert.deepStrictEqual(result, {
				type: McpServerType.REMOTE,
				transport: 'sse',
				url: 'https://example.com',
				headers: { 'X-Key': 'val' },
				dev: undefined,
			});
		});

		test('preserves canonical SSE transport', () => {
			assert.deepStrictEqual(normalizeMcpServerConfiguration({
				type: 'http',
				transport: 'sse',
				url: 'https://example.com/sse',
			}), {
				type: McpServerType.REMOTE,
				transport: 'sse',
				url: 'https://example.com/sse',
				headers: undefined,
				dev: undefined,
			});
		});

		test('preserves VS Code OAuth client configuration', () => {
			assert.deepStrictEqual(normalizeMcpServerConfiguration({
				type: 'http',
				url: 'https://mcp.slack.com/mcp',
				oauth: { clientId: 'vscode-client-id' },
			}), {
				type: McpServerType.REMOTE,
				url: 'https://mcp.slack.com/mcp',
				headers: undefined,
				oauth: { clientId: 'vscode-client-id' },
				dev: undefined,
			});
		});

		test('normalizes Copilot SDK OAuth client configuration', () => {
			assert.deepStrictEqual(normalizeMcpServerConfiguration({
				type: 'http',
				url: 'https://mcp.slack.com/mcp',
				oauthClientId: 'sdk-client-id',
			}), {
				type: McpServerType.REMOTE,
				url: 'https://mcp.slack.com/mcp',
				headers: undefined,
				oauth: { clientId: 'sdk-client-id' },
				dev: undefined,
			});
		});

		test('infers remote type from url without explicit type', () => {
			const result = normalizeMcpServerConfiguration({ url: 'https://example.com' });
			assert.ok(result);
			assert.strictEqual(result!.type, McpServerType.REMOTE);
		});

		test('rejects ws type', () => {
			const result = normalizeMcpServerConfiguration({ type: 'ws', url: 'ws://localhost:3000' });
			assert.strictEqual(result, undefined);
		});

		test('rejects local type without command', () => {
			const result = normalizeMcpServerConfiguration({ type: 'stdio' });
			assert.strictEqual(result, undefined);
		});

		test('filters non-string args', () => {
			const result = normalizeMcpServerConfiguration({
				command: 'test',
				args: ['valid', 42, null, 'also-valid'],
			});
			assert.ok(result);
			const args = (result as { args?: string[] }).args;
			assert.deepStrictEqual(args, ['valid', 'also-valid']);
		});
	});

	// ---- shellQuotePluginRootInCommand -----------------------------------

	suite('shellQuotePluginRootInCommand', () => {

		test('replaces token with path when no special chars', () => {
			const result = shellQuotePluginRootInCommand(
				'cd ${PLUGIN_ROOT} && run',
				'/simple/path',
				'${PLUGIN_ROOT}'
			);
			assert.strictEqual(result, 'cd /simple/path && run');
		});

		test('quotes path with spaces', () => {
			const result = shellQuotePluginRootInCommand(
				'cd ${PLUGIN_ROOT} && run',
				'/path with spaces',
				'${PLUGIN_ROOT}'
			);
			assert.strictEqual(result, 'cd \'/path with spaces\' && run');
		});

		test('returns unchanged when token not present', () => {
			const result = shellQuotePluginRootInCommand('echo hello', '/path', '${PLUGIN_ROOT}');
			assert.strictEqual(result, 'echo hello');
		});

		test('handles already-quoted token', () => {
			const result = shellQuotePluginRootInCommand(
				'"${PLUGIN_ROOT}/script.sh"',
				'/path with spaces',
				'${PLUGIN_ROOT}'
			);
			assert.strictEqual(result, '\'/path with spaces/script.sh\'');
		});

		test('preserves expansion characters as literal path content', () => {
			const result = shellQuotePluginRootInCommand(
				'printf %s ${PLUGIN_ROOT}/script.sh',
				'/path/$HOME/`example`',
				'${PLUGIN_ROOT}'
			);
			assert.strictEqual(result, 'printf %s \'/path/$HOME/`example`/script.sh\'');
		});
	});

	suite('interpolateMcpPluginRoot', () => {

		test('replaces tokens and sets env vars without pairing array entries', () => {
			const defaultCwd = URI.file('/plugin');
			const result = interpolateMcpPluginRoot({
				name: 'test',
				uri: URI.file('/plugin/.mcp.json'),
				defaultCwd,
				configuration: {
					type: McpServerType.LOCAL,
					command: '${PLUGIN_ROOT}/bin/server',
					args: ['--data', '${CLAUDE_PLUGIN_ROOT}/data'],
				},
				customization: stubMcpCustomization(),
			}, '/plugin', ['${PLUGIN_ROOT}', '${CLAUDE_PLUGIN_ROOT}'], ['PLUGIN_ROOT']);

			assert.deepStrictEqual(result.configuration, {
				type: McpServerType.LOCAL,
				command: '/plugin/bin/server',
				args: ['--data', '/plugin/data'],
				env: { PLUGIN_ROOT: '/plugin' },
			});
			assert.strictEqual(result.defaultCwd, defaultCwd);
		});
	});

	// ---- convertBareEnvVarsToVsCodeSyntax -------------------------------

	suite('convertBareEnvVarsToVsCodeSyntax', () => {

		test('converts bare env vars to VS Code syntax', () => {
			const def = {
				name: 'test',
				uri: URI.file('/plugin'),
				configuration: {
					type: McpServerType.LOCAL as const,
					command: '${MY_TOOL}',
					args: ['--key=${API_KEY}'],
				},
				customization: stubMcpCustomization(),
			};
			const result = convertBareEnvVarsToVsCodeSyntax(def);
			assert.strictEqual((result.configuration as { command: string }).command, '${env:MY_TOOL}');
			assert.deepStrictEqual((result.configuration as unknown as { args: string[] }).args, ['--key=${env:API_KEY}']);
		});

		test('does not convert already-qualified vars', () => {
			const def = {
				name: 'test',
				uri: URI.file('/plugin'),
				configuration: {
					type: McpServerType.LOCAL as const,
					command: '${env:ALREADY_QUALIFIED}',
				},
				customization: stubMcpCustomization(),
			};
			const result = convertBareEnvVarsToVsCodeSyntax(def);
			assert.strictEqual((result.configuration as { command: string }).command, '${env:ALREADY_QUALIFIED}');
		});

		test('ignores lowercase vars', () => {
			const def = {
				name: 'test',
				uri: URI.file('/plugin'),
				configuration: {
					type: McpServerType.LOCAL as const,
					command: '${lowercase}',
				},
				customization: stubMcpCustomization(),
			};
			const result = convertBareEnvVarsToVsCodeSyntax(def);
			assert.strictEqual((result.configuration as { command: string }).command, '${lowercase}');
		});
	});

	suite('readAgentComponents', () => {
		const store = new DisposableStore();
		let fileService: FileService;

		setup(() => {
			fileService = createInMemoryFileService(store, Schemas.inMemory);
		});
		teardown(() => store.clear());

		test('publishes ordered model and reasoning preferences without reading agent files in the client', async () => {
			const uri = URI.from({ scheme: Schemas.inMemory, path: '/plugin/review.agent.md' });
			await fileService.writeFile(uri, VSBuffer.fromString('---\nname: Review\nmodel: [missing, sonnet]\nmodel-policy: required\nreasoning-effort: low\nvscode:\n  welcome-message: |\n    Hello reviewer\n---\nReview.'));
			const agents = await readAgentComponents([uri], fileService);
			const customization = toParsedAgent(agents[0]).customization;
			assert.deepStrictEqual({ model: customization.model, meta: customization._meta }, {
				model: 'missing', meta: { 'vscode.models': ['missing', 'sonnet'], 'vscode.reasoningEffort': 'low', 'vscode.modelPolicy': 'required', 'vscode.welcomeMessage': 'Hello reviewer\n' },
			});
		});

		for (const sameFilename of [true, false]) {
			test(`deduplicates ${sameFilename ? 'file-derived' : 'authored'} names unless the caller opts out`, async () => {
				const root = URI.from({ scheme: Schemas.inMemory, path: '/plugin' });
				const resources = ['first', 'second'].map(name => URI.joinPath(root, name, sameFilename ? 'reviewer.agent.md' : `${name}.agent.md`));
				await Promise.all(resources.map(resource => fileService.writeFile(resource, VSBuffer.fromString(sameFilename ? 'Review code.' : '---\nname: Reviewer\n---\nReview code.'))));
				const defaults = await readAgentComponents(resources, fileService);
				const allAgents = await readAgentComponents([...resources, resources[0]], fileService, { deduplicateByName: false });
				assert.deepStrictEqual({
					defaultNames: defaults.map(agent => agent.name),
					allAgents: allAgents.map(agent => ({ name: agent.name, uri: agent.uri.toString() })),
				}, {
					defaultNames: [sameFilename ? 'reviewer' : 'Reviewer'],
					allAgents: resources.map(resource => ({ name: sameFilename ? 'reviewer' : 'Reviewer', uri: resource.toString() })),
				});
			});
		}
	});

	suite('readSkills', () => {
		const store = new DisposableStore();
		let fileService: FileService;

		setup(() => {
			fileService = createInMemoryFileService(store, Schemas.inMemory);
		});
		teardown(() => store.clear());

		test('deduplicates skill names unless the caller opts out', async () => {
			const root = URI.from({ scheme: Schemas.inMemory, path: '/plugin' });
			const directory = URI.joinPath(root, 'skills');
			const firstSkill = URI.joinPath(directory, 'first', 'SKILL.md');
			const lastSkill = URI.joinPath(directory, 'last', 'SKILL.md');
			await Promise.all([firstSkill, lastSkill].map(resource => fileService.writeFile(resource, VSBuffer.fromString('---\nname: shared\n---\nA skill.'))));

			const defaultSkills = await readSkills(root, [directory], fileService, { childDirectoriesOnly: true });
			const allSkills = await readSkills(root, [directory], fileService, { childDirectoriesOnly: true, deduplicateByName: false });

			assert.deepStrictEqual({
				defaultNames: defaultSkills.map(skill => skill.name),
				allUris: allSkills.map(skill => skill.uri.toString()).sort(),
			}, {
				defaultNames: ['shared'],
				allUris: [firstSkill.toString(), lastSkill.toString()],
			});
		});

		test('reads the argument-hint frontmatter and omits blank hints', async () => {
			const root = URI.from({ scheme: Schemas.inMemory, path: '/plugin' });
			const directory = URI.joinPath(root, 'skills');
			const hinted = URI.joinPath(directory, 'hinted', 'SKILL.md');
			const blank = URI.joinPath(directory, 'blank', 'SKILL.md');
			const plain = URI.joinPath(directory, 'plain', 'SKILL.md');
			await Promise.all([
				fileService.writeFile(hinted, VSBuffer.fromString('---\nname: hinted\nargument-hint: "  <problem> [offline]  "\n---\nA skill.')),
				fileService.writeFile(blank, VSBuffer.fromString('---\nname: blank\nargument-hint: "   "\n---\nA skill.')),
				fileService.writeFile(plain, VSBuffer.fromString('---\nname: plain\n---\nA skill.')),
			]);

			const skills = await readSkills(root, [directory], fileService, { childDirectoriesOnly: true });

			assert.deepStrictEqual(skills.map(skill => ({ name: skill.name, argumentHint: skill.argumentHint })), [
				{ name: 'blank', argumentHint: undefined },
				{ name: 'hinted', argumentHint: '<problem> [offline]' },
				{ name: 'plain', argumentHint: undefined },
			]);
		});
	});

	suite('IParsedHookCommand.isEquals', () => {

		test('returns true for structurally equivalent commands', () => {
			const left: IParsedHookCommand = {
				command: 'echo hi',
				windows: 'Write-Host hi',
				linux: 'echo hi',
				osx: 'echo hi',
				cwd: URI.file('/workspace'),
				env: { A: '1' },
				timeout: 10,
				sourceUri: URI.file('/workspace/.github/hooks.yml')
			};
			const right: IParsedHookCommand = {
				command: 'echo hi',
				windows: 'Write-Host hi',
				linux: 'echo hi',
				osx: 'echo hi',
				cwd: URI.file('/workspace'),
				env: { A: '1' },
				timeout: 10,
				sourceUri: URI.file('/workspace/.github/hooks.yml')
			};

			assert.strictEqual(IParsedHookCommand.isEquals(left, right), true);
		});

		test('returns false when any field differs', () => {
			const left: IParsedHookCommand = {
				command: 'echo hi',
				cwd: URI.file('/workspace'),
				env: { A: '1' },
				timeout: 10,
				sourceUri: URI.file('/workspace/.github/hooks.yml')
			};
			const right: IParsedHookCommand = {
				command: 'echo bye',
				cwd: URI.file('/workspace/other'),
				env: { A: '2' },
				timeout: 20,
				sourceUri: URI.file('/workspace/.github/other-hooks.yml')
			};

			assert.strictEqual(IParsedHookCommand.isEquals(left, right), false);
		});
	});

	suite('toParsedAgent / toParsedSkill', () => {

		test('toParsedAgent pairs the resource with an AgentCustomization', () => {
			const uri = URI.file('/home/.claude/agents/explore.md');
			const parsed = toParsedAgent({ uri, name: 'explore', description: 'Explore the codebase' });
			assert.deepStrictEqual(parsed, {
				uri,
				name: 'explore',
				description: 'Explore the codebase',
				customization: {
					type: CustomizationType.Agent,
					id: customizationId(uri.toString()),
					uri: uri.toString(),
					name: 'explore',
					description: 'Explore the codebase',
				},
			});
		});

		test('toParsedSkill pairs invocation metadata with a SkillCustomization', () => {
			const uri = URI.file('/home/.claude/skills/mapper/SKILL.md');
			const parsed = toParsedSkill({ uri, name: 'mapper', disableModelInvocation: true, disableUserInvocation: true });
			assert.deepStrictEqual(parsed, {
				uri,
				name: 'mapper',
				disableModelInvocation: true,
				disableUserInvocation: true,
				customization: {
					type: CustomizationType.Skill,
					id: customizationId(uri.toString()),
					uri: uri.toString(),
					name: 'mapper',
					disableModelInvocation: true,
					disableUserInvocation: true,
				},
			});
		});

		test('toParsedSkill carries the argument hint in the customization metadata', () => {
			const uri = URI.file('/home/.claude/skills/review/SKILL.md');
			const parsed = toParsedSkill({ uri, name: 'review', argumentHint: '<pr number>' });
			assert.deepStrictEqual(parsed.customization, {
				type: CustomizationType.Skill,
				id: customizationId(uri.toString()),
				uri: uri.toString(),
				name: 'review',
				_meta: { 'vscode.skill.argumentHint': '<pr number>' },
			});
		});
	});

	suite('makeMcpServerCustomization', () => {

		test('builds a Stopped server with DEFAULT_MCP_APP and a name-disambiguated id', () => {
			const uri = URI.file('/workspace/.mcp.json');
			const customization = makeMcpServerCustomization(uri, 'fs server');
			assert.deepStrictEqual(customization, {
				type: CustomizationType.McpServer,
				id: `${customizationId(uri.toString())}#mcp=${encodeURIComponent('fs server')}`,
				uri: uri.toString(),
				name: 'fs server',
				state: { kind: McpServerStatus.Stopped },
				mcpApp: DEFAULT_MCP_APP,
			});
		});

		suite('Agent Plugin', () => {
			const store = new DisposableStore();
			let fileService: FileService;

			setup(() => {
				fileService = createInMemoryFileService(store, Schemas.inMemory);
			});

			teardown(() => store.clear());

			async function write(path: string, contents: string): Promise<void> {
				await fileService.writeFile(URI.from({ scheme: Schemas.inMemory, path }), VSBuffer.fromString(contents));
			}

			async function parse(path = '/plugins/example') {
				const root = URI.from({ scheme: Schemas.inMemory, path });
				return parsePlugin(root, fileService, undefined, URI.from({ scheme: Schemas.inMemory, path: '/home' }), root);
			}

			test('recognizes the Agent Plugin schema and gives it precedence over legacy metadata', async () => {
				await write('/plugins/example/plugin.json', JSON.stringify({
					$schema: AGENT_PLUGIN_SCHEMA.replace('/1.0.0/', '/1.0.1/'),
					name: 'agent-plugin',
					description: 42,
					unknown: true,
					extensions: 'ignored',
				}));
				await write('/plugins/example/.plugin/plugin.json', JSON.stringify({ name: 'legacy-plugin', commands: './commands' }));
				await write('/plugins/example/commands/legacy.md', '# Legacy');
				await write('/plugins/example/skills/good/SKILL.md', '---\nname: good\ndescription: A valid skill\n---\nUse it.');
				await write('/plugins/example/SKILL.md', '---\nname: example\ndescription: Root fallback\n---');

				const plugin = await parse();
				assert.deepStrictEqual({
					format: plugin.format,
					skills: plugin.skills.map(skill => skill.name),
					agents: plugin.agents.length,
					hooks: plugin.hooks.length,
					instructions: plugin.instructions.length,
				}, {
					format: PluginFormat.AgentPlugin,
					skills: ['good'],
					agents: 0,
					hooks: 0,
					instructions: 0,
				});
			});

			test('reads Copilot components from the sanctioned extension directory by default', async () => {
				const pluginFsPath = URI.from({ scheme: Schemas.inMemory, path: '/plugins/example' }).fsPath;
				await write('/plugins/example/plugin.json', JSON.stringify({
					$schema: AGENT_PLUGIN_SCHEMA,
					name: 'example',
					extensions: {
						'com.example.client': {
							agents: { paths: ['agents'], exclusive: true },
						},
						'com.github.copilot': {},
					},
				}));
				await write('/plugins/example/com.github.copilot/agents/helper.agent.md', '---\nname: helper\ndescription: Helps\n---');
				await write('/plugins/example/com.github.copilot/rules/project.instructions.md', '---\nname: project-rule\ndescription: Project conventions\napplyTo: "**/*.ts"\nalwaysApply: false\n---');
				await write('/plugins/example/com.github.copilot/commands/review.prompt.md', 'Review the changes.');
				await write('/plugins/example/com.github.copilot/hooks/hooks.json', JSON.stringify({
					hooks: {
						PostToolUse: [{ hooks: [{ type: 'command', command: 'echo ${PLUGIN_ROOT}' }] }],
					},
				}));
				await write('/plugins/example/agents/legacy.md', '# Legacy agent');
				await write('/plugins/example/rules/legacy.instructions.md', '# Legacy rule');

				const plugin = await parse();
				assert.deepStrictEqual({
					agents: plugin.agents.map(agent => agent.name),
					instructions: plugin.instructions.map(({ customization: { name, description, globs, alwaysApply } }) => ({ name, description, globs, alwaysApply })),
					prompts: plugin.prompts?.map(({ name, type }) => ({ name, type })),
					hooks: plugin.hooks.map(hook => ({
						type: hook.type,
						commands: hook.commands.map(command => ({
							command: command.command,
							env: command.env,
						})),
					})),
				}, {
					agents: ['helper'],
					instructions: [{ name: 'project-rule', description: 'Project conventions', globs: ['**/*.ts'], alwaysApply: false }],
					prompts: [{ name: 'review', type: CustomizationType.Prompt }],
					hooks: [{
						type: 'PostToolUse',
						commands: [{
							command: `echo ${pluginFsPath}`,
							env: { PLUGIN_ROOT: pluginFsPath },
						}],
					}],
				});
			});

			test('resolves namespaced component paths relative to the extension directory', async () => {
				await write('/plugins/example/plugin.json', JSON.stringify({
					$schema: AGENT_PLUGIN_SCHEMA,
					name: 'example',
					extensions: {
						'com.github.copilot': {
							agents: { paths: ['custom/agents', '../outside-agents'], exclusive: true },
							rules: { paths: ['custom/rules'], exclusive: true },
							hooks: { paths: ['custom/hooks.json'], exclusive: true },
							skills: { paths: ['custom/skills'] },
							mcpServers: { paths: ['custom/mcp.json'], exclusive: true },
						},
					},
				}));
				await write('/plugins/example/com.github.copilot/custom/agents/helper.md', '---\nname: custom-agent\n---');
				await write('/plugins/example/com.github.copilot/custom/rules/project.mdc', '# Custom rule');
				await write('/plugins/example/com.github.copilot/custom/hooks.json', JSON.stringify({
					hooks: {
						Stop: [{ type: 'command', command: 'echo stop' }],
					},
				}));
				await write('/plugins/example/skills/core/SKILL.md', '---\nname: core\ndescription: Core skill\n---');
				await write('/plugins/example/com.github.copilot/custom/skills/extra/SKILL.md', '---\nname: extra\ndescription: Extra skill\n---');
				await write('/plugins/example/com.github.copilot/custom/mcp.json', JSON.stringify({
					mcpServers: {
						custom: { type: 'stdio', command: 'custom-server' },
					},
				}));
				await write('/plugins/example/outside-agents/escape.md', '---\nname: escaped\n---');

				const plugin = await parse();
				assert.deepStrictEqual({
					agents: plugin.agents.map(agent => agent.name),
					instructions: plugin.instructions.map(instruction => instruction.name),
					hooks: plugin.hooks.map(hook => hook.type),
					skills: plugin.skills.map(skill => skill.name),
					mcpServers: plugin.mcpServers.map(server => server.name),
				}, {
					agents: ['custom-agent'],
					instructions: ['project'],
					hooks: ['Stop'],
					skills: ['core', 'extra'],
					mcpServers: ['custom'],
				});
			});

			test('reads inline Copilot extension hooks and MCP servers', async () => {
				await write('/plugins/example/plugin.json', JSON.stringify({
					$schema: AGENT_PLUGIN_SCHEMA,
					name: 'example',
					extensions: {
						'com.github.copilot': {
							hooks: {
								SessionStart: [{ type: 'command', command: 'echo start' }],
							},
							mcpServers: {
								inline: { type: 'stdio', command: 'inline-server' },
							},
						},
					},
				}));

				const plugin = await parse();
				assert.deepStrictEqual({
					hooks: plugin.hooks.map(hook => ({
						type: hook.type,
						commands: hook.commands.map(command => command.command),
					})),
					mcpServers: plugin.mcpServers.map(server => server.name),
				}, {
					hooks: [{ type: 'SessionStart', commands: ['echo start'] }],
					mcpServers: ['inline'],
				});
			});

			test('reads usable immediate-child skills permissively', async () => {
				await write('/plugins/example/plugin.json', JSON.stringify({ $schema: AGENT_PLUGIN_SCHEMA, name: 'example' }));
				await write('/plugins/example/skills/SKILL.md', '---\nname: ignored\ndescription: Not an immediate child\n---');
				await write('/plugins/example/skills/valid/SKILL.md', '---\nname: valid\ndescription: Valid skill\n---');
				await write('/plugins/example/skills/mismatch/SKILL.md', '---\nname: other\ndescription: Wrong directory\n---');
				await write('/plugins/example/skills/nested/deeper/SKILL.md', '---\nname: deeper\ndescription: Too deep\n---');

				assert.deepStrictEqual((await parse()).skills.map(skill => skill.name), ['other', 'valid']);
			});

			test('projects skill invocation frontmatter', async () => {
				await write('/plugins/example/plugin.json', JSON.stringify({ $schema: AGENT_PLUGIN_SCHEMA, name: 'example' }));
				await write('/plugins/example/skills/both/SKILL.md', '---\nname: both\nuser-invocable: false\ndisable-model-invocation: true\n---');
				await write('/plugins/example/skills/default/SKILL.md', '---\nname: default\n---');
				await write('/plugins/example/skills/explicit-defaults/SKILL.md', '---\nname: explicit-defaults\nuser-invocable: true\ndisable-model-invocation: false\n---');
				await write('/plugins/example/skills/model-disabled/SKILL.md', '---\nname: model-disabled\ndisable-model-invocation: true\n---');
				await write('/plugins/example/skills/user-disabled/SKILL.md', '---\nname: user-disabled\nuser-invocable: false\n---');

				const plugin = await parse();
				assert.deepStrictEqual(plugin.skills.map(skill => ({
					name: skill.name,
					disableModelInvocation: skill.disableModelInvocation,
					disableUserInvocation: skill.disableUserInvocation,
					customization: {
						disableModelInvocation: skill.customization.disableModelInvocation,
						disableUserInvocation: skill.customization.disableUserInvocation,
					},
				})), [
					{
						name: 'both',
						disableModelInvocation: true,
						disableUserInvocation: true,
						customization: { disableModelInvocation: true, disableUserInvocation: true },
					},
					{
						name: 'default',
						disableModelInvocation: undefined,
						disableUserInvocation: undefined,
						customization: { disableModelInvocation: undefined, disableUserInvocation: undefined },
					},
					{
						name: 'explicit-defaults',
						disableModelInvocation: undefined,
						disableUserInvocation: undefined,
						customization: { disableModelInvocation: undefined, disableUserInvocation: undefined },
					},
					{
						name: 'model-disabled',
						disableModelInvocation: true,
						disableUserInvocation: undefined,
						customization: { disableModelInvocation: true, disableUserInvocation: undefined },
					},
					{
						name: 'user-disabled',
						disableModelInvocation: undefined,
						disableUserInvocation: true,
						customization: { disableModelInvocation: undefined, disableUserInvocation: true },
					},
				]);
			});

			test('applies Agent Plugin MCP runtime path semantics', async () => {
				const pluginRoot = URI.from({ scheme: Schemas.inMemory, path: '/plugins/example' });
				const pluginFsPath = pluginRoot.fsPath;
				await write('/plugins/example/plugin.json', JSON.stringify({ $schema: AGENT_PLUGIN_SCHEMA, name: 'example' }));
				await write('/plugins/example/mcp.json', JSON.stringify({
					$schema: AGENT_PLUGIN_MCP_SCHEMA.replace('/1.0.0/', '/1.0.1/'),
					mcpServers: {
						stdio: {
							type: 'stdio',
							command: './bin/server',
							args: ['${PLUGIN_ROOT}/data', '${PLUGIN_DATA}', '${UNKNOWN}'],
							env: { ROOT: '${PLUGIN_ROOT}', DATA: '${PLUGIN_DATA}' },
							cwd: '${PLUGIN_ROOT}/work',
						},
						literalCommand: { type: 'stdio', command: '${PLUGIN_ROOT}/bin/literal' },
						escapedCommand: { type: 'stdio', command: './../outside' },
						implicit: { type: 'stdio', command: 'implicit-server' },
						http: {
							type: 'streamable-http',
							url: 'https://example.com/${PLUGIN_ROOT}',
							headers: { ROOT: '${PLUGIN_ROOT}' },
						},
						sse: { type: 'sse', url: 'http://127.0.0.2:3000/sse' },
					},
				}));

				const parsed = await parse();
				const servers = new Map(parsed.mcpServers.map(server => [server.name, server]));
				assert.deepStrictEqual([...servers.keys()], ['http', 'implicit', 'literalCommand', 'sse', 'stdio']);
				assert.deepStrictEqual(servers.get('http')?.configuration, {
					type: McpServerType.REMOTE,
					url: 'https://example.com/${PLUGIN_ROOT}',
					headers: { ROOT: '${PLUGIN_ROOT}' },
					dev: undefined,
				});
				assert.strictEqual(servers.get('sse')?.configuration.type, McpServerType.REMOTE);
				const stdio = servers.get('stdio')?.configuration;
				assert.ok(stdio?.type === McpServerType.LOCAL);
				assert.deepStrictEqual({
					command: stdio.command,
					args: stdio.args,
					env: stdio.env,
					cwd: stdio.cwd,
				}, {
					command: URI.joinPath(pluginRoot, 'bin', 'server').fsPath,
					args: [`${pluginFsPath}/data`, '${PLUGIN_DATA}', '${UNKNOWN}'],
					env: { ROOT: pluginFsPath, DATA: '${PLUGIN_DATA}', PLUGIN_ROOT: pluginFsPath },
					cwd: `${pluginFsPath}/work`,
				});
				const implicit = servers.get('implicit');
				assert.ok(implicit);
				assert.strictEqual(implicit?.configuration.type, McpServerType.LOCAL);
				assert.strictEqual(implicit.configuration.type === McpServerType.LOCAL ? implicit.configuration.cwd : undefined, undefined);
				assert.strictEqual(implicit.defaultCwd?.fsPath, pluginFsPath);
				const literalCommand = servers.get('literalCommand')?.configuration;
				assert.ok(literalCommand?.type === McpServerType.LOCAL);
				assert.strictEqual(literalCommand.command, '${PLUGIN_ROOT}/bin/literal');
			});

			test('rejects filesystem-resolved component escapes', async () => {
				class RealpathProvider extends InMemoryFileSystemProvider {
					override get capabilities(): FileSystemProviderCapabilities {
						return super.capabilities | FileSystemProviderCapabilities.FileRealpath;
					}
					async realpath(resource: URI): Promise<string> {
						return resource.path.includes('/escape')
							|| resource.path.endsWith('/hooks/hooks.json')
							? `/outside/${resource.path.split('/').at(-1)}`
							: resource.path;
					}
				}

				fileService = store.add(new FileService(new NullLogService()));
				store.add(fileService.registerProvider(Schemas.inMemory, store.add(new RealpathProvider())));
				await write('/plugins/example/plugin.json', JSON.stringify({
					$schema: AGENT_PLUGIN_SCHEMA,
					name: 'example',
					extensions: { 'com.github.copilot': {} },
				}));
				await write('/plugins/example/skills/escape/SKILL.md', '---\nname: escape\ndescription: Escaped\n---');
				await write('/plugins/example/com.github.copilot/agents/escape.md', '# Escaped agent');
				await write('/plugins/example/com.github.copilot/rules/escape.instructions.md', '# Escaped rule');
				await write('/plugins/example/com.github.copilot/hooks/hooks.json', JSON.stringify({
					hooks: { Stop: [{ type: 'command', command: 'echo stop' }] },
				}));

				const plugin = await parse();
				assert.deepStrictEqual({
					skills: plugin.skills,
					agents: plugin.agents,
					instructions: plugin.instructions,
					hooks: plugin.hooks,
				}, {
					skills: [],
					agents: [],
					instructions: [],
					hooks: [],
				});
			});
		});

		test('two servers declared in the same file get distinct ids', () => {
			const uri = URI.file('/workspace/.mcp.json');
			assert.notStrictEqual(makeMcpServerCustomization(uri, 'a').id, makeMcpServerCustomization(uri, 'b').id);
		});
	});

	// ---- parseHooksJson -------------------------------------------------

	suite('parseHooksJson', () => {

		const hookUri = URI.file('/workspace/.claude/settings.json');
		const parse = (json: unknown) => parseHooksJson(hookUri, json, undefined, URI.file('/home'));

		test('returns [] for a non-object, a missing hooks block, or disableAllHooks', () => {
			assert.deepStrictEqual(parse(undefined), []);
			assert.deepStrictEqual(parse({ model: 'x' }), []);
			assert.deepStrictEqual(parse({ disableAllHooks: true, hooks: { PostToolUse: [{ hooks: [{ type: 'command', command: 'echo' }] }] } }), []);
		});

		test('canonicalizes event names (camelCase → PascalCase) and ignores unrecognized events', () => {
			const groups = parse({
				hooks: {
					postToolUse: [{ hooks: [{ type: 'command', command: 'echo a' }] }],
					preCompact: [{ type: 'command', command: 'echo compact' }],
					subagentStart: [{ type: 'command', command: 'echo subagent' }],
					bogusEvent: [{ hooks: [{ type: 'command', command: 'echo b' }] }],
				},
			});
			assert.deepStrictEqual(groups.map(g => ({
				type: g.type,
				originalId: g.originalId,
				commands: g.commands.map(c => c.command),
			})), [
				{ type: 'PostToolUse', originalId: 'postToolUse', commands: ['echo a'] },
				{ type: 'PreCompact', originalId: 'preCompact', commands: ['echo compact'] },
				{ type: 'SubagentStart', originalId: 'subagentStart', commands: ['echo subagent'] },
			]);
		});

		test('recognizes a userPromptTransformed-only hook file', () => {
			const groups = parse({ hooks: { userPromptTransformed: [{ type: 'command', command: 'echo context' }] } });
			assert.deepStrictEqual(groups.map(group => ({ type: group.type, originalId: group.originalId, commands: group.commands.map(command => command.command) })), [
				{ type: 'UserPromptTransformed', originalId: 'userPromptTransformed', commands: ['echo context'] },
			]);
		});

		test('extracts commands from the nested matcher form and drops empty groups', () => {
			const groups = parse({
				hooks: {
					PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo run' }] }],
					Stop: [{ matcher: 'X', hooks: [{ type: 'not-a-command' }] }],
				},
			});
			assert.deepStrictEqual(groups.map(g => g.type), ['PreToolUse']);
			assert.deepStrictEqual(groups[0].commands.map(c => c.command), ['echo run']);
		});

		test('extracts commands from the flat (non-nested) command form', () => {
			const groups = parse({
				hooks: { PostToolUse: [{ type: 'command', command: 'echo flat' }] },
			});
			assert.deepStrictEqual(groups.map(g => g.type), ['PostToolUse']);
			assert.deepStrictEqual(groups[0].commands.map(c => c.command), ['echo flat']);
		});

		test('all groups from one file share a single file-level customization', () => {
			const groups = parse({
				hooks: {
					PreToolUse: [{ hooks: [{ type: 'command', command: 'a' }] }],
					PostToolUse: [{ hooks: [{ type: 'command', command: 'b' }] }],
				},
			});
			assert.strictEqual(groups.length, 2);
			assert.strictEqual(groups[0].customization, groups[1].customization);
			assert.deepStrictEqual(groups[0].customization, {
				type: CustomizationType.Hook,
				id: customizationId(hookUri.toString()),
				uri: hookUri.toString(),
				name: 'settings.json',
			});
		});
	});

	suite('plugin root on a remote with another operating system', () => {
		const linuxPlugin = URI.from({ scheme: Schemas.vscodeRemote, authority: 'wsl+Ubuntu', path: '/home/user/plugins/demo' });
		const windowsPlugin = URI.from({ scheme: Schemas.vscodeRemote, authority: 'ssh-remote+box', path: '/c:/Users/me/plugins/demo' });

		test('hook commands use the path separators of the remote', () => {
			const parse = (pluginUri: URI, targetOs: OperatingSystem) => interpolateHookPluginRoot(
				URI.joinPath(pluginUri, 'hooks.json'),
				{ hooks: { PreToolUse: [{ type: 'command', command: '${PLUGIN_ROOT}/run' }] } },
				pluginUri,
				undefined,
				URI.file('/home'),
				{ token: '${PLUGIN_ROOT}', envVar: 'PLUGIN_ROOT' },
				targetOs,
			)[0].commands.map(({ command, env }) => ({ command, env }));

			assert.deepStrictEqual({
				linux: parse(linuxPlugin, OperatingSystem.Linux),
				windows: parse(windowsPlugin, OperatingSystem.Windows),
			}, {
				linux: [{ command: '/home/user/plugins/demo/run', env: { PLUGIN_ROOT: '/home/user/plugins/demo' } }],
				windows: [{ command: 'c:\\Users\\me\\plugins\\demo/run', env: { PLUGIN_ROOT: 'c:\\Users\\me\\plugins\\demo' } }],
			});
		});

		test('MCP servers use the path separators of the remote', () => {
			const format: IPluginFormatConfig = {
				format: PluginFormat.Copilot,
				manifestPath: 'plugin.json',
				hookConfigPath: 'hooks.json',
				pluginRootTokens: ['${PLUGIN_ROOT}'],
				pluginRootEnvVars: ['PLUGIN_ROOT'],
				parseHooks: () => [],
			};
			const parse = (pluginUri: URI, targetOs: OperatingSystem) => parseMcpServerDefinitionMap(
				URI.joinPath(pluginUri, '.mcp.json'),
				{ mcpServers: { demo: { command: 'node', args: ['${PLUGIN_ROOT}/server.js'] } } },
				pluginUri,
				format,
				targetOs,
			).map(({ configuration }) => configuration.type === McpServerType.LOCAL ? { args: configuration.args, env: configuration.env } : undefined);

			assert.deepStrictEqual({
				linux: parse(linuxPlugin, OperatingSystem.Linux),
				windows: parse(windowsPlugin, OperatingSystem.Windows),
			}, {
				linux: [{ args: ['/home/user/plugins/demo/server.js'], env: { PLUGIN_ROOT: '/home/user/plugins/demo' } }],
				windows: [{ args: ['c:\\Users\\me\\plugins\\demo/server.js'], env: { PLUGIN_ROOT: 'c:\\Users\\me\\plugins\\demo' } }],
			});
		});
	});
});
