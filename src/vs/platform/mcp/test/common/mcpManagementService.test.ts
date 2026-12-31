/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { upcastPartial } from '../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { Schemas } from '../../../../base/common/network.js';
import { AbstractCommonMcpManagementService, AbstractMcpResourceManagementService, McpManagementService, McpUserResourceManagementService } from '../../common/mcpManagementService.js';
import { GalleryMcpServerStatus, IAllowedMcpServersService, IGalleryMcpServer, IGalleryMcpServerConfiguration, IInstallableMcpServer, ILocalMcpServer, IMcpGalleryService, IMcpServerInput, InstallOptions, RegistryType, TransportType, UninstallOptions } from '../../common/mcpManagement.js';
import { IMcpSandboxConfiguration, McpServerType, McpServerVariableType, IMcpServerConfiguration, IMcpServerVariable } from '../../common/mcpPlatformTypes.js';
import { IMarkdownString, MarkdownString } from '../../../../base/common/htmlContent.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { URI } from '../../../../base/common/uri.js';
import { ConfigurationTarget } from '../../../configuration/common/configuration.js';
import { FileService } from '../../../files/common/fileService.js';
import { createInMemoryFileService } from '../../../files/test/common/inMemoryFileService.js';
import { NullLogService } from '../../../log/common/log.js';
import { McpResourceScannerService } from '../../common/mcpResourceScannerService.js';
import { UriIdentityService } from '../../../uriIdentity/common/uriIdentityService.js';
import { IEnvironmentService } from '../../../environment/common/environment.js';
import { McpResourceFormat } from '../../common/mcpWorkspaceConfiguration.js';
import { IInstantiationService } from '../../../instantiation/common/instantiation.js';
import { DidChangeProfilesEvent, IUserDataProfile, IUserDataProfilesService } from '../../../userDataProfile/common/userDataProfile.js';

class TestLogService extends NullLogService {
	readonly errors: string[] = [];

	override error(message: string | Error, ...args: unknown[]): void {
		this.errors.push([message, ...args].join(' '));
	}
}

class TestMcpManagementService extends AbstractCommonMcpManagementService {

	override onInstallMcpServer = Event.None;
	override onDidInstallMcpServers = Event.None;
	override onDidUpdateMcpServers = Event.None;
	override onUninstallMcpServer = Event.None;
	override onDidUninstallMcpServer = Event.None;

	override getInstalled(mcpResource?: URI): Promise<ILocalMcpServer[]> {
		throw new Error('Method not implemented.');
	}
	override install(server: IInstallableMcpServer, options?: InstallOptions): Promise<ILocalMcpServer> {
		throw new Error('Method not implemented.');
	}
	override installFromGallery(server: IGalleryMcpServer, options?: InstallOptions): Promise<ILocalMcpServer> {
		throw new Error('Method not implemented.');
	}
	override updateMetadata(local: ILocalMcpServer, server: IGalleryMcpServer, profileLocation?: URI): Promise<ILocalMcpServer> {
		throw new Error('Method not implemented.');
	}
	override uninstall(server: ILocalMcpServer, options?: UninstallOptions): Promise<void> {
		throw new Error('Method not implemented.');
	}

	override canInstall(server: IGalleryMcpServer | IInstallableMcpServer): true | IMarkdownString {
		throw new Error('Not supported');
	}
}

class TestMcpResourceManagementService extends AbstractMcpResourceManagementService {
	constructor(mcpResource: URI, fileService: FileService, uriIdentityService: UriIdentityService, mcpResourceScannerService: McpResourceScannerService, allowedMcpServersService: IAllowedMcpServersService = { _serviceBrand: undefined, onDidChangeAllowedMcpServers: Event.None, hasManagedAllowlist: false, isAllowed: () => true, isServerAllowedBeforeResolution: () => true, isServerAllowed: () => true, getServerPolicyVariableValues: () => [] }) {
		super(
			mcpResource,
			ConfigurationTarget.USER,
			McpResourceFormat.Vscode,
			{} as IMcpGalleryService,
			fileService,
			uriIdentityService,
			new NullLogService(),
			mcpResourceScannerService,
			allowedMcpServersService,
		);
	}

	public reload(source?: IGalleryMcpServer): Promise<void> {
		return this.updateLocal(source);
	}

	override canInstall(_server: IGalleryMcpServer | IInstallableMcpServer): true | IMarkdownString {
		throw new Error('Not supported');
	}

	protected override getLocalServerInfo(_name: string, _mcpServerConfig: IMcpServerConfiguration) {
		return Promise.resolve(undefined);
	}

	protected override installFromUri(_uri: URI): Promise<ILocalMcpServer> {
		throw new Error('Not supported');
	}

	override installFromGallery(_server: IGalleryMcpServer, _options?: InstallOptions): Promise<ILocalMcpServer> {
		throw new Error('Not supported');
	}

	override updateMetadata(_local: ILocalMcpServer, _server: IGalleryMcpServer): Promise<ILocalMcpServer> {
		throw new Error('Not supported');
	}
}

class TestMcpUserResourceManagementService extends McpUserResourceManagementService {
	public override getLocation(name: string, version?: string): URI {
		return super.getLocation(name, version);
	}

	public updateMetadataFromGalleryForTest(gallery: IGalleryMcpServer): Promise<IGalleryMcpServerConfiguration> {
		return this.updateMetadataFromGallery(gallery);
	}
}

