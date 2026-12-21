/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { join, normalize } from '../../../../../base/common/path.js';
import * as platform from '../../../../../base/common/platform.js';
import { IDebugAdapterExecutable, IConfig, IDebugSession, IAdapterManager, IDebuggerContribution, debuggerDisabledMessage } from '../../common/debug.js';
import { Debugger } from '../../common/debugger.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { URI } from '../../../../../base/common/uri.js';
import { ExecutableDebugAdapter } from '../../node/debugAdapter.js';
import { TestTextResourcePropertiesService } from '../../../../../editor/test/common/services/testTextResourcePropertiesService.js';
import { ExtensionIdentifier, IExtensionDescription, TargetPlatform } from '../../../../../platform/extensions/common/extensions.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { IJSONSchemaMap } from '../../../../../base/common/jsonSchema.js';
import { MockContextKeyService } from '../../../../../platform/keybinding/test/common/mockKeybindingService.js';

suite('Debug - Debugger', () => {
	let _debugger: Debugger;

	const extensionFolderPath = '/a/b/c/';
	const debuggerContribution: IDebuggerContribution = {
		type: 'mock',
		label: 'Mock Debug',
		program: './out/mock/mockDebug.js',
		args: ['arg1', 'arg2'],
		configurationAttributes: {
			launch: {
				required: ['program'],
				properties: {
					program: {
						'type': 'string',
						'description': 'Workspace relative path to a text file.',
						'default': 'readme.md'
					}
				}
			}
		},
		variables: null!,
		initialConfigurations: [
			{
				name: 'Mock-Debug',
				type: 'mock',
				request: 'launch',
				program: 'readme.md'
			}
		]
	};

	const extensionDescriptor0 = <IExtensionDescription>{
		id: 'adapter',
		identifier: new ExtensionIdentifier('adapter'),
		name: 'myAdapter',
		version: '1.0.0',
		publisher: 'vscode',
		extensionLocation: URI.file(extensionFolderPath),
		isBuiltin: false,
		isUserBuiltin: false,
		isUnderDevelopment: false,
		engines: null!,
		targetPlatform: TargetPlatform.UNDEFINED,
		contributes: {
			'debuggers': [
				debuggerContribution
			]
		},
		enabledApiProposals: undefined,
		preRelease: false,
	};

	const extensionDescriptor1 = {
		id: 'extension1',
		identifier: new ExtensionIdentifier('extension1'),
		name: 'extension1',
		version: '1.0.0',
		publisher: 'vscode',
		extensionLocation: URI.file('/e1/b/c/'),
		isBuiltin: false,
		isUserBuiltin: false,
		isUnderDevelopment: false,
		engines: null!,
		targetPlatform: TargetPlatform.UNDEFINED,
		contributes: {
			'debuggers': [
				{
					type: 'mock',
					runtime: 'runtime',
					runtimeArgs: ['rarg'],
					program: 'mockprogram',
					args: ['parg']
				}
			]
		},
		enabledApiProposals: undefined,
		preRelease: false,
	};

	const extensionDescriptor2 = {
		id: 'extension2',
		identifier: new ExtensionIdentifier('extension2'),
		name: 'extension2',
		version: '1.0.0',
		publisher: 'vscode',
		extensionLocation: URI.file('/e2/b/c/'),
		isBuiltin: false,
		isUserBuiltin: false,
		isUnderDevelopment: false,
		engines: null!,
		targetPlatform: TargetPlatform.UNDEFINED,
		contributes: {
			'debuggers': [
				{
					type: 'mock',
					win: {
						runtime: 'winRuntime',
						program: 'winProgram'
					},
					linux: {
						runtime: 'linuxRuntime',
						program: 'linuxProgram'
					},
					osx: {
						runtime: 'osxRuntime',
						program: 'osxProgram'
					}
				}
			]
		},
		enabledApiProposals: undefined,
		preRelease: false,
	};


	const adapterManager = <IAdapterManager>{
		getDebugAdapterDescriptor(session: IDebugSession, config: IConfig): Promise<IDebugAdapterExecutable | undefined> {
			return Promise.resolve(undefined);
		}
	};

	ensureNoDisposablesAreLeakedInTestSuite();

	const configurationService = new TestConfigurationService();
	const testResourcePropertiesService = new TestTextResourcePropertiesService(configurationService);

	setup(() => {
		_debugger = new Debugger(adapterManager, debuggerContribution, extensionDescriptor0, configurationService, testResourcePropertiesService, undefined!, undefined!, undefined!, undefined!, undefined!, undefined!);
	});

	teardown(() => {
		_debugger = null!;
	});

	test('attributes', () => {
		assert.strictEqual(_debugger.type, debuggerContribution.type);
		assert.strictEqual(_debugger.label, debuggerContribution.label);

		const ae = ExecutableDebugAdapter.platformAdapterExecutable([extensionDescriptor0], 'mock');

		assert.strictEqual(ae!.command, join(extensionFolderPath, debuggerContribution.program!));
		assert.deepStrictEqual(ae!.args, debuggerContribution.args);
	});

	test('merge platform specific attributes', function () {
		if (!process.versions.electron) {
			this.skip(); //TODO@debug this test fails when run in node.js environments
		}
		const ae = ExecutableDebugAdapter.platformAdapterExecutable([extensionDescriptor1, extensionDescriptor2], 'mock')!;
		assert.strictEqual(ae.command, platform.isLinux ? 'linuxRuntime' : (platform.isMacintosh ? 'osxRuntime' : 'winRuntime'));
		const xprogram = platform.isLinux ? 'linuxProgram' : (platform.isMacintosh ? 'osxProgram' : 'winProgram');
		assert.deepStrictEqual(ae.args, ['rarg', normalize('/e2/b/c/') + xprogram, 'parg']);
	});

	test('initial config file content', () => {

		const expected = ['{',
			'	// Use IntelliSense to learn about possible attributes.',
			'	// Hover to view descriptions of existing attributes.',
			'	// For more information, visit: https://go.microsoft.com/fwlink/?linkid=830387',
			'	"version": "0.2.0",',
			'	"configurations": [',
			'		{',
			'			"name": "Mock-Debug",',
			'			"type": "mock",',
			'			"request": "launch",',
			'			"program": "readme.md"',
			'		}',
			'	]',
			'}'].join(testResourcePropertiesService.getEOL(URI.file('somefile')));

		return _debugger.getInitialConfigurationContent().then(content => {
			assert.strictEqual(content, expected);
		}, err => assert.fail(err));
	});

	test('getSchemaAttributes logs malformed properties and ignores them', () => {
		let warningMessage: string | undefined;
		const logService = new class extends NullLogService {
			override warn(message: string): void {
				warningMessage = message;
			}
		}();

		const malformedContribution: IDebuggerContribution = {
			...debuggerContribution,
			configurationAttributes: {
				launch: {
					properties: {
						valid: { type: 'string' },
						malformed: 'integer' as never
					}
				}
			}
		};
		const malformedDebugger = new Debugger(adapterManager, malformedContribution, extensionDescriptor0, configurationService, testResourcePropertiesService, undefined!, undefined!, undefined!, undefined!, undefined!, logService);
		const definitions: IJSONSchemaMap = { common: { properties: {} } };

		const attributes = malformedDebugger.getSchemaAttributes(definitions);

		assert.ok(attributes);
		assert.strictEqual(attributes![0].properties?.['valid'].type, 'string');
		assert.strictEqual(attributes![0].properties?.['malformed'], 'integer');
		assert.ok(warningMessage);
		assert.match(warningMessage, /^Ignoring malformed debug configuration schema properties for type 'mock': malformed$/);
	});

	test('getSchemaAttributes does not warn about a debugger unsupported in this environment', () => {
		const contextKeyService = new MockContextKeyService();
		const disabledDebugger = new Debugger(adapterManager, { ...debuggerContribution, when: 'false' }, extensionDescriptor0, configurationService, testResourcePropertiesService, undefined!, undefined!, undefined!, contextKeyService, undefined!, new NullLogService());

		const typeSchema = disabledDebugger.getSchemaAttributes({ common: { properties: {} } })![0].properties!['type'];

		assert.deepStrictEqual({ description: typeSchema.description, deprecationMessage: typeSchema.deprecationMessage }, { description: debuggerDisabledMessage('mock'), deprecationMessage: undefined });
	});

	test('getSchemaAttributes accepts variables in enum properties', () => {
		const enumContribution: IDebuggerContribution = {
			...debuggerContribution,
			configurationAttributes: {
				launch: {
					properties: {
						console: { type: 'string', description: 'Console', enum: ['a', 'b'], enumDescriptions: ['A', 'B'], anyOf: [{ minLength: 2 }] }
					}
				}
			}
		};
		const enumDebugger = new Debugger(adapterManager, enumContribution, extensionDescriptor0, configurationService, testResourcePropertiesService, undefined!, undefined!, undefined!, undefined!, undefined!, new NullLogService());

		const attributes = enumDebugger.getSchemaAttributes({ common: { properties: {} } });

		const consoleSchema = attributes![0].properties!['console'];
		assert.deepStrictEqual({ type: consoleSchema.type, enum: consoleSchema.enum, anyOf: consoleSchema.anyOf }, {
			type: 'string',
			enum: undefined,
			anyOf: [
				{ enum: ['a', 'b'], enumDescriptions: ['A', 'B'], markdownEnumDescriptions: undefined, anyOf: [{ minLength: 2 }] },
				{ type: 'string', pattern: '\\$\\{[^}]+\\}' }
			]
		});
		assert.deepStrictEqual(attributes![0].properties!['type'].enum, ['mock']);
	});

	test('configurationSnippets preserve snippet variables and escape launch variables by syntax', () => {
		const snippetDebugger = new Debugger(adapterManager, {
			...debuggerContribution,
			configurationSnippets: [{
				label: 'Mock',
				body: {
					name: '${1:Mock}',
					program: '${command:pickProgram}',
					args: ['${workspaceFolder}/${2:file}'],
					choice: '${1|${workspaceFolder}/a,${workspaceFolder}/b|}',
					default: '${1:${workspaceFolder}/app}',
					filename: '${TM_FILENAME_BASE}',
					year: '${CURRENT_YEAR}',
					cwd: '^"\\${workspaceFolder}"',
					port: 9229
				}
			}]
		}, extensionDescriptor0, configurationService, testResourcePropertiesService, undefined!, undefined!, undefined!, undefined!, undefined!, new NullLogService());

		const body = snippetDebugger.configurationSnippets![0].body;
		assert.deepStrictEqual(body, {
			name: '${1:Mock}',
			program: '^"\\${command:pickProgram}"',
			args: ['^"\\${workspaceFolder}/${2:file}"'],
			choice: '${1|${workspaceFolder}/a,${workspaceFolder}/b|}',
			default: '^"${1:\\${workspaceFolder\\}/app}"',
			filename: '${TM_FILENAME_BASE}',
			year: '${CURRENT_YEAR}',
			cwd: '^"\\${workspaceFolder}"',
			port: 9229
		});
	});
});
