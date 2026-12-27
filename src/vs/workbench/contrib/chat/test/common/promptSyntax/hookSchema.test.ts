/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { resolveHookCommand, resolveEffectiveCommand, formatHookCommandLabel, IHookCommand, parseSubagentHooksFromYaml, ChatRequestHooks, hookFileSchema, HOOK_COMMAND_FIELD_DESCRIPTIONS } from '../../../common/promptSyntax/hookSchema.js';
import { URI } from '../../../../../../base/common/uri.js';
import { OperatingSystem } from '../../../../../../base/common/platform.js';
import { PluginFormat } from '../../../../../../platform/agentPlugins/common/pluginParsers.js';
import { getLocalFormatHookEventNames, HookType } from '../../../common/promptSyntax/hookTypes.js';
import { Range } from '../../../../../../editor/common/core/range.js';

suite('HookSchema', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('Copilot CLI schema accepts command alongside bash and powershell', () => {
		const commandSchema = hookFileSchema.then?.properties?.hooks.properties?.preToolUse.items;
		assert.ok(commandSchema && !Array.isArray(commandSchema));
		assert.deepStrictEqual({
			command: commandSchema.properties?.command,
			anyOf: commandSchema.anyOf,
		}, {
			command: {
				type: 'string',
				description: HOOK_COMMAND_FIELD_DESCRIPTIONS.command,
			},
			anyOf: [
				{ required: ['command'] },
				{ required: ['bash'] },
				{ required: ['powershell'] },
			],
		});
	});

	test('only capitalised event names are deprecated, with or without a version', () => {
		const deprecated = (properties: Record<string, { deprecationMessage?: string }> | undefined) =>
			Object.keys(properties ?? {}).filter(key => properties?.[key].deprecationMessage).sort();
		const message = 'This event name uses the deprecated Local hook format, so this hook may not work in Copilot sessions. Migrate the hook file and its scripts with the agent: open Chat Customizations and select Migrations.';
		assert.deepStrictEqual({
			shared: hookFileSchema.properties?.hooks.deprecationMessage,
			withVersion: deprecated(hookFileSchema.then?.properties?.hooks.properties),
			withoutVersion: deprecated(hookFileSchema.else?.properties?.hooks.properties),
			nativeName: hookFileSchema.then?.properties?.hooks.properties?.preToolUse.deprecationMessage,
			message: hookFileSchema.then?.properties?.hooks.properties?.PreToolUse.deprecationMessage,
			validatesEntries: {
				withVersion: !!hookFileSchema.then?.properties?.hooks.properties?.PreToolUse.items,
				withoutVersionLocalName: !!hookFileSchema.else?.properties?.hooks.properties?.PreToolUse.items,
				withoutVersionOtherAlias: !!hookFileSchema.else?.properties?.hooks.properties?.SessionEnd.items,
			},
		}, {
			shared: undefined,
			withVersion: [...getLocalFormatHookEventNames()].sort(),
			withoutVersion: [...getLocalFormatHookEventNames()].sort(),
			nativeName: undefined,
			message,
			validatesEntries: { withVersion: false, withoutVersionLocalName: true, withoutVersionOtherAlias: false },
		});
	});

	test('default hook snippet uses the Copilot CLI format', () => {
		assert.deepStrictEqual(hookFileSchema.defaultSnippets?.[0].body, {
			version: 1,
			hooks: {
				sessionStart: [{
					type: 'command',
					command: '${1:echo "Session started" >> session.log}',
				}],
				preToolUse: [{
					type: 'command',
					command: '${2:./scripts/validate.sh}',
					timeoutSec: 15,
				}],
			},
		});
	});

	suite('resolveHookCommand', () => {
		const workspaceRoot = URI.file('/workspace');
		const userHome = '/home/user';

		suite('command property', () => {
			test('resolves basic command', () => {
				const result = resolveHookCommand({
					type: 'command',
					command: 'echo hello'
				}, workspaceRoot, userHome);
				assert.deepStrictEqual(result, {
					type: 'command',
					command: 'echo hello',
					cwd: workspaceRoot
				});
			});

			test('resolves command with all optional properties', () => {
				const result = resolveHookCommand({
					type: 'command',
					command: './scripts/validate.sh',
					cwd: 'src',
					env: { NODE_ENV: 'test' },
					timeout: 60
				}, workspaceRoot, userHome);
				assert.deepStrictEqual(result, {
					type: 'command',
					command: './scripts/validate.sh',
					cwd: URI.file('/workspace/src'),
					env: { NODE_ENV: 'test' },
					timeout: 60
				});
			});

			test('empty command returns object without command', () => {
				const result = resolveHookCommand({
					type: 'command',
					command: ''
				}, workspaceRoot, userHome);
				assert.deepStrictEqual(result, {
					type: 'command',
					cwd: workspaceRoot
				});
			});
		});

		suite('bash legacy mapping', () => {
			test('bash maps to linux and osx', () => {
				const result = resolveHookCommand({
					type: 'command',
					bash: 'echo "hello world"'
				}, workspaceRoot, userHome);
				assert.deepStrictEqual(result, {
					type: 'command',
					linux: 'echo "hello world"',
					osx: 'echo "hello world"',
					cwd: workspaceRoot
				});
			});

			test('bash with cwd and env', () => {
				const result = resolveHookCommand({
					type: 'command',
					bash: './test.sh',
					cwd: 'scripts',
					env: { DEBUG: '1' }
				}, workspaceRoot, userHome);
				assert.deepStrictEqual(result, {
					type: 'command',
					linux: './test.sh',
					osx: './test.sh',
					cwd: URI.file('/workspace/scripts'),
					env: { DEBUG: '1' }
				});
			});

			test('empty bash returns object without platform overrides', () => {
				const result = resolveHookCommand({
					type: 'command',
					bash: ''
				}, workspaceRoot, userHome);
				assert.deepStrictEqual(result, {
					type: 'command',
					cwd: workspaceRoot
				});
			});
		});

		suite('powershell legacy mapping', () => {
			test('powershell maps to windows', () => {
				const result = resolveHookCommand({
					type: 'command',
					powershell: 'Write-Host "hello"'
				}, workspaceRoot, userHome);
				assert.deepStrictEqual(result, {
					type: 'command',
					windows: 'Write-Host "hello"',
					cwd: workspaceRoot
				});
			});

			test('powershell with timeout', () => {
				const result = resolveHookCommand({
					type: 'command',
					powershell: 'Get-Process',
					timeout: 30
				}, workspaceRoot, userHome);
				assert.deepStrictEqual(result, {
					type: 'command',
					windows: 'Get-Process',
					cwd: workspaceRoot,
					timeout: 30
				});
			});

			test('empty powershell returns object without windows', () => {
				const result = resolveHookCommand({
					type: 'command',
					powershell: ''
				}, workspaceRoot, userHome);
				assert.deepStrictEqual(result, {
					type: 'command',
					cwd: workspaceRoot
				});
			});
		});

		suite('multiple properties specified', () => {
			test('preserves command with bash mapped to linux/osx', () => {
				const result = resolveHookCommand({
					type: 'command',
					command: 'direct-command',
					bash: 'bash-script.sh'
				}, workspaceRoot, userHome);
				assert.deepStrictEqual(result, {
					type: 'command',
					command: 'direct-command',
					linux: 'bash-script.sh',
					osx: 'bash-script.sh',
					cwd: workspaceRoot
				});
			});

			test('preserves command with powershell mapped to windows', () => {
				const result = resolveHookCommand({
					type: 'command',
					command: 'direct-command',
					powershell: 'ps-script.ps1'
				}, workspaceRoot, userHome);
				assert.deepStrictEqual(result, {
					type: 'command',
					command: 'direct-command',
					windows: 'ps-script.ps1',
					cwd: workspaceRoot
				});
			});

			test('bash and powershell map to all platforms', () => {
				const result = resolveHookCommand({
					type: 'command',
					bash: 'bash-script.sh',
					powershell: 'ps-script.ps1'
				}, workspaceRoot, userHome);
				assert.deepStrictEqual(result, {
					type: 'command',
					windows: 'ps-script.ps1',
					linux: 'bash-script.sh',
					osx: 'bash-script.sh',
					cwd: workspaceRoot
				});
			});
		});

		suite('cwd resolution', () => {
			test('cwd is not resolved when no workspace root', () => {
				const result = resolveHookCommand({
					type: 'command',
					command: 'echo hello',
					cwd: 'src'
				}, undefined, userHome);
				assert.deepStrictEqual(result, {
					type: 'command',
					command: 'echo hello'
				});
			});

			test('cwd is resolved relative to workspace root', () => {
				const result = resolveHookCommand({
					type: 'command',
					command: 'echo hello',
					cwd: 'nested/path'
				}, workspaceRoot, userHome);
				assert.deepStrictEqual(result, {
					type: 'command',
					command: 'echo hello',
					cwd: URI.file('/workspace/nested/path')
				});
			});
		});

		suite('invalid inputs', () => {
			test('wrong type returns undefined', () => {
				const result = resolveHookCommand({
					type: 'script',
					command: 'echo hello'
				}, workspaceRoot, userHome);
				assert.strictEqual(result, undefined);
			});

			test('missing type returns undefined', () => {
				const result = resolveHookCommand({
					command: 'echo hello'
				}, workspaceRoot, userHome);
				assert.strictEqual(result, undefined);
			});

			test('no command returns object with just type and cwd', () => {
				const result = resolveHookCommand({
					type: 'command',
					cwd: '/workspace'
				}, workspaceRoot, userHome);
				assert.deepStrictEqual(result, {
					type: 'command',
					cwd: URI.file('/workspace')
				});
			});

			test('ignores non-string cwd', () => {
				const result = resolveHookCommand({
					type: 'command',
					command: 'echo hello',
					cwd: 123
				}, workspaceRoot, userHome);
				assert.deepStrictEqual(result, {
					type: 'command',
					command: 'echo hello',
					cwd: workspaceRoot
				});
			});

			test('ignores non-object env', () => {
				const result = resolveHookCommand({
					type: 'command',
					command: 'echo hello',
					env: 'invalid'
				}, workspaceRoot, userHome);
				assert.deepStrictEqual(result, {
					type: 'command',
					command: 'echo hello',
					cwd: workspaceRoot
				});
			});

			test('ignores non-number timeout', () => {
				const result = resolveHookCommand({
					type: 'command',
					command: 'echo hello',
					timeout: '30'
				}, workspaceRoot, userHome);
				assert.deepStrictEqual(result, {
					type: 'command',
					command: 'echo hello',
					cwd: workspaceRoot
				});
			});
		});

		suite('platform-specific overrides', () => {
			test('preserves windows override as string', () => {
				const result = resolveHookCommand({
					type: 'command',
					command: 'default-command',
					windows: 'win-command'
				}, workspaceRoot, userHome);
				assert.deepStrictEqual(result, {
					type: 'command',
					command: 'default-command',
					windows: 'win-command',
					cwd: workspaceRoot
				});
			});

			test('preserves linux override as string', () => {
				const result = resolveHookCommand({
					type: 'command',
					command: 'default-command',
					linux: 'linux-command'
				}, workspaceRoot, userHome);
				assert.deepStrictEqual(result, {
					type: 'command',
					command: 'default-command',
					linux: 'linux-command',
					cwd: workspaceRoot
				});
			});

			test('preserves osx override as string', () => {
				const result = resolveHookCommand({
					type: 'command',
					command: 'default-command',
					osx: 'osx-command'
				}, workspaceRoot, userHome);
				assert.deepStrictEqual(result, {
					type: 'command',
					command: 'default-command',
					osx: 'osx-command',
					cwd: workspaceRoot
				});
			});

			test('preserves all platform overrides', () => {
				const result = resolveHookCommand({
					type: 'command',
					command: 'default-command',
					windows: 'win-command',
					linux: 'linux-command',
					osx: 'osx-command'
				}, workspaceRoot, userHome);
				assert.deepStrictEqual(result, {
					type: 'command',
					command: 'default-command',
					windows: 'win-command',
					linux: 'linux-command',
					osx: 'osx-command',
					cwd: workspaceRoot
				});
			});

			test('explicit platform override takes precedence over bash/powershell mapping', () => {
				const result = resolveHookCommand({
					type: 'command',
					bash: 'default.sh',
					linux: 'explicit-linux.sh'
				}, workspaceRoot, userHome);
				assert.deepStrictEqual(result, {
					type: 'command',
					linux: 'explicit-linux.sh',
					osx: 'default.sh',
					cwd: workspaceRoot
				});
			});

			test('ignores empty platform override', () => {
				const result = resolveHookCommand({
					type: 'command',
					command: 'default-command',
					windows: ''
				}, workspaceRoot, userHome);
				assert.deepStrictEqual(result, {
					type: 'command',
					command: 'default-command',
					cwd: workspaceRoot
				});
			});

			test('ignores non-string platform override', () => {
				const result = resolveHookCommand({
					type: 'command',
					command: 'default-command',
					windows: { command: 'invalid' }
				}, workspaceRoot, userHome);
				assert.deepStrictEqual(result, {
					type: 'command',
					command: 'default-command',
					cwd: workspaceRoot
				});
			});
		});
	});

	suite('resolveEffectiveCommand', () => {
		test('returns base command when no platform override', () => {
			const hook: IHookCommand = {
				type: 'command',
				command: 'default-command'
			};
			assert.strictEqual(resolveEffectiveCommand(hook, OperatingSystem.Windows), 'default-command');
			assert.strictEqual(resolveEffectiveCommand(hook, OperatingSystem.Macintosh), 'default-command');
			assert.strictEqual(resolveEffectiveCommand(hook, OperatingSystem.Linux), 'default-command');
		});

		test('applies platform override for each platform', () => {
			const hook: IHookCommand = {
				type: 'command',
				command: 'default-command',
				windows: 'win-command',
				linux: 'linux-command',
				osx: 'osx-command'
			};
			assert.strictEqual(resolveEffectiveCommand(hook, OperatingSystem.Windows), 'win-command');
			assert.strictEqual(resolveEffectiveCommand(hook, OperatingSystem.Macintosh), 'osx-command');
			assert.strictEqual(resolveEffectiveCommand(hook, OperatingSystem.Linux), 'linux-command');
		});

		test('falls back to command when no platform-specific override', () => {
			const hook: IHookCommand = {
				type: 'command',
				command: 'default-command'
			};
			assert.strictEqual(resolveEffectiveCommand(hook, OperatingSystem.Windows), 'default-command');
		});

		test('returns undefined when no command at all', () => {
			const hook: IHookCommand = {
				type: 'command'
			};
			assert.strictEqual(resolveEffectiveCommand(hook, OperatingSystem.Windows), undefined);
		});
	});

	suite('formatHookCommandLabel', () => {
		test('formats command when present (no platform override)', () => {
			const hook: IHookCommand = {
				type: 'command',
				command: 'echo hello'
			};
			// No platform badge when using default command
			assert.strictEqual(formatHookCommandLabel(hook, OperatingSystem.Windows), 'echo hello');
			assert.strictEqual(formatHookCommandLabel(hook, OperatingSystem.Macintosh), 'echo hello');
			assert.strictEqual(formatHookCommandLabel(hook, OperatingSystem.Linux), 'echo hello');
		});

		test('returns empty string when no command', () => {
			const hook: IHookCommand = {
				type: 'command'
			};
			assert.strictEqual(formatHookCommandLabel(hook, OperatingSystem.Windows), '');
		});

		test('applies platform override for display', () => {
			const hook: IHookCommand = {
				type: 'command',
				command: 'default-command',
				windows: 'win-command',
				linux: 'linux-command',
				osx: 'osx-command'
			};
			// Should resolve to platform-specific command
			assert.strictEqual(formatHookCommandLabel(hook, OperatingSystem.Windows), 'win-command');
			assert.strictEqual(formatHookCommandLabel(hook, OperatingSystem.Macintosh), 'osx-command');
			assert.strictEqual(formatHookCommandLabel(hook, OperatingSystem.Linux), 'linux-command');
		});

		test('no platform badge when falling back to default command', () => {
			const hook: IHookCommand = {
				type: 'command',
				command: 'default-command'
				// No platform-specific overrides
			};
			// Should not include badge when using default command
			assert.strictEqual(formatHookCommandLabel(hook, OperatingSystem.Windows), 'default-command');
		});
	});

	suite('parseSubagentHooksFromYaml', () => {

		const workspaceRoot = URI.file('/workspace');
		const userHome = '/home/user';

		const dummyRange = new Range(1, 1, 1, 1);

		function makeScalar(value: string): import('../../../common/promptSyntax/promptFileParser.js').IScalarValue {
			return { type: 'scalar', value, range: dummyRange, format: 'none' };
		}

		function makeMap(entries: Record<string, import('../../../common/promptSyntax/promptFileParser.js').IValue>): import('../../../common/promptSyntax/promptFileParser.js').IMapValue {
			const properties = Object.entries(entries).map(([key, value]) => ({
				key: makeScalar(key),
				value,
			}));
			return { type: 'map', properties, range: dummyRange };
		}

		function makeSequence(items: import('../../../common/promptSyntax/promptFileParser.js').IValue[]): import('../../../common/promptSyntax/promptFileParser.js').ISequenceValue {
			return { type: 'sequence', items, range: dummyRange };
		}

		test('parses direct command format (without matcher)', () => {
			// hooks:
			//   PreToolUse:
			//     - type: command
			//       command: "./scripts/validate.sh"
			const hooksMap = makeMap({
				'PreToolUse': makeSequence([
					makeMap({
						'type': makeScalar('command'),
						'command': makeScalar('./scripts/validate.sh'),
					}),
				]),
			});

			const result = parseSubagentHooksFromYaml(hooksMap, workspaceRoot, userHome);

			assert.strictEqual(result[HookType.PreToolUse]?.length, 1);
			assert.strictEqual(result[HookType.PreToolUse]![0].command, './scripts/validate.sh');
		});

		test('parses Claude format (with matcher)', () => {
			// hooks:
			//   PreToolUse:
			//     - matcher: "Bash"
			//       hooks:
			//         - type: command
			//           command: "./scripts/validate-readonly.sh"
			const hooksMap = makeMap({
				'PreToolUse': makeSequence([
					makeMap({
						'matcher': makeScalar('Bash'),
						'hooks': makeSequence([
							makeMap({
								'type': makeScalar('command'),
								'command': makeScalar('./scripts/validate-readonly.sh'),
							}),
						]),
					}),
				]),
			});

			const result = parseSubagentHooksFromYaml(hooksMap, workspaceRoot, userHome);

			assert.strictEqual(result[HookType.PreToolUse]?.length, 1);
			assert.strictEqual(result[HookType.PreToolUse]![0].command, './scripts/validate-readonly.sh');
		});

		test('parses multiple hook types', () => {
			const hooksMap = makeMap({
				'PreToolUse': makeSequence([
					makeMap({
						'type': makeScalar('command'),
						'command': makeScalar('./scripts/pre.sh'),
					}),
				]),
				'PostToolUse': makeSequence([
					makeMap({
						'matcher': makeScalar('Edit|Write'),
						'hooks': makeSequence([
							makeMap({
								'type': makeScalar('command'),
								'command': makeScalar('./scripts/lint.sh'),
							}),
						]),
					}),
				]),
			});

			const result = parseSubagentHooksFromYaml(hooksMap, workspaceRoot, userHome);

			assert.strictEqual(result[HookType.PreToolUse]?.length, 1);
			assert.strictEqual(result[HookType.PreToolUse]![0].command, './scripts/pre.sh');
			assert.strictEqual(result[HookType.PostToolUse]?.length, 1);
			assert.strictEqual(result[HookType.PostToolUse]![0].command, './scripts/lint.sh');
		});

		test('skips unknown hook types', () => {
			const hooksMap = makeMap({
				'UnknownHook': makeSequence([
					makeMap({
						'type': makeScalar('command'),
						'command': makeScalar('echo "ignored"'),
					}),
				]),
			});

			const result = parseSubagentHooksFromYaml(hooksMap, workspaceRoot, userHome);

			assert.strictEqual(result[HookType.PreToolUse], undefined);
			assert.strictEqual(result[HookType.PostToolUse], undefined);
		});

		test('handles command without type field', () => {
			const hooksMap = makeMap({
				'PreToolUse': makeSequence([
					makeMap({
						'command': makeScalar('./scripts/validate.sh'),
					}),
				]),
			});

			const result = parseSubagentHooksFromYaml(hooksMap, workspaceRoot, userHome);

			assert.strictEqual(result[HookType.PreToolUse]?.length, 1);
			assert.strictEqual(result[HookType.PreToolUse]![0].command, './scripts/validate.sh');
		});

		test('resolves cwd relative to workspace', () => {
			const hooksMap = makeMap({
				'SessionStart': makeSequence([
					makeMap({
						'type': makeScalar('command'),
						'command': makeScalar('echo "start"'),
						'cwd': makeScalar('src'),
					}),
				]),
			});

			const result = parseSubagentHooksFromYaml(hooksMap, workspaceRoot, userHome);

			assert.strictEqual(result[HookType.SessionStart]?.length, 1);
			assert.deepStrictEqual(result[HookType.SessionStart]![0].cwd, URI.file('/workspace/src'));
		});

		test('skips non-sequence hook values', () => {
			const hooksMap = makeMap({
				'PreToolUse': makeScalar('not-a-sequence'),
			});

			const result = parseSubagentHooksFromYaml(hooksMap, workspaceRoot, userHome);

			assert.strictEqual(result[HookType.PreToolUse], undefined);
		});

		test('expands the plugin root for the operating system the plugin is on', () => {
			const hooksMap = makeMap({
				'PreToolUse': makeSequence([
					makeMap({
						'type': makeScalar('command'),
						'command': makeScalar('${PLUGIN_ROOT}/run'),
					}),
				]),
			});
			const expand = (path: string, targetOs: OperatingSystem) => parseSubagentHooksFromYaml(hooksMap, workspaceRoot, userHome, undefined, {
				uri: URI.from({ scheme: 'vscode-remote', authority: 'remote', path }),
				format: PluginFormat.Copilot,
				targetOs,
			})[HookType.PreToolUse]?.map(hook => hook.command);

			assert.deepStrictEqual({
				linux: expand('/home/user/demo', OperatingSystem.Linux),
				windows: expand('/c:/Users/me/demo', OperatingSystem.Windows),
			}, {
				linux: ['/home/user/demo/run'],
				windows: ['c:\\Users\\me\\demo/run'],
			});
		});
	});

	suite('ChatRequestHooks.isEquals', () => {
		test('returns true for equivalent hook arrays', () => {
			const left: ChatRequestHooks = {
				[HookType.PreToolUse]: [{ command: './scripts/pre.sh', cwd: URI.file('/workspace') }],
			};
			const right: ChatRequestHooks = {
				[HookType.PreToolUse]: [{ command: './scripts/pre.sh', cwd: URI.file('/workspace') }],
			};

			assert.strictEqual(ChatRequestHooks.isEquals(left, right), true);
		});

		test('returns false for different hook commands', () => {
			const left: ChatRequestHooks = {
				[HookType.PreToolUse]: [{ command: './scripts/pre.sh' }],
			};
			const right: ChatRequestHooks = {
				[HookType.PreToolUse]: [{ command: './scripts/other.sh' }],
			};

			assert.strictEqual(ChatRequestHooks.isEquals(left, right), false);
		});
	});
});