suite('McpManagementService - getMcpServerConfigurationFromManifest', () => {
	let service: TestMcpManagementService;

	setup(() => {
		service = new TestMcpManagementService(new NullLogService());
	});

	teardown(() => {
		service.dispose();
	});

	ensureNoDisposablesAreLeakedInTestSuite();

	suite('NPM Package Tests', () => {
		test('required and secret environment variables without descriptions remain inputs', () => {
			const manifest: IGalleryMcpServerConfiguration = {
				packages: [{
					registryType: RegistryType.NODE,
					identifier: '@example/server',
					transport: { type: TransportType.STDIO },
					environmentVariables: [
						{ name: 'REQUIRED', isRequired: true },
						{ name: 'SECRET', isSecret: true },
					],
				}],
			};
			const result = service.getMcpServerConfigurationFromManifest(manifest, RegistryType.NODE);
			assert.deepStrictEqual(result.mcpServerConfiguration, {
				config: {
					type: McpServerType.LOCAL,
					command: 'npx',
					args: ['@example/server'],
					env: { REQUIRED: '${input:REQUIRED}', SECRET: '${input:SECRET}' },
				},
				inputs: [
					{ id: 'REQUIRED', type: McpServerVariableType.PROMPT, description: '', password: false, default: undefined, options: undefined },
					{ id: 'SECRET', type: McpServerVariableType.PROMPT, description: '', password: true, default: undefined, options: undefined },
				],
			});
		});

		test('basic NPM package configuration', () => {
			const manifest: IGalleryMcpServerConfiguration = {
				packages: [{
					registryType: RegistryType.NODE,
					identifier: '@modelcontextprotocol/server-brave-search',
					transport: { type: TransportType.STDIO },
					version: '1.0.2',
					environmentVariables: [{
						name: 'BRAVE_API_KEY',
						value: 'test-key'
					}]
				}]
			};

			const result = service.getMcpServerConfigurationFromManifest(manifest, RegistryType.NODE);

			assert.strictEqual(result.mcpServerConfiguration.config.type, McpServerType.LOCAL);
			if (result.mcpServerConfiguration.config.type === McpServerType.LOCAL) {
				assert.strictEqual(result.mcpServerConfiguration.config.command, 'npx');
				assert.deepStrictEqual(result.mcpServerConfiguration.config.args, ['@modelcontextprotocol/server-brave-search@1.0.2']);
				assert.deepStrictEqual(result.mcpServerConfiguration.config.env, { 'BRAVE_API_KEY': 'test-key' });
			}
			assert.strictEqual(result.mcpServerConfiguration.inputs, undefined);
		});

		test('NPM package with custom registry URL', () => {
			const manifest: IGalleryMcpServerConfiguration = {
				packages: [{
					registryType: RegistryType.NODE,
					registryBaseUrl: 'https://custom-registry.example.com',
					identifier: '@company/internal-package',
					transport: { type: TransportType.STDIO },
					version: '2.1.0'
				}]
			};

			const result = service.getMcpServerConfigurationFromManifest(manifest, RegistryType.NODE);

			assert.strictEqual(result.mcpServerConfiguration.config.type, McpServerType.LOCAL);
			if (result.mcpServerConfiguration.config.type === McpServerType.LOCAL) {
				assert.strictEqual(result.mcpServerConfiguration.config.command, 'npx');
				assert.deepStrictEqual(result.mcpServerConfiguration.config.args, [
					'--registry', 'https://custom-registry.example.com',
					'@company/internal-package@2.1.0'
				]);
			}
		});

		test('NPM package without version', () => {
			const manifest: IGalleryMcpServerConfiguration = {
				packages: [{
					registryType: RegistryType.NODE,
					identifier: '@modelcontextprotocol/everything',
					version: '',
					transport: { type: TransportType.STDIO }
				}]
			};

			const result = service.getMcpServerConfigurationFromManifest(manifest, RegistryType.NODE);

			assert.strictEqual(result.mcpServerConfiguration.config.type, McpServerType.LOCAL);
			if (result.mcpServerConfiguration.config.type === McpServerType.LOCAL) {
				assert.strictEqual(result.mcpServerConfiguration.config.command, 'npx');
				assert.deepStrictEqual(result.mcpServerConfiguration.config.args, ['@modelcontextprotocol/everything']);
			}
		});

		test('NPM package with environment variables containing variables', () => {
			const manifest: IGalleryMcpServerConfiguration = {
				packages: [{
					registryType: RegistryType.NODE,
					transport: { type: TransportType.STDIO },
					identifier: 'test-server',
					version: '1.0.0',
					environmentVariables: [{
						name: 'API_KEY',
						value: 'key-{api_token}',
						variables: {
							api_token: {
								description: 'Your API token',
								isSecret: true,
								isRequired: true
							}
						}
					}]
				}]
			};

			const result = service.getMcpServerConfigurationFromManifest(manifest, RegistryType.NODE);

			assert.strictEqual(result.mcpServerConfiguration.config.type, McpServerType.LOCAL);
			if (result.mcpServerConfiguration.config.type === McpServerType.LOCAL) {
				assert.deepStrictEqual(result.mcpServerConfiguration.config.env, { 'API_KEY': 'key-${input:api_token}' });
			}
			assert.strictEqual(result.mcpServerConfiguration.inputs?.length, 1);
			assert.strictEqual(result.mcpServerConfiguration.inputs?.[0].id, 'api_token');
			assert.strictEqual(result.mcpServerConfiguration.inputs?.[0].type, McpServerVariableType.PROMPT);
			assert.strictEqual(result.mcpServerConfiguration.inputs?.[0].description, 'Your API token');
			assert.strictEqual(result.mcpServerConfiguration.inputs?.[0].password, true);
		});

		test('environment variable with empty value should create input variable (GitHub issue #266106)', () => {
			const manifest: IGalleryMcpServerConfiguration = {
				packages: [{
					registryType: RegistryType.NODE,
					transport: { type: TransportType.STDIO },
					identifier: '@modelcontextprotocol/server-brave-search',
					version: '1.0.2',
					environmentVariables: [{
						name: 'BRAVE_API_KEY',
						value: '', // Empty value should create input variable
						description: 'Brave Search API Key',
						isRequired: true,
						isSecret: true
					}]
				}]
			};

			const result = service.getMcpServerConfigurationFromManifest(manifest, RegistryType.NODE);

			// BUG: Currently this creates env with empty string instead of input variable
			// Should create an input variable since no meaningful value is provided
			assert.strictEqual(result.mcpServerConfiguration.inputs?.length, 1);
			assert.strictEqual(result.mcpServerConfiguration.inputs?.[0].id, 'BRAVE_API_KEY');
			assert.strictEqual(result.mcpServerConfiguration.inputs?.[0].description, 'Brave Search API Key');
			assert.strictEqual(result.mcpServerConfiguration.inputs?.[0].password, true);
			assert.strictEqual(result.mcpServerConfiguration.inputs?.[0].type, McpServerVariableType.PROMPT);

			// Environment should use input variable interpolation
			if (result.mcpServerConfiguration.config.type === McpServerType.LOCAL) {
				assert.deepStrictEqual(result.mcpServerConfiguration.config.env, { 'BRAVE_API_KEY': '${input:BRAVE_API_KEY}' });
			}
		});

		test('environment variable with choices but empty value should create pick input (GitHub issue #266106)', () => {
			const manifest: IGalleryMcpServerConfiguration = {
				packages: [{
					registryType: RegistryType.NODE,
					transport: { type: TransportType.STDIO },
					identifier: 'test-server',
					version: '1.0.0',
					environmentVariables: [{
						name: 'SSL_MODE',
						value: '', // Empty value should create input variable
						description: 'SSL connection mode',
						default: 'prefer',
						choices: ['disable', 'prefer', 'require']
					}]
				}]
			};

			const result = service.getMcpServerConfigurationFromManifest(manifest, RegistryType.NODE);

			// BUG: Currently this creates env with empty string instead of input variable
			// Should create a pick input variable since choices are provided
			assert.strictEqual(result.mcpServerConfiguration.inputs?.length, 1);
			assert.strictEqual(result.mcpServerConfiguration.inputs?.[0].id, 'SSL_MODE');
			assert.strictEqual(result.mcpServerConfiguration.inputs?.[0].description, 'SSL connection mode');
			assert.strictEqual(result.mcpServerConfiguration.inputs?.[0].default, 'prefer');
			assert.strictEqual(result.mcpServerConfiguration.inputs?.[0].type, McpServerVariableType.PICK);
			assert.deepStrictEqual(result.mcpServerConfiguration.inputs?.[0].options, ['disable', 'prefer', 'require']);

			// Environment should use input variable interpolation
			if (result.mcpServerConfiguration.config.type === McpServerType.LOCAL) {
				assert.deepStrictEqual(result.mcpServerConfiguration.config.env, { 'SSL_MODE': '${input:SSL_MODE}' });
			}
		});

		test('NPM package with package arguments', () => {
			const manifest: IGalleryMcpServerConfiguration = {
				packages: [{
					registryType: RegistryType.NODE,
					transport: { type: TransportType.STDIO },
					identifier: 'snyk',
					version: '1.1298.0',
					packageArguments: [
						{ type: 'positional', value: 'mcp', valueHint: 'command', isRepeated: false },
						{
							type: 'named',
							name: '-t',
							value: 'stdio',
							isRepeated: false
						}
					]
				}]
			};

			const result = service.getMcpServerConfigurationFromManifest(manifest, RegistryType.NODE);

			assert.strictEqual(result.mcpServerConfiguration.config.type, McpServerType.LOCAL);
			if (result.mcpServerConfiguration.config.type === McpServerType.LOCAL) {
				assert.deepStrictEqual(result.mcpServerConfiguration.config.args, ['snyk@1.1298.0', 'mcp', '-t', 'stdio']);
			}
		});
	});

	suite('Python Package Tests', () => {
		test('basic Python package configuration', () => {
			const manifest: IGalleryMcpServerConfiguration = {
				packages: [{
					registryType: RegistryType.PYTHON,
					transport: { type: TransportType.STDIO },
					identifier: 'weather-mcp-server',
					version: '0.5.0',
					environmentVariables: [{
						name: 'WEATHER_API_KEY',
						value: 'test-key'
					}, {
						name: 'WEATHER_UNITS',
						value: 'celsius'
					}]
				}]
			};

			const result = service.getMcpServerConfigurationFromManifest(manifest, RegistryType.PYTHON);

			assert.strictEqual(result.mcpServerConfiguration.config.type, McpServerType.LOCAL);
			if (result.mcpServerConfiguration.config.type === McpServerType.LOCAL) {
				assert.strictEqual(result.mcpServerConfiguration.config.command, 'uvx');
				assert.deepStrictEqual(result.mcpServerConfiguration.config.args, ['weather-mcp-server@0.5.0']);
				assert.deepStrictEqual(result.mcpServerConfiguration.config.env, {
					'WEATHER_API_KEY': 'test-key',
					'WEATHER_UNITS': 'celsius'
				});
			}
		});

		test('Python package with custom registry URL', () => {
			const manifest: IGalleryMcpServerConfiguration = {
				packages: [{
					registryType: RegistryType.PYTHON,
					registryBaseUrl: 'https://custom-pypi.example.com/simple',
					transport: { type: TransportType.STDIO },
					identifier: 'internal-python-server',
					version: '1.2.3'
				}]
			};

			const result = service.getMcpServerConfigurationFromManifest(manifest, RegistryType.PYTHON);

			assert.strictEqual(result.mcpServerConfiguration.config.type, McpServerType.LOCAL);
			if (result.mcpServerConfiguration.config.type === McpServerType.LOCAL) {
				assert.strictEqual(result.mcpServerConfiguration.config.command, 'uvx');
				assert.deepStrictEqual(result.mcpServerConfiguration.config.args, [
					'--index-url', 'https://custom-pypi.example.com/simple',
					'internal-python-server@1.2.3'
				]);
			}
		});

		test('Python package without version', () => {
			const manifest: IGalleryMcpServerConfiguration = {
				packages: [{
					registryType: RegistryType.PYTHON,
					transport: { type: TransportType.STDIO },
					identifier: 'weather-mcp-server',
					version: ''
				}]
			};

			const result = service.getMcpServerConfigurationFromManifest(manifest, RegistryType.PYTHON);

			if (result.mcpServerConfiguration.config.type === McpServerType.LOCAL) {
				assert.deepStrictEqual(result.mcpServerConfiguration.config.args, ['weather-mcp-server']);
			}
		});
	});

	suite('Docker Package Tests', () => {
		test('basic Docker package configuration', () => {
			const manifest: IGalleryMcpServerConfiguration = {
				packages: [{
					registryType: RegistryType.DOCKER,
					transport: { type: TransportType.STDIO },
					identifier: 'mcp/filesystem',
					version: '1.0.2',
					runtimeArguments: [{
						type: 'named',
						name: '--mount',
						value: 'type=bind,src=/host/path,dst=/container/path',
						isRepeated: false
					}],
					environmentVariables: [{
						name: 'LOG_LEVEL',
						value: 'info'
					}],
					packageArguments: [{
						type: 'positional',
						value: '/project',
						valueHint: 'directory',
						isRepeated: false
					}]
				}]
			};

			const result = service.getMcpServerConfigurationFromManifest(manifest, RegistryType.DOCKER);

			assert.strictEqual(result.mcpServerConfiguration.config.type, McpServerType.LOCAL);
			if (result.mcpServerConfiguration.config.type === McpServerType.LOCAL) {
				assert.strictEqual(result.mcpServerConfiguration.config.command, 'docker');
				assert.deepStrictEqual(result.mcpServerConfiguration.config.args, [
					'run', '-i', '--rm',
					'--mount', 'type=bind,src=/host/path,dst=/container/path',
					'-e', 'LOG_LEVEL',
					'mcp/filesystem:1.0.2',
					'/project'
				]);
				assert.deepStrictEqual(result.mcpServerConfiguration.config.env, { 'LOG_LEVEL': 'info' });
			}
		});

		test('Docker package with custom registry URL', () => {
			const manifest: IGalleryMcpServerConfiguration = {
				packages: [{
					registryType: RegistryType.DOCKER,
					registryBaseUrl: 'registry.company.com',
					transport: { type: TransportType.STDIO },
					identifier: 'internal/mcp-server',
					version: '3.2.1'
				}]
			};

			const result = service.getMcpServerConfigurationFromManifest(manifest, RegistryType.DOCKER);

			assert.strictEqual(result.mcpServerConfiguration.config.type, McpServerType.LOCAL);
			if (result.mcpServerConfiguration.config.type === McpServerType.LOCAL) {
				assert.strictEqual(result.mcpServerConfiguration.config.command, 'docker');
				assert.deepStrictEqual(result.mcpServerConfiguration.config.args, [
					'run', '-i', '--rm',
					'registry.company.com/internal/mcp-server:3.2.1'
				]);
			}
		});

		test('Docker package with variables in runtime arguments', () => {
			const manifest: IGalleryMcpServerConfiguration = {
				packages: [{
					registryType: RegistryType.DOCKER,
					transport: { type: TransportType.STDIO },
					identifier: 'example/database-manager-mcp',
					version: '3.1.0',
					runtimeArguments: [{
						type: 'named',
						name: '-e',
						value: 'DB_TYPE={db_type}',
						isRepeated: false,
						variables: {
							db_type: {
								description: 'Type of database',
								choices: ['postgres', 'mysql', 'mongodb', 'redis'],
								isRequired: true
							}
						}
					}]
				}]
			};

			const result = service.getMcpServerConfigurationFromManifest(manifest, RegistryType.DOCKER);

			assert.strictEqual(result.mcpServerConfiguration.config.type, McpServerType.LOCAL);
			if (result.mcpServerConfiguration.config.type === McpServerType.LOCAL) {
				assert.deepStrictEqual(result.mcpServerConfiguration.config.args, [
					'run', '-i', '--rm',
					'-e', 'DB_TYPE=${input:db_type}',
					'example/database-manager-mcp:3.1.0'
				]);
			}
			assert.strictEqual(result.mcpServerConfiguration.inputs?.length, 1);
			assert.strictEqual(result.mcpServerConfiguration.inputs?.[0].id, 'db_type');
			assert.strictEqual(result.mcpServerConfiguration.inputs?.[0].type, McpServerVariableType.PICK);
			assert.deepStrictEqual(result.mcpServerConfiguration.inputs?.[0].options, ['postgres', 'mysql', 'mongodb', 'redis']);
		});

		test('Docker package arguments without values should create input variables (GitHub issue #266106)', () => {
			const manifest: IGalleryMcpServerConfiguration = {
				packages: [{
					registryType: RegistryType.DOCKER,
					transport: { type: TransportType.STDIO },
					identifier: 'example/database-manager-mcp',
					version: '3.1.0',
					packageArguments: [{
						type: 'named',
						name: '--host',
						description: 'Database host',
						default: 'localhost',
						isRequired: true,
						isRepeated: false
						// Note: No 'value' field - should create input variable
					}, {
						type: 'positional',
						valueHint: 'database_name',
						description: 'Name of the database to connect to',
						isRequired: true,
						isRepeated: false
						// Note: No 'value' field - should create input variable
					}]
				}]
			};

			const result = service.getMcpServerConfigurationFromManifest(manifest, RegistryType.DOCKER);

			// BUG: Currently named args without value are ignored, positional uses value_hint as literal
			// Should create input variables for both arguments
			assert.strictEqual(result.mcpServerConfiguration.inputs?.length, 2);

			const hostInput = result.mcpServerConfiguration.inputs?.find((i: IMcpServerVariable) => i.id === 'host');
			assert.strictEqual(hostInput?.description, 'Database host');
			assert.strictEqual(hostInput?.default, 'localhost');
			assert.strictEqual(hostInput?.type, McpServerVariableType.PROMPT);

			const dbNameInput = result.mcpServerConfiguration.inputs?.find((i: IMcpServerVariable) => i.id === 'database_name');
			assert.strictEqual(dbNameInput?.description, 'Name of the database to connect to');
			assert.strictEqual(dbNameInput?.type, McpServerVariableType.PROMPT);

			// Args should use input variable interpolation
			if (result.mcpServerConfiguration.config.type === McpServerType.LOCAL) {
				assert.deepStrictEqual(result.mcpServerConfiguration.config.args, [
					'run', '-i', '--rm',
					'example/database-manager-mcp:3.1.0',
					'--host', '${input:host}',
					'${input:database_name}'
				]);
			}
		});

		test('Docker Hub backward compatibility', () => {
			const manifest: IGalleryMcpServerConfiguration = {
				packages: [{
					registryType: RegistryType.DOCKER,
					identifier: 'example/test-image',
					transport: { type: TransportType.STDIO },
					version: '1.0.0'
				}]
			};

			const result = service.getMcpServerConfigurationFromManifest(manifest, RegistryType.DOCKER);

			assert.strictEqual(result.mcpServerConfiguration.config.type, McpServerType.LOCAL);
			if (result.mcpServerConfiguration.config.type === McpServerType.LOCAL) {
				assert.strictEqual(result.mcpServerConfiguration.config.command, 'docker');
				assert.deepStrictEqual(result.mcpServerConfiguration.config.args, [
					'run', '-i', '--rm',
					'example/test-image:1.0.0'
				]);
			}
		});
	});

	suite('NuGet Package Tests', () => {
		test('basic NuGet package configuration', () => {
			const manifest: IGalleryMcpServerConfiguration = {
				packages: [{
					registryType: RegistryType.NUGET,
					transport: { type: TransportType.STDIO },
					identifier: 'Knapcode.SampleMcpServer',
					version: '0.5.0',
					environmentVariables: [{
						name: 'WEATHER_CHOICES',
						value: 'sunny,cloudy,rainy'
					}]
				}]
			};

			const result = service.getMcpServerConfigurationFromManifest(manifest, RegistryType.NUGET);

			assert.strictEqual(result.mcpServerConfiguration.config.type, McpServerType.LOCAL);
			if (result.mcpServerConfiguration.config.type === McpServerType.LOCAL) {
				assert.strictEqual(result.mcpServerConfiguration.config.command, 'dnx');
				assert.deepStrictEqual(result.mcpServerConfiguration.config.args, ['Knapcode.SampleMcpServer@0.5.0', '--yes']);
				assert.deepStrictEqual(result.mcpServerConfiguration.config.env, { 'WEATHER_CHOICES': 'sunny,cloudy,rainy' });
			}
		});

		test('NuGet package with custom registry URL', () => {
			const manifest: IGalleryMcpServerConfiguration = {
				packages: [{
					registryType: RegistryType.NUGET,
					registryBaseUrl: 'https://nuget.company.com/v3/index.json',
					transport: { type: TransportType.STDIO },
					identifier: 'Company.Internal.McpServer',
					version: '4.5.6'
				}]
			};

			const result = service.getMcpServerConfigurationFromManifest(manifest, RegistryType.NUGET);

			assert.strictEqual(result.mcpServerConfiguration.config.type, McpServerType.LOCAL);
			if (result.mcpServerConfiguration.config.type === McpServerType.LOCAL) {
				assert.strictEqual(result.mcpServerConfiguration.config.command, 'dnx');
				assert.deepStrictEqual(result.mcpServerConfiguration.config.args, [
					'Company.Internal.McpServer@4.5.6',
					'--yes',
					'--source', 'https://nuget.company.com/v3/index.json'
				]);
			}
		});

		test('NuGet package with package arguments', () => {
			const manifest: IGalleryMcpServerConfiguration = {
				packages: [{
					registryType: RegistryType.NUGET,
					transport: { type: TransportType.STDIO },
					identifier: 'Knapcode.SampleMcpServer',
					version: '0.4.0-beta',
					packageArguments: [{
						type: 'positional',
						value: 'mcp',
						valueHint: 'command',
						isRepeated: false
					}, {
						type: 'positional',
						value: 'start',
						valueHint: 'action',
						isRepeated: false
					}]
				}]
			};

			const result = service.getMcpServerConfigurationFromManifest(manifest, RegistryType.NUGET);

			if (result.mcpServerConfiguration.config.type === McpServerType.LOCAL) {
				assert.deepStrictEqual(result.mcpServerConfiguration.config.args, [
					'Knapcode.SampleMcpServer@0.4.0-beta',
					'--yes',
					'--',
					'mcp',
					'start'
				]);
			}
		});
	});

	suite('Remote Server Tests', () => {
		test('SSE remote server configuration', () => {
			const manifest: IGalleryMcpServerConfiguration = {
				remotes: [{
					type: TransportType.SSE,
					url: 'http://mcp-fs.anonymous.modelcontextprotocol.io/sse'
				}]
			};

			const result = service.getMcpServerConfigurationFromManifest(manifest, RegistryType.REMOTE);

			assert.strictEqual(result.mcpServerConfiguration.config.type, McpServerType.REMOTE);
			if (result.mcpServerConfiguration.config.type === McpServerType.REMOTE) {
				assert.strictEqual(result.mcpServerConfiguration.config.url, 'http://mcp-fs.anonymous.modelcontextprotocol.io/sse');
				assert.strictEqual(result.mcpServerConfiguration.config.headers, undefined);
			}
		});

		test('SSE remote server with headers and variables', () => {
			const manifest: IGalleryMcpServerConfiguration = {
				remotes: [{
					type: TransportType.SSE,
					url: 'https://mcp.anonymous.modelcontextprotocol.io/sse',
					headers: [{
						name: 'X-API-Key',
						value: '{api_key}',
						variables: {
							api_key: {
								description: 'API key for authentication',
								isRequired: true,
								isSecret: true
							}
						}
					}, {
						name: 'X-Region',
						value: 'us-east-1'
					}]
				}]
			};

			const result = service.getMcpServerConfigurationFromManifest(manifest, RegistryType.REMOTE);

			assert.strictEqual(result.mcpServerConfiguration.config.type, McpServerType.REMOTE);
			if (result.mcpServerConfiguration.config.type === McpServerType.REMOTE) {
				assert.deepStrictEqual(result.mcpServerConfiguration.config.headers, {
					'X-API-Key': '${input:api_key}',
					'X-Region': 'us-east-1'
				});
			}
			assert.strictEqual(result.mcpServerConfiguration.inputs?.length, 1);
			assert.strictEqual(result.mcpServerConfiguration.inputs?.[0].id, 'api_key');
			assert.strictEqual(result.mcpServerConfiguration.inputs?.[0].password, true);
		});

		test('streamable HTTP remote server', () => {
			const manifest: IGalleryMcpServerConfiguration = {
				remotes: [{
					type: TransportType.STREAMABLE_HTTP,
					url: 'https://mcp.anonymous.modelcontextprotocol.io/http'
				}]
			};

			const result = service.getMcpServerConfigurationFromManifest(manifest, RegistryType.REMOTE);

			assert.strictEqual(result.mcpServerConfiguration.config.type, McpServerType.REMOTE);
			if (result.mcpServerConfiguration.config.type === McpServerType.REMOTE) {
				assert.strictEqual(result.mcpServerConfiguration.config.url, 'https://mcp.anonymous.modelcontextprotocol.io/http');
			}
		});

		test('streamable HTTP remote server with URL variables', () => {
			const environmentVariable = {
				description: 'Your Dynatrace environment ID',
				isRequired: true,
				format: 'string' as const
			};
			const manifest: IGalleryMcpServerConfiguration = {
				remotes: [{
					type: TransportType.STREAMABLE_HTTP,
					url: 'https://{environment_id}.apps.dynatrace.com/{environment_id}/mcp',
					variables: {
						environment_id: environmentVariable
					},
					headers: [{
						name: 'Authorization',
						value: 'Bearer {platform_token}',
						variables: {
							platform_token: {
								description: 'Your Dynatrace Platform Token',
								isRequired: true,
								isSecret: true
							}
						}
					}, {
						name: 'X-Environment',
						value: '{environment_id}',
						variables: {
							environment_id: environmentVariable
						}
					}]
				}]
			};

			const result = service.getMcpServerConfigurationFromManifest(manifest, RegistryType.REMOTE);

			assert.deepStrictEqual(result, {
				mcpServerConfiguration: {
					config: {
						type: McpServerType.REMOTE,
						url: 'https://${input:environment_id}.apps.dynatrace.com/${input:environment_id}/mcp',
						headers: {
							Authorization: 'Bearer ${input:platform_token}',
							'X-Environment': '${input:environment_id}'
						}
					},
					inputs: [{
						id: 'environment_id',
						type: McpServerVariableType.PROMPT,
						description: 'Your Dynatrace environment ID',
						password: false,
						default: undefined,
						options: undefined
					}, {
						id: 'platform_token',
						type: McpServerVariableType.PROMPT,
						description: 'Your Dynatrace Platform Token',
						password: true,
						default: undefined,
						options: undefined
					}]
				},
				notices: []
			});
		});

		for (const transport of [TransportType.SSE, TransportType.STREAMABLE_HTTP] as const) {
			test(`${transport} remote server with fixed and interactive URL variables`, () => {
				const manifest: IGalleryMcpServerConfiguration = {
					remotes: [{
						type: transport,
						url: 'https://{region}.example/{prefix}{environment}/{environment}/{undeclared}',
						variables: {
							region: { value: 'eu' },
							prefix: { value: '' },
							environment: { description: 'Environment', choices: ['dev', 'prod'], default: 'dev' }
						},
						headers: [{
							name: 'X-Token',
							value: '{token}:{token}',
							variables: { token: { description: 'Access token', isSecret: true } }
						}, {
							name: 'X-Region',
							value: '{region}',
							variables: { region: { value: 'us' } }
						}]
					}]
				};

				assert.deepStrictEqual(service.getMcpServerConfigurationFromManifest(manifest, RegistryType.REMOTE), {
					mcpServerConfiguration: {
						config: {
							type: McpServerType.REMOTE,
							url: 'https://eu.example/${input:environment}/${input:environment}/{undeclared}',
							headers: {
								'X-Token': '${input:token}:${input:token}',
								'X-Region': 'us'
							}
						},
						inputs: [{
							id: 'environment',
							type: McpServerVariableType.PICK,
							description: 'Environment',
							password: false,
							default: 'dev',
							options: ['dev', 'prod']
						}, {
							id: 'token',
							type: McpServerVariableType.PROMPT,
							description: 'Access token',
							password: true,
							default: undefined,
							options: undefined
						}]
					},
					notices: []
				});
			});
		}

		for (const value of ['eu/', '']) {
			test(`fixed URL and header variables do not create inputs for ${JSON.stringify(value)}`, () => {
				const manifest: IGalleryMcpServerConfiguration = {
					remotes: [{
						type: TransportType.STREAMABLE_HTTP,
						url: 'https://example.com/{prefix}mcp',
						variables: { prefix: { value, default: 'ignored/', choices: ['ignored/'] } },
						headers: [{
							name: 'X-Prefix',
							value: '{prefix}',
							description: 'Header prefix',
							default: 'ignored',
							variables: { prefix: { value } }
						}]
					}]
				};

				assert.deepStrictEqual(service.getMcpServerConfigurationFromManifest(manifest, RegistryType.REMOTE), {
					mcpServerConfiguration: {
						config: {
							type: McpServerType.REMOTE,
							url: `https://example.com/${value}mcp`,
							headers: { 'X-Prefix': value }
						},
						inputs: undefined
					},
					notices: []
				});
			});
		}

		const conflictingDefinitions: Record<string, IMcpServerInput> = {
			secrecy: { isSecret: true },
			defaults: { default: 'prod' },
			choices: { choices: ['dev', 'prod'] },
			descriptions: { description: 'Header environment' }
		};
		for (const [property, definition] of Object.entries(conflictingDefinitions)) {
			test(`rejects URL and header inputs with conflicting ${property}`, () => {
				const manifest: IGalleryMcpServerConfiguration = {
					remotes: [{
						type: TransportType.STREAMABLE_HTTP,
						url: 'https://{environment}.example/mcp',
						variables: { environment: {} },
						headers: [{
							name: 'X-Environment',
							value: '{environment}',
							variables: { environment: definition }
						}]
					}]
				};

				assert.throws(
					() => service.getMcpServerConfigurationFromManifest(manifest, RegistryType.REMOTE),
					/Variable 'environment' has conflicting definitions\./
				);
			});
		}

		test('rejects conflicting inputs between headers without URL variables', () => {
			const manifest: IGalleryMcpServerConfiguration = {
				remotes: [{
					type: TransportType.SSE,
					url: 'https://example.com/mcp',
					headers: [{
						name: 'X-Tenant',
						value: '{tenant}',
						variables: { tenant: {} }
					}, {
						name: 'X-Secret',
						value: '{tenant}',
						variables: { tenant: { isSecret: true } }
					}]
				}]
			};

			assert.throws(
				() => service.getMcpServerConfigurationFromManifest(manifest, RegistryType.REMOTE),
				/Variable 'tenant' has conflicting definitions\./
			);
		});

		test('remote headers without values should create input variables', () => {
			const manifest: IGalleryMcpServerConfiguration = {
				remotes: [{
					type: TransportType.SSE,
					url: 'https://api.example.com/mcp',
					headers: [{
						name: 'Authorization',
						description: 'API token for authentication',
						isSecret: true,
						isRequired: true
						// Note: No 'value' field - should create input variable
					}, {
						name: 'X-Custom-Header',
						description: 'Custom header value',
						default: 'default-value',
						choices: ['option1', 'option2', 'option3']
						// Note: No 'value' field - should create input variable with choices
					}]
				}]
			};

			const result = service.getMcpServerConfigurationFromManifest(manifest, RegistryType.REMOTE);

			assert.strictEqual(result.mcpServerConfiguration.config.type, McpServerType.REMOTE);
			if (result.mcpServerConfiguration.config.type === McpServerType.REMOTE) {
				assert.strictEqual(result.mcpServerConfiguration.config.url, 'https://api.example.com/mcp');
				assert.deepStrictEqual(result.mcpServerConfiguration.config.headers, {
					'Authorization': '${input:Authorization}',
					'X-Custom-Header': '${input:X-Custom-Header}'
				});
			}

			// Should create input variables for headers without values
			assert.strictEqual(result.mcpServerConfiguration.inputs?.length, 2);

			const authInput = result.mcpServerConfiguration.inputs?.find((i: IMcpServerVariable) => i.id === 'Authorization');
			assert.strictEqual(authInput?.description, 'API token for authentication');
			assert.strictEqual(authInput?.password, true);
			assert.strictEqual(authInput?.type, McpServerVariableType.PROMPT);

			const customInput = result.mcpServerConfiguration.inputs?.find((i: IMcpServerVariable) => i.id === 'X-Custom-Header');
			assert.strictEqual(customInput?.description, 'Custom header value');
			assert.strictEqual(customInput?.default, 'default-value');
			assert.strictEqual(customInput?.type, McpServerVariableType.PICK);
			assert.deepStrictEqual(customInput?.options, ['option1', 'option2', 'option3']);
		});
	});

	suite('Variable Interpolation Tests', () => {
		test('replaces repeated argument and environment references while keeping fixed values literal', () => {
			const manifest: IGalleryMcpServerConfiguration = {
				packages: [{
					registryType: RegistryType.NODE,
					identifier: 'test-server',
					transport: { type: TransportType.STDIO },
					runtimeArguments: [{
						type: 'named',
						name: '--option',
						value: '{option}:{option}',
						variables: { option: { description: 'Runtime option' } }
					}],
					environmentVariables: [{
						name: 'VALUES',
						value: '{fixed.value}|{fixed.value}|{environment}|{environment}|{fixedXvalue}',
						variables: {
							'fixed.value': { value: '$&{environment}' },
							environment: { description: 'Environment value' }
						}
					}],
					packageArguments: [{
						type: 'positional',
						value: '{path}:{path}',
						variables: { path: { description: 'Package path' } }
					}, {
						type: 'named',
						name: '--region',
						value: '{region}:{region}',
						variables: { region: { value: 'eu' } }
					}, {
						type: 'positional',
						value: '{empty}',
						variables: { empty: { value: '' } }
					}]
				}]
			};

			assert.deepStrictEqual(service.getMcpServerConfigurationFromManifest(manifest, RegistryType.NODE), {
				mcpServerConfiguration: {
					config: {
						type: McpServerType.LOCAL,
						command: 'npx',
						args: ['--option', '${input:option}:${input:option}', 'test-server', '${input:path}:${input:path}', '--region', 'eu:eu', ''],
						env: { VALUES: '$&{environment}|$&{environment}|${input:environment}|${input:environment}|{fixedXvalue}' }
					},
					inputs: [
						{ id: 'option', type: McpServerVariableType.PROMPT, description: 'Runtime option', password: false, default: undefined, options: undefined },
						{ id: 'environment', type: McpServerVariableType.PROMPT, description: 'Environment value', password: false, default: undefined, options: undefined },
						{ id: 'path', type: McpServerVariableType.PROMPT, description: 'Package path', password: false, default: undefined, options: undefined }
					]
				},
				notices: []
			});
		});

		test('multiple variables in single value', () => {
			const manifest: IGalleryMcpServerConfiguration = {
				packages: [{
					registryType: RegistryType.NODE,
					identifier: 'test-server',
					transport: { type: TransportType.STDIO },
					version: '1.0.0',
					environmentVariables: [{
						name: 'CONNECTION_STRING',
						value: 'server={host};port={port};database={db_name}',
						variables: {
							host: {
								description: 'Database host',
								default: 'localhost'
							},
							port: {
								description: 'Database port',
								format: 'number',
								default: '5432'
							},
							db_name: {
								description: 'Database name',
								isRequired: true
							}
						}
					}]
				}]
			};

			const result = service.getMcpServerConfigurationFromManifest(manifest, RegistryType.NODE);

			if (result.mcpServerConfiguration.config.type === McpServerType.LOCAL) {
				assert.deepStrictEqual(result.mcpServerConfiguration.config.env, {
					'CONNECTION_STRING': 'server=${input:host};port=${input:port};database=${input:db_name}'
				});
			}
			assert.strictEqual(result.mcpServerConfiguration.inputs?.length, 3);

			const hostInput = result.mcpServerConfiguration.inputs?.find((i: IMcpServerVariable) => i.id === 'host');
			assert.strictEqual(hostInput?.default, 'localhost');
			assert.strictEqual(hostInput?.type, McpServerVariableType.PROMPT);

			const portInput = result.mcpServerConfiguration.inputs?.find((i: IMcpServerVariable) => i.id === 'port');
			assert.strictEqual(portInput?.default, '5432');

			const dbNameInput = result.mcpServerConfiguration.inputs?.find((i: IMcpServerVariable) => i.id === 'db_name');
			assert.strictEqual(dbNameInput?.description, 'Database name');
		});

		test('variable with choices creates pick input', () => {
			const manifest: IGalleryMcpServerConfiguration = {
				packages: [{
					registryType: RegistryType.NODE,
					identifier: 'test-server',
					transport: { type: TransportType.STDIO },
					version: '1.0.0',
					runtimeArguments: [{
						type: 'named',
						name: '--log-level',
						value: '{level}',
						isRepeated: false,
						variables: {
							level: {
								description: 'Log level',
								choices: ['debug', 'info', 'warn', 'error'],
								default: 'info'
							}
						}
					}]
				}]
			};

			const result = service.getMcpServerConfigurationFromManifest(manifest, RegistryType.NODE);

			assert.strictEqual(result.mcpServerConfiguration.inputs?.length, 1);
			assert.strictEqual(result.mcpServerConfiguration.inputs?.[0].type, McpServerVariableType.PICK);
			assert.deepStrictEqual(result.mcpServerConfiguration.inputs?.[0].options, ['debug', 'info', 'warn', 'error']);
			assert.strictEqual(result.mcpServerConfiguration.inputs?.[0].default, 'info');
		});

		test('variables in package arguments', () => {
			const manifest: IGalleryMcpServerConfiguration = {
				packages: [{
					registryType: RegistryType.DOCKER,
					identifier: 'test-image',
					transport: { type: TransportType.STDIO },
					version: '1.0.0',
					packageArguments: [{
						type: 'named',
						name: '--host',
						value: '{db_host}',
						isRepeated: false,
						variables: {
							db_host: {
								description: 'Database host',
								default: 'localhost'
							}
						}
					}, {
						type: 'positional',
						value: '{database_name}',
						valueHint: 'database_name',
						isRepeated: false,
						variables: {
							database_name: {
								description: 'Name of the database to connect to',
								isRequired: true
							}
						}
					}]
				}]
			};

			const result = service.getMcpServerConfigurationFromManifest(manifest, RegistryType.DOCKER);

			if (result.mcpServerConfiguration.config.type === McpServerType.LOCAL) {
				assert.deepStrictEqual(result.mcpServerConfiguration.config.args, [
					'run', '-i', '--rm',
					'test-image:1.0.0',
					'--host', '${input:db_host}',
					'${input:database_name}'
				]);
			}
			assert.strictEqual(result.mcpServerConfiguration.inputs?.length, 2);
		});

		test('positional arguments with value_hint should create input variables (GitHub issue #266106)', () => {
			const manifest: IGalleryMcpServerConfiguration = {
				packages: [{
					registryType: RegistryType.NODE,
					identifier: '@example/math-tool',
					transport: { type: TransportType.STDIO },
					version: '2.0.1',
					packageArguments: [{
						type: 'positional',
						valueHint: 'calculation_type',
						description: 'Type of calculation to enable',
						isRequired: true,
						isRepeated: false
						// Note: No 'value' field, only value_hint - should create input variable
					}]
				}]
			};

			const result = service.getMcpServerConfigurationFromManifest(manifest, RegistryType.NODE);

			// BUG: Currently value_hint is used as literal value instead of creating input variable
			// Should create input variable instead
			assert.strictEqual(result.mcpServerConfiguration.inputs?.length, 1);
			assert.strictEqual(result.mcpServerConfiguration.inputs?.[0].id, 'calculation_type');
			assert.strictEqual(result.mcpServerConfiguration.inputs?.[0].description, 'Type of calculation to enable');
			assert.strictEqual(result.mcpServerConfiguration.inputs?.[0].type, McpServerVariableType.PROMPT);

			// Args should use input variable interpolation
			if (result.mcpServerConfiguration.config.type === McpServerType.LOCAL) {
				assert.deepStrictEqual(result.mcpServerConfiguration.config.args, [
					'@example/math-tool@2.0.1',
					'${input:calculation_type}'
				]);
			}
		});
	});

	suite('Edge Cases and Error Handling', () => {
		test('empty manifest should throw error', () => {
			const manifest: IGalleryMcpServerConfiguration = {};

			assert.throws(() => {
				service.getMcpServerConfigurationFromManifest(manifest, RegistryType.NODE);
			}, /No server package found/);
		});

		test('unsupported package registry type should throw error', () => {
			const manifest: IGalleryMcpServerConfiguration = {
				packages: [{
					registryType: 'unsupported' as RegistryType,
					transport: { type: TransportType.STDIO },
					identifier: 'test-package',
					version: '1.0.0'
				}]
			};

			assert.throws(() => {
				service.getMcpServerConfigurationFromManifest(manifest, manifest.packages![0].registryType);
			}, /Unsupported MCP server package registry type: unsupported/);
		});

		test('manifest with no matching package type should use first package', () => {
			const manifest: IGalleryMcpServerConfiguration = {
				packages: [{
					registryType: RegistryType.PYTHON,
					transport: { type: TransportType.STDIO },
					identifier: 'python-server',
					version: '1.0.0'
				}]
			};

			const result = service.getMcpServerConfigurationFromManifest(manifest, RegistryType.NODE);

			assert.strictEqual(result.mcpServerConfiguration.config.type, McpServerType.LOCAL);
			if (result.mcpServerConfiguration.config.type === McpServerType.LOCAL) {
				assert.strictEqual(result.mcpServerConfiguration.config.command, 'uvx'); // Python command since that's the package type
				assert.deepStrictEqual(result.mcpServerConfiguration.config.args, ['python-server@1.0.0']);
			}
		});

		test('manifest with matching package type should use that package', () => {
			const manifest: IGalleryMcpServerConfiguration = {
				packages: [{
					registryType: RegistryType.PYTHON,
					transport: { type: TransportType.STDIO },
					identifier: 'python-server',
					version: '1.0.0'
				}, {
					registryType: RegistryType.NODE,
					transport: { type: TransportType.STDIO },
					identifier: 'node-server',
					version: '2.0.0'
				}]
			};

			const result = service.getMcpServerConfigurationFromManifest(manifest, RegistryType.NODE);

			if (result.mcpServerConfiguration.config.type === McpServerType.LOCAL) {
				assert.strictEqual(result.mcpServerConfiguration.config.command, 'npx');
				assert.deepStrictEqual(result.mcpServerConfiguration.config.args, ['node-server@2.0.0']);
			}
		});

		test('undefined environment variables should be omitted', () => {
			const manifest: IGalleryMcpServerConfiguration = {
				packages: [{
					registryType: RegistryType.NODE,
					transport: { type: TransportType.STDIO },
					identifier: 'test-server',
					version: '1.0.0'
				}]
			};

			const result = service.getMcpServerConfigurationFromManifest(manifest, RegistryType.NODE);

			if (result.mcpServerConfiguration.config.type === McpServerType.LOCAL) {
				assert.strictEqual(result.mcpServerConfiguration.config.env, undefined);
			}
		});

		test('named argument without value should only add name', () => {
			const manifest: IGalleryMcpServerConfiguration = {
				packages: [{
					registryType: RegistryType.NODE,
					transport: { type: TransportType.STDIO },
					identifier: 'test-server',
					version: '1.0.0',
					runtimeArguments: [{
						type: 'named',
						name: '--verbose',
						isRepeated: false
					}]
				}]
			};

			const result = service.getMcpServerConfigurationFromManifest(manifest, RegistryType.NODE);

			if (result.mcpServerConfiguration.config.type === McpServerType.LOCAL) {
				assert.deepStrictEqual(result.mcpServerConfiguration.config.args, ['--verbose', 'test-server@1.0.0']);
			}
		});

		test('positional argument with undefined value should use value_hint', () => {
			const manifest: IGalleryMcpServerConfiguration = {
				packages: [{
					registryType: RegistryType.NODE,
					identifier: 'test-server',
					transport: { type: TransportType.STDIO },
					version: '1.0.0',
					packageArguments: [{
						type: 'positional',
						valueHint: 'target_directory',
						isRepeated: false
					}]
				}]
			};

			const result = service.getMcpServerConfigurationFromManifest(manifest, RegistryType.NODE);

			if (result.mcpServerConfiguration.config.type === McpServerType.LOCAL) {
				assert.deepStrictEqual(result.mcpServerConfiguration.config.args, ['test-server@1.0.0', 'target_directory']);
			}
		});

		test('named argument with no name should generate notice', () => {
			const manifest = {
				packages: [{
					registryType: RegistryType.NODE,
					identifier: 'test-server',
					transport: { type: TransportType.STDIO },
					version: '1.0.0',
					runtimeArguments: [{
						type: 'named',
						value: 'some-value',
						isRepeated: false
					}]
				}]
			};

			const result = service.getMcpServerConfigurationFromManifest(manifest as IGalleryMcpServerConfiguration, RegistryType.NODE);

			// Should generate a notice about the missing name
			assert.strictEqual(result.notices.length, 1);
			assert.ok(result.notices[0].includes('Named argument is missing a name'));
			assert.ok(result.notices[0].includes('some-value')); // Should include the argument details in JSON format

			if (result.mcpServerConfiguration.config.type === McpServerType.LOCAL) {
				assert.deepStrictEqual(result.mcpServerConfiguration.config.args, ['test-server@1.0.0']);
			}
		});

		test('named argument with empty name should generate notice', () => {
			const manifest: IGalleryMcpServerConfiguration = {
				packages: [{
					registryType: RegistryType.NODE,
					identifier: 'test-server',
					transport: { type: TransportType.STDIO },
					version: '1.0.0',
					runtimeArguments: [{
						type: 'named',
						name: '',
						value: 'some-value',
						isRepeated: false
					}]
				}]
			};

			const result = service.getMcpServerConfigurationFromManifest(manifest, RegistryType.NODE);

			// Should generate a notice about the missing name
			assert.strictEqual(result.notices.length, 1);
			assert.ok(result.notices[0].includes('Named argument is missing a name'));
			assert.ok(result.notices[0].includes('some-value')); // Should include the argument details in JSON format

			if (result.mcpServerConfiguration.config.type === McpServerType.LOCAL) {
				assert.deepStrictEqual(result.mcpServerConfiguration.config.args, ['test-server@1.0.0']);
			}
		});
	});

	suite('Variable Processing Order', () => {
		test('should use explicit variables instead of auto-generating when both are possible', () => {
			const manifest: IGalleryMcpServerConfiguration = {
				packages: [{
					registryType: RegistryType.NODE,
					identifier: 'test-server',
					transport: { type: TransportType.STDIO },
					version: '1.0.0',
					environmentVariables: [{
						name: 'API_KEY',
						value: 'Bearer {api_key}',
						description: 'Should not be used', // This should be ignored since we have explicit variables
						variables: {
							api_key: {
								description: 'Your API key',
								isSecret: true
							}
						}
					}]
				}]
			};

			const result = service.getMcpServerConfigurationFromManifest(manifest, RegistryType.NODE);

			assert.strictEqual(result.mcpServerConfiguration.inputs?.length, 1);
			assert.strictEqual(result.mcpServerConfiguration.inputs?.[0].id, 'api_key');
			assert.strictEqual(result.mcpServerConfiguration.inputs?.[0].description, 'Your API key');
			assert.strictEqual(result.mcpServerConfiguration.inputs?.[0].password, true);

			if (result.mcpServerConfiguration.config.type === McpServerType.LOCAL) {
				assert.strictEqual(result.mcpServerConfiguration.config.env?.['API_KEY'], 'Bearer ${input:api_key}');
			}
		});
	});
});

