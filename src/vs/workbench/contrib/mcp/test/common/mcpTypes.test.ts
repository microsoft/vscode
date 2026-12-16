/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ConfigurationTarget } from '../../../../../platform/configuration/common/configuration.js';
import { IMcpSandboxConfiguration, McpServerType } from '../../../../../platform/mcp/common/mcpPlatformTypes.js';
import { getMcpCollectionProvenance, McpCollectionProvenance, McpResourceURI, McpServerDefinition, McpServerLaunch, McpServerTransportType } from '../../common/mcpTypes.js';
import * as assert from 'assert';
import { URI } from '../../../../../base/common/uri.js';
import { UriTemplate } from '../../../../../base/common/uriTemplate.js';

suite('MCP Types', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('McpResourceURI - round trips', () => {
		const roundTrip = (uri: string) => {
			const from = McpResourceURI.fromServer({ label: '', id: 'my-id' }, uri);
			const to = McpResourceURI.toServer(from);
			assert.strictEqual(to.definitionId, 'my-id');
			assert.strictEqual(to.resourceURL.toString(), uri, `expected to round trip ${uri}`);
		};

		roundTrip('file:///path/to/file.txt');
		roundTrip('custom-scheme://my-path/to/resource.txt');
		roundTrip('custom-scheme://my-path');
		roundTrip('custom-scheme://my-path/');
		roundTrip('custom-scheme://my-path/?with=query&params=here');

		roundTrip('custom-scheme:///my-path');
		roundTrip('custom-scheme:///my-path/foo/?with=query&params=here');
	});

	const templateRoundTrips: Array<{ name: string; template: string; variables: Record<string, unknown>; expected: string }> = [
		{ name: 'reserved escaped slash', template: 'resource://catalog/{+id}', variables: { id: 'a%2Fb' }, expected: 'resource://catalog/a%2Fb' },
		{ name: 'reserved escaped percent', template: 'resource://catalog/{+id}', variables: { id: 'a%25b' }, expected: 'resource://catalog/a%25b' },
		{ name: 'fragment escaped text', template: 'resource://catalog/{#id}', variables: { id: 'page%20two' }, expected: 'resource://catalog/#page%20two' },
		{ name: 'escaped URI components', template: 'resource://{+host}/{+path}{?query}{#fragment}', variables: { host: 'cat%2Falog', path: 'a%2fb/%61%7e', query: 'a&b=c', fragment: 'part%23one' }, expected: 'resource://cat%2Falog/a%2fb/%61%7e?query=a%26b%3Dc#part%23one' },
		{ name: 'UTF-8 prefix with lowercase escapes', template: 'resource://catalog/{+id:1}', variables: { id: '%e4%b8%adtail' }, expected: 'resource://catalog/%e4%b8%ad' },
		{ name: 'simple escaped slash', template: 'resource://catalog/{id}', variables: { id: 'a/b' }, expected: 'resource://catalog/a%2Fb' },
		{ name: 'simple raw percent', template: 'resource://catalog/{id}', variables: { id: 'a%b' }, expected: 'resource://catalog/a%25b' },
		{ name: 'simple literal triplet', template: 'resource://catalog/{id}', variables: { id: 'a%2Fb' }, expected: 'resource://catalog/a%252Fb' },
		{ name: 'reserved list values', template: 'resource://catalog/{+ids*}', variables: { ids: ['a%2Fb', 'c%25d'] }, expected: 'resource://catalog/a%2Fb,c%25d' },
	];
	for (const { name, template, variables, expected } of templateRoundTrips) {
		test(`McpResourceURI - template round trip: ${name}`, () => {
			const resolved = UriTemplate.parse(template).resolve(variables);
			const wrapped = McpResourceURI.fromServer({ label: '', id: 'my-id' }, resolved);
			assert.deepStrictEqual({
				resolved,
				roundTrips: [wrapped, wrapped.toString()].map(uri => {
					const result = McpResourceURI.toServer(uri);
					return { definitionId: result.definitionId, resourceURI: result.resourceURL.toString() };
				}),
			}, {
				resolved: expected,
				roundTrips: Array(2).fill({ definitionId: 'my-id', resourceURI: expected }),
			});
		});
	}

	test('McpResourceURI - URI object retains literal percent characters', () => {
		const original = URI.from({ scheme: 'resource', authority: 'catalog', path: '/a%b' });
		const wrapped = McpResourceURI.fromServer({ label: '', id: 'my-id' }, original);
		assert.deepStrictEqual([wrapped, wrapped.toString()].map(uri => McpResourceURI.toServer(uri).resourceURL.toString()), [
			'resource://catalog/a%25b',
			'resource://catalog/a%25b',
		]);
	});

	test('McpResourceURI - existing serialized wrapper remains readable', () => {
		const legacy = 'mcp-resource://6d792d6964/resource/catalog/a%20b';
		const result = McpResourceURI.toServer(legacy);
		assert.deepStrictEqual({ definitionId: result.definitionId, resourceURI: result.resourceURL.toString() }, {
			definitionId: 'my-id',
			resourceURI: 'resource://catalog/a%20b',
		});
	});

	suite('McpServerDefinition.equals', () => {
		const createBasicDefinition = (overrides?: Partial<McpServerDefinition>): McpServerDefinition => ({
			id: 'test-server',
			label: 'Test Server',
			cacheNonce: 'v1.0.0',
			launch: {
				type: McpServerTransportType.Stdio,
				cwd: undefined,
				command: 'test-command',
				args: [],
				env: {},
				envFile: undefined,
				sandbox: undefined
			},
			...overrides
		});

		const createHttpDefinition = (uri: URI): McpServerDefinition => createBasicDefinition({
			launch: {
				type: McpServerTransportType.HTTP,
				uri,
				headers: []
			}
		});

		test('returns true for identical definitions', () => {
			const def1 = createBasicDefinition();
			const def2 = createBasicDefinition();
			assert.strictEqual(McpServerDefinition.equals(def1, def2), true);
		});

		test('returns false when cacheNonce differs', () => {
			const def1 = createBasicDefinition({ cacheNonce: 'v1.0.0' });
			const def2 = createBasicDefinition({ cacheNonce: 'v2.0.0' });
			assert.strictEqual(McpServerDefinition.equals(def1, def2), false);
		});

		test('returns false when id differs', () => {
			const def1 = createBasicDefinition({ id: 'server-1' });
			const def2 = createBasicDefinition({ id: 'server-2' });
			assert.strictEqual(McpServerDefinition.equals(def1, def2), false);
		});

		test('returns false when label differs', () => {
			const def1 = createBasicDefinition({ label: 'Server A' });
			const def2 = createBasicDefinition({ label: 'Server B' });
			assert.strictEqual(McpServerDefinition.equals(def1, def2), false);
		});

		test('returns false when gallery metadata differs', () => {
			const def1 = createBasicDefinition({ gallery: true });
			const def2 = createBasicDefinition({ gallery: undefined });
			assert.strictEqual(McpServerDefinition.equals(def1, def2), false);
		});

		test('returns false when roots differ', () => {
			const def1 = createBasicDefinition({ roots: [URI.file('/path1')] });
			const def2 = createBasicDefinition({ roots: [URI.file('/path2')] });
			assert.strictEqual(McpServerDefinition.equals(def1, def2), false);
		});

		test('returns false when default cwd differs', () => {
			const def1 = createBasicDefinition({ defaultCwd: URI.file('/path1') });
			const def2 = createBasicDefinition({ defaultCwd: URI.file('/path2') });
			assert.strictEqual(McpServerDefinition.equals(def1, def2), false);
		});

		test('returns true when roots are both undefined', () => {
			const def1 = createBasicDefinition({ roots: undefined });
			const def2 = createBasicDefinition({ roots: undefined });
			assert.strictEqual(McpServerDefinition.equals(def1, def2), true);
		});

		test('returns false when launch differs', () => {
			const def1 = createBasicDefinition({
				launch: {
					type: McpServerTransportType.Stdio,
					cwd: undefined,
					command: 'command1',
					args: [],
					env: {},
					envFile: undefined,
					sandbox: undefined
				}
			});
			const def2 = createBasicDefinition({
				launch: {
					type: McpServerTransportType.Stdio,
					cwd: undefined,
					command: 'command2',
					args: [],
					env: {},
					envFile: undefined,
					sandbox: undefined
				}
			});
			assert.strictEqual(McpServerDefinition.equals(def1, def2), false);
		});

		test('returns true when equivalent HTTP URI formatted cache state differs', () => {
			const uri1 = URI.parse('https://example.com/mcp');
			const uri2 = URI.parse('https://example.com/mcp');
			uri1.toString();

			assert.strictEqual(McpServerDefinition.equals(createHttpDefinition(uri1), createHttpDefinition(uri2)), true);
		});

		test('returns true when equivalent HTTP URI fsPath cache state differs', () => {
			const uri1 = URI.parse('https://example.com/mcp');
			const uri2 = URI.parse('https://example.com/mcp');
			void uri1.fsPath;

			assert.strictEqual(McpServerDefinition.equals(createHttpDefinition(uri1), createHttpDefinition(uri2)), true);
		});

		test('returns true when presentation origin URI cache state differs', () => {
			const uri1 = URI.file('/path/to/mcp.json');
			const uri2 = URI.file('/path/to/mcp.json');
			const range = { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 1 };
			uri1.toString();

			const def1 = createBasicDefinition({ presentation: { origin: { uri: uri1, range } } });
			const def2 = createBasicDefinition({ presentation: { origin: { uri: uri2, range } } });

			assert.strictEqual(McpServerDefinition.equals(def1, def2), true);
		});

		test('returns true when variable replacement folder URI cache state differs', () => {
			const uri1 = URI.file('/workspace');
			const uri2 = URI.file('/workspace');
			uri1.toString();

			const def1 = createBasicDefinition({
				variableReplacement: {
					target: ConfigurationTarget.USER,
					folder: { uri: uri1, name: 'workspace', index: 0 }
				}
			});
			const def2 = createBasicDefinition({
				variableReplacement: {
					target: ConfigurationTarget.USER,
					folder: { uri: uri2, name: 'workspace', index: 0 }
				}
			});

			assert.strictEqual(McpServerDefinition.equals(def1, def2), true);
		});

		test('returns false when HTTP endpoint differs', () => {
			const def1 = createHttpDefinition(URI.parse('https://example.com/mcp-one'));
			const def2 = createHttpDefinition(URI.parse('https://example.com/mcp-two'));

			assert.strictEqual(McpServerDefinition.equals(def1, def2), false);
		});

		test('returns false when presentation range differs', () => {
			const uri = URI.file('/path/to/mcp.json');
			const def1 = createBasicDefinition({
				presentation: {
					origin: {
						uri,
						range: { startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 1 }
					}
				}
			});
			const def2 = createBasicDefinition({
				presentation: {
					origin: {
						uri,
						range: { startLineNumber: 2, startColumn: 1, endLineNumber: 2, endColumn: 1 }
					}
				}
			});

			assert.strictEqual(McpServerDefinition.equals(def1, def2), false);
		});

		test('returns false when variable replacement folder index differs', () => {
			const uri = URI.file('/workspace');
			const def1 = createBasicDefinition({
				variableReplacement: {
					target: ConfigurationTarget.USER,
					folder: { uri, name: 'workspace', index: 0 }
				}
			});
			const def2 = createBasicDefinition({
				variableReplacement: {
					target: ConfigurationTarget.USER,
					folder: { uri, name: 'workspace', index: 1 }
				}
			});

			assert.strictEqual(McpServerDefinition.equals(def1, def2), false);
		});
	});

	test('McpServerDefinition serializes default cwd as a URI', () => {
		const defaultCwd = URI.parse('vscode-remote://ssh-remote+linux/home/test/workspace');
		const definition: McpServerDefinition = {
			id: 'test-server',
			label: 'Test Server',
			cacheNonce: 'nonce',
			defaultCwd,
			launch: {
				type: McpServerTransportType.Stdio,
				cwd: undefined,
				command: 'test-command',
				args: [],
				env: {},
				envFile: undefined,
				sandbox: undefined
			},
		};

		const serialized = McpServerDefinition.toSerialized(definition);
		const deserialized = McpServerDefinition.fromSerialized(serialized);
		assert.deepStrictEqual({
			serialized: serialized.defaultCwd,
			deserialized: deserialized.defaultCwd?.toString(),
		}, {
			serialized: defaultCwd,
			deserialized: defaultCwd.toString(),
		});
	});

	test('McpServerDefinition preserves source metadata when serialized', () => {
		const definition: McpServerDefinition = {
			id: 'test-server',
			label: 'Test Server',
			cacheNonce: 'nonce',
			launch: {
				type: McpServerTransportType.Stdio,
				command: 'server',
				args: [],
				env: {},
				envFile: undefined,
				cwd: undefined,
				sandbox: undefined,
			},
			gallery: true,
			version: '1.0.0',
		};

		const deserialized = McpServerDefinition.fromSerialized(McpServerDefinition.toSerialized(definition));
		assert.deepStrictEqual({
			gallery: deserialized.gallery,
			version: deserialized.version,
		}, {
			gallery: true,
			version: '1.0.0',
		});
	});

	test('McpServerDefinition preserves SSE transport when serialized', () => {
		const definition: McpServerDefinition = {
			id: 'test-server',
			label: 'Test Server',
			cacheNonce: 'nonce',
			launch: {
				type: McpServerTransportType.HTTP,
				transport: 'sse',
				uri: URI.parse('https://example.com/sse'),
				headers: [],
			},
		};

		const launch = McpServerDefinition.fromSerialized(McpServerDefinition.toSerialized(definition)).launch;
		assert.deepStrictEqual(launch.type === McpServerTransportType.HTTP ? {
			type: launch.type,
			transport: launch.transport,
		} : undefined, {
			type: McpServerTransportType.HTTP,
			transport: 'sse',
		});
	});

	test('McpServerLaunch converts persisted configurations', () => {
		assert.deepStrictEqual({
			local: McpServerLaunch.fromServerConfiguration({
				type: McpServerType.LOCAL,
				command: 'server',
				args: ['--port', '3000'],
				env: { TOKEN: 'value' },
				envFile: '.env',
				cwd: '/workspace',
				sandbox: { network: { allowedDomains: ['example.com'] } },
			}),
			remote: McpServerLaunch.fromServerConfiguration({
				type: McpServerType.REMOTE,
				transport: 'sse',
				url: 'https://example.com/mcp',
				headers: { Authorization: 'Bearer token' },
				oauth: { clientId: 'client' },
			}),
		}, {
			local: {
				type: McpServerTransportType.Stdio,
				command: 'server',
				args: ['--port', '3000'],
				env: { TOKEN: 'value' },
				envFile: '.env',
				cwd: '/workspace',
				sandbox: { network: { allowedDomains: ['example.com'] } },
			},
			remote: {
				type: McpServerTransportType.HTTP,
				transport: 'sse',
				uri: URI.parse('https://example.com/mcp'),
				headers: [['Authorization', 'Bearer token']],
				oauth: { clientId: 'client' },
			},
		});
	});

	test('McpServerLaunch ignores root grants while combining deny rules without mutating configuration', () => {
		const root: IMcpSandboxConfiguration = {
			network: { allowedDomains: ['root-only.test'], deniedDomains: ['blocked.test'] },
			filesystem: { allowWrite: ['/root-only'], denyRead: ['/private'], denyWrite: ['/readonly'] },
		};
		const server: IMcpSandboxConfiguration = {
			network: { allowedDomains: ['google.com'], deniedDomains: ['blocked.test', 'server-blocked.test'] },
			filesystem: { allowWrite: ['/server'], denyRead: ['/server-private'], denyWrite: ['/server-readonly'] },
		};
		const originalRoot = structuredClone(root);
		const originalServer = structuredClone(server);
		const policies = [undefined, root].map(shared => {
			const launch = McpServerLaunch.fromServerConfiguration({ type: McpServerType.LOCAL, command: 'node', sandbox: server }, shared);
			assert.ok(launch?.type === McpServerTransportType.Stdio);
			return launch.sandbox;
		});
		assert.deepStrictEqual({ policies, root, server }, {
			policies: [originalServer, {
				network: { allowedDomains: ['google.com'], deniedDomains: ['blocked.test', 'server-blocked.test'] },
				filesystem: { allowWrite: ['/server'], denyRead: ['/private', '/server-private'], denyWrite: ['/readonly', '/server-readonly'] },
			}],
			root: originalRoot,
			server: originalServer,
		});
	});

	test('McpServerLaunch ignores legacy root grants even without server sandbox settings', () => {
		const root: IMcpSandboxConfiguration = {
			network: { allowedDomains: ['*'], deniedDomains: ['blocked.test'] },
			filesystem: { allowWrite: ['/'], denyRead: ['/private'], denyWrite: ['/readonly'] },
		};
		const policies = [undefined, {}, { network: {} }, { filesystem: {} }].map(sandbox => {
			const launch = McpServerLaunch.fromServerConfiguration({ type: McpServerType.LOCAL, command: 'node', sandbox }, root);
			assert.ok(launch?.type === McpServerTransportType.Stdio);
			return launch.sandbox;
		});
		assert.deepStrictEqual(policies, Array(4).fill({
			network: { allowedDomains: [], deniedDomains: ['blocked.test'] },
			filesystem: { allowWrite: [], denyRead: ['/private'], denyWrite: ['/readonly'] },
		}));
	});

	test('maps configuration targets to collection provenance', () => {
		assert.deepStrictEqual([
			getMcpCollectionProvenance(ConfigurationTarget.USER),
			getMcpCollectionProvenance(ConfigurationTarget.USER_LOCAL),
			getMcpCollectionProvenance(ConfigurationTarget.USER_REMOTE),
			getMcpCollectionProvenance(ConfigurationTarget.WORKSPACE),
			getMcpCollectionProvenance(ConfigurationTarget.WORKSPACE_FOLDER),
			getMcpCollectionProvenance(undefined),
		], [
			McpCollectionProvenance.UserProfile,
			McpCollectionProvenance.UserProfile,
			McpCollectionProvenance.RemoteUser,
			McpCollectionProvenance.WorkspaceConfiguration,
			McpCollectionProvenance.WorkspaceFolderConfiguration,
			undefined,
		]);
	});
});