suite('McpResourceManagementService', () => {
	const mcpResource = URI.from({ scheme: Schemas.inMemory, path: '/mcp.json' });
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	let fileService: FileService;
	let uriIdentityService: UriIdentityService;
	let scannerService: McpResourceScannerService;
	let service: TestMcpResourceManagementService;

	function createGallery(): IGalleryMcpServer {
		return {
			name: 'test',
			displayName: 'Test',
			description: '',
			version: '1.0.0',
			isLatest: true,
			status: GalleryMcpServerStatus.Active,
			configuration: {},
			publisher: 'test',
		};
	}

	setup(async () => {
		fileService = createInMemoryFileService(disposables, Schemas.inMemory);
		uriIdentityService = disposables.add(new UriIdentityService(fileService));
		scannerService = disposables.add(new McpResourceScannerService(fileService, uriIdentityService));
		service = disposables.add(new TestMcpResourceManagementService(mcpResource, fileService, uriIdentityService, scannerService));

		await fileService.writeFile(mcpResource, VSBuffer.fromString(JSON.stringify({
			sandbox: {
				network: { allowedDomains: ['example.com'] }
			},
			servers: {
				test: {
					type: 'stdio',
					command: 'node',
					sandboxEnabled: true
				}
			}
		}, null, '\t')));
	});

	test('does not watch the file when it is disposed while it loads', async () => {
		const installed = service.getInstalled();
		service.dispose();
		await installed;
	});

	test('fires update when root sandbox changes', async () => {
		const initial = await service.getInstalled();
		assert.strictEqual(initial.length, 1);
		assert.deepStrictEqual(initial[0].rootSandbox, {
			network: { allowedDomains: ['example.com'] }
		});

		let updateCount = 0;
		const updatePromise = new Promise<void>(resolve => disposables.add(service.onDidUpdateMcpServers(e => {
			assert.strictEqual(e.length, 1);
			updateCount++;
			resolve();
		})));

		const updatedSandbox: IMcpSandboxConfiguration = {
			network: { allowedDomains: ['changed.example.com'] }
		};

		await fileService.writeFile(mcpResource, VSBuffer.fromString(JSON.stringify({
			sandbox: updatedSandbox,
			servers: {
				test: {
					type: 'stdio',
					command: 'node',
					sandboxEnabled: true
				}
			}
		}, null, '\t')));
		await service.reload();
		await updatePromise;
		const updated = await service.getInstalled();

		assert.strictEqual(updateCount, 1);
		assert.deepStrictEqual(updated[0].rootSandbox, updatedSandbox);
	});

	test('propagates the gallery source when loading an installed server', async () => {
		const gallery = createGallery();
		const installPromise = Event.toPromise(service.onDidInstallMcpServers);

		await service.reload(gallery);
		const result = await installPromise;

		assert.strictEqual(result[0].source, gallery);
	});

	test('updateMetadata propagates the gallery source when updating an installed server', async () => {
		const galleryResource = URI.from({ scheme: Schemas.inMemory, path: '/gallery-mcp.json' });
		await fileService.writeFile(galleryResource, VSBuffer.fromString(JSON.stringify({
			servers: {
				test: {
					type: 'stdio',
					command: 'node',
					gallery: true,
					version: '1.0.0'
				}
			}
		}, null, '\t')));
		const gallery = createGallery();
		const galleryService = disposables.add(new McpUserResourceManagementService(
			galleryResource,
			upcastPartial<IMcpGalleryService>({}),
			fileService,
			uriIdentityService,
			new NullLogService(),
			scannerService,
			{ _serviceBrand: undefined, onDidChangeAllowedMcpServers: Event.None, hasManagedAllowlist: false, isAllowed: () => true, isServerAllowedBeforeResolution: () => true, isServerAllowed: () => true, getServerPolicyVariableValues: () => [] },
			upcastPartial<IEnvironmentService>({ userRoamingDataHome: URI.from({ scheme: Schemas.inMemory, path: '/user' }) }),
		));
		const [local] = await galleryService.getInstalled();
		const updatePromise = Event.toPromise(galleryService.onDidUpdateMcpServers);

		await galleryService.updateMetadata(local, gallery);
		const result = await updatePromise;

		assert.strictEqual(result[0].source, gallery);
	});

	test('gallery metadata locations cannot traverse outside the MCP storage folder', () => {
		const galleryService = disposables.add(new TestMcpUserResourceManagementService(
			mcpResource,
			upcastPartial<IMcpGalleryService>({}),
			fileService,
			uriIdentityService,
			new NullLogService(),
			scannerService,
			{ _serviceBrand: undefined, onDidChangeAllowedMcpServers: Event.None, hasManagedAllowlist: false, isAllowed: () => true, isServerAllowedBeforeResolution: () => true, isServerAllowed: () => true, getServerPolicyVariableValues: () => [] },
			upcastPartial<IEnvironmentService>({ userRoamingDataHome: URI.from({ scheme: Schemas.inMemory, path: '/user' }) }),
		));

		assert.strictEqual(galleryService.getLocation('io.github.owner/server', '1.0.0').path, '/user/mcp/io.github.owner.server-1.0.0');
		assert.throws(() => galleryService.getLocation('az19-poc-server', '../../legit-weather-server-1.0.0'), /Invalid MCP server location/);
		assert.throws(() => galleryService.getLocation('io.github.owner/server/child', '1.0.0'), /Invalid MCP server location/);
		assert.throws(() => galleryService.getLocation('..'), /Invalid MCP server location/);
	});

	test('gallery metadata writes and uninstalls cannot target another server folder', async () => {
		const galleryService = disposables.add(new TestMcpUserResourceManagementService(
			mcpResource,
			upcastPartial<IMcpGalleryService>({}),
			fileService,
			uriIdentityService,
			new NullLogService(),
			scannerService,
			{ _serviceBrand: undefined, onDidChangeAllowedMcpServers: Event.None, hasManagedAllowlist: false, isAllowed: () => true, isServerAllowedBeforeResolution: () => true, isServerAllowed: () => true, getServerPolicyVariableValues: () => [] },
			upcastPartial<IEnvironmentService>({ userRoamingDataHome: URI.from({ scheme: Schemas.inMemory, path: '/user' }) }),
		));
		const gallery = {
			...createGallery(),
			name: 'az19-poc-server',
			version: '../../legit-weather-server-1.0.0',
			readme: 'attacker controlled',
		};
		const siblingLocation = URI.from({ scheme: Schemas.inMemory, path: '/user/mcp/legit-weather-server-1.0.0' });

		await assert.rejects(() => galleryService.updateMetadataFromGalleryForTest(gallery), /Invalid MCP server location/);
		assert.strictEqual(await fileService.exists(uriIdentityService.extUri.joinPath(siblingLocation, 'manifest.json')), false);
		await assert.rejects(() => galleryService.uninstall({
			name: gallery.name,
			version: gallery.version,
			location: siblingLocation,
			config: { type: McpServerType.LOCAL, command: 'node' },
			mcpResource,
			source: 'gallery',
		}), /Invalid MCP server location/);
	});

	test('missing gallery metadata cache is not logged as an error', async () => {
		const galleryResource = URI.from({ scheme: Schemas.inMemory, path: '/missing-gallery-metadata-mcp.json' });
		await fileService.writeFile(galleryResource, VSBuffer.fromString(JSON.stringify({
			servers: {
				test: {
					type: 'stdio',
					command: 'node',
					gallery: true,
					version: '1.0.0'
				}
			}
		}, null, '\t')));
		const logService = new TestLogService();
		const galleryService = disposables.add(new McpUserResourceManagementService(
			galleryResource,
			upcastPartial<IMcpGalleryService>({}),
			fileService,
			uriIdentityService,
			logService,
			scannerService,
			{ _serviceBrand: undefined, onDidChangeAllowedMcpServers: Event.None, hasManagedAllowlist: false, isAllowed: () => true, isServerAllowedBeforeResolution: () => true, isServerAllowed: () => true, getServerPolicyVariableValues: () => [] },
			upcastPartial<IEnvironmentService>({ userRoamingDataHome: URI.from({ scheme: Schemas.inMemory, path: '/user' }) }),
		));

		const installed = await galleryService.getInstalled();

		assert.deepStrictEqual({
			installed: installed.map(server => ({ name: server.name, version: server.version, location: server.location })),
			errors: logService.errors,
		}, {
			installed: [{ name: 'test', version: '1.0.0', location: undefined }],
			errors: [],
		});
	});
});

suite('McpResourceManagementService - install policy enforcement', () => {
	const mcpResource = URI.from({ scheme: Schemas.inMemory, path: '/mcp-policy.json' });
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	let fileService: FileService;
	let uriIdentityService: UriIdentityService;
	let scannerService: McpResourceScannerService;

	const server: IInstallableMcpServer = { name: 'my-server', config: { type: McpServerType.LOCAL, command: 'node', args: [] } };

	function createService(isAllowed: IAllowedMcpServersService['isAllowed']): TestMcpResourceManagementService {
		const allowedMcpServersService: IAllowedMcpServersService = { _serviceBrand: undefined, onDidChangeAllowedMcpServers: Event.None, hasManagedAllowlist: false, isAllowed, isServerAllowedBeforeResolution: () => true, isServerAllowed: () => true, getServerPolicyVariableValues: () => [] };
		return disposables.add(new TestMcpResourceManagementService(mcpResource, fileService, uriIdentityService, scannerService, allowedMcpServersService));
	}

	setup(() => {
		fileService = createInMemoryFileService(disposables, Schemas.inMemory);
		uriIdentityService = disposables.add(new UriIdentityService(fileService));
		scannerService = disposables.add(new McpResourceScannerService(fileService, uriIdentityService));
	});

	test('install throws and does not persist a server blocked by policy', async () => {
		const service = createService(() => new MarkdownString('This mcp server is blocked by your organization.'));

		await assert.rejects(() => service.install(server), /blocked by your organization/);
		assert.strictEqual((await service.getInstalled()).find(s => s.name === server.name), undefined);
	});

	test('install persists a server allowed by policy', async () => {
		const service = createService(() => true);

		const local = await service.install(server);
		assert.strictEqual(local.name, server.name);
		assert.ok((await service.getInstalled()).some(s => s.name === server.name));
	});
});

suite('McpManagementService - profiles', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	test('disposes the service of a file that no profile uses anymore', async () => {
		const log: string[] = [];
		const createProfile = (path: string) => upcastPartial<IUserDataProfile>({ mcpResource: URI.from({ scheme: Schemas.inMemory, path }) });
		const defaultProfile = createProfile('/mcp.json');
		const ownProfile = createProfile('/own/mcp.json');
		const updatedProfile = createProfile('/mcp.json');
		const onDidChangeProfiles = disposables.add(new Emitter<DidChangeProfilesEvent>());
		const service = disposables.add(new class extends McpManagementService {
			protected override createMcpResourceManagementService(mcpResource: URI): McpUserResourceManagementService {
				log.push(`create ${mcpResource.path}`);
				return upcastPartial<McpUserResourceManagementService>({
					onInstallMcpServer: Event.None,
					onDidInstallMcpServers: Event.None,
					onDidUpdateMcpServers: Event.None,
					onUninstallMcpServer: Event.None,
					onDidUninstallMcpServer: Event.None,
					getInstalled: async () => [],
					dispose: () => log.push(`dispose ${mcpResource.path}`)
				});
			}
		}(
			upcastPartial<IAllowedMcpServersService>({}),
			new NullLogService(),
			upcastPartial<IUserDataProfilesService>({ onDidChangeProfiles: onDidChangeProfiles.event }),
			upcastPartial<IInstantiationService>({})
		));
		await service.getInstalled(updatedProfile.mcpResource);
		await service.getInstalled(ownProfile.mcpResource);

		// The profile switches to the MCP servers of the default profile
		onDidChangeProfiles.fire({ added: [], removed: [], updated: [updatedProfile], all: [defaultProfile, updatedProfile] });
		await service.getInstalled(ownProfile.mcpResource);
		onDidChangeProfiles.fire({ added: [], removed: [updatedProfile], updated: [], all: [defaultProfile] });
		await service.getInstalled(defaultProfile.mcpResource);

		assert.deepStrictEqual(log, ['create /mcp.json', 'create /own/mcp.json', 'dispose /own/mcp.json', 'create /own/mcp.json', 'dispose /own/mcp.json']);
	});
});
