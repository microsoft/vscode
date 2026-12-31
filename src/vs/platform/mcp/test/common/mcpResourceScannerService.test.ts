/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { parse } from '../../../../base/common/json.js';
import { Schemas } from '../../../../base/common/network.js';
import { URI } from '../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { ConfigurationTarget } from '../../../configuration/common/configuration.js';
import { FileService } from '../../../files/common/fileService.js';
import { IFileContent, IFileService } from '../../../files/common/files.js';
import { InMemoryFileSystemProvider } from '../../../files/common/inMemoryFilesystemProvider.js';
import { NullLogService } from '../../../log/common/log.js';
import { UriIdentityService } from '../../../uriIdentity/common/uriIdentityService.js';
import { IInstallableMcpServer } from '../../common/mcpManagement.js';
import { McpServerType, McpServerVariableType } from '../../common/mcpPlatformTypes.js';
import { McpResourceScannerService } from '../../common/mcpResourceScannerService.js';
import { McpResourceFormat } from '../../common/mcpWorkspaceConfiguration.js';

class ConcurrentEditFileService extends FileService {
	afterRead: (() => Promise<void>) | undefined;
	afterMissingRead: (() => Promise<void>) | undefined;

	override async readFile(...args: Parameters<IFileService['readFile']>): Promise<IFileContent> {
		let file: IFileContent;
		try {
			file = await super.readFile(...args);
		} catch (error) {
			const afterMissingRead = this.afterMissingRead;
			this.afterMissingRead = undefined;
			await afterMissingRead?.();
			throw error;
		}
		const afterRead = this.afterRead;
		this.afterRead = undefined;
		await afterRead?.();
		return file;
	}
}

suite('McpResourceScannerService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const resource = URI.from({ scheme: Schemas.inMemory, path: '/workspace/.mcp.json' });
	const target = ConfigurationTarget.WORKSPACE_FOLDER;
	const format = McpResourceFormat.WorkspaceRoot;
	let fileService: ConcurrentEditFileService;
	let scanner: McpResourceScannerService;

	setup(() => {
		fileService = store.add(new ConcurrentEditFileService(new NullLogService()));
		store.add(fileService.registerProvider(Schemas.inMemory, store.add(new InMemoryFileSystemProvider())));
		scanner = store.add(new McpResourceScannerService(fileService, store.add(new UriIdentityService(fileService))));
	});

	const server = (name: string): IInstallableMcpServer => ({ name, config: { type: McpServerType.LOCAL, command: name } });
	const read = async () => (await fileService.readFile(resource)).value.toString();
	const write = (content: string) => fileService.writeFile(resource, VSBuffer.fromString(content));

	suite('VS Code input cleanup', () => {
		const input = (id: string) => ({ id, type: McpServerVariableType.PROMPT, description: id, password: true });

		for (const target of [ConfigurationTarget.USER, ConfigurationTarget.WORKSPACE_FOLDER, ConfigurationTarget.WORKSPACE] as const) {
			test(`removes only unreferenced inputs belonging to removed servers at target ${target}`, async () => {
				const removed = {
					type: McpServerType.LOCAL,
					command: '${input:command}',
					args: ['${input:argument}', '${input:shared}', '${input:sharedLonger}'],
					env: { TOKEN: 'prefix-${input:token}-${input:token}' },
					cwd: '${input:directory}',
					windows: { args: ['${input:platform}'] },
					linux: { args: ['${input:otherPlatform}'] },
				};
				const kept = {
					type: McpServerType.REMOTE,
					url: 'https://${input:host}/mcp',
					headers: { Authorization: 'Bearer ${input:shared}' },
					osx: { headers: { Token: '${input:otherPlatform}' } },
				};
				const inputs = ['command', 'argument', 'shared', 'sharedLonger', 'token', 'directory', 'platform', 'otherPlatform', 'host', 'unrelated'].map(input);
				const config = { servers: { removed, kept }, inputs };
				await write(JSON.stringify(target === ConfigurationTarget.WORKSPACE ? { folders: [], settings: { mcp: config, 'editor.fontSize': 14 } } : config));

				await scanner.removeMcpServers(['removed', 'missing'], resource, target);

				const expected = { servers: { kept }, inputs: ['shared', 'otherPlatform', 'host', 'unrelated'].map(input) };
				assert.deepStrictEqual(JSON.parse(await read()), target === ConfigurationTarget.WORKSPACE
					? { folders: [], settings: { mcp: expected, 'editor.fontSize': 14 } }
					: expected);
			});
		}

		test('removes shared inputs when all referencing servers are removed together', async () => {
			await scanner.addMcpServers([
				{ name: 'one', config: { type: McpServerType.LOCAL, command: 'node', args: ['${input:shared}'] }, inputs: [input('shared')] },
				{ name: 'two', config: { type: McpServerType.REMOTE, url: 'https://${input:shared}/mcp' } },
			], resource, ConfigurationTarget.WORKSPACE_FOLDER);

			await scanner.removeMcpServers(['one', 'two'], resource, ConfigurationTarget.WORKSPACE_FOLDER);

			assert.deepStrictEqual(JSON.parse(await read()), { servers: {}, inputs: [] });
		});

		test('deletes the user resource after removing its last server and input', async () => {
			await scanner.addMcpServers([
				{ name: 'one', config: { type: McpServerType.REMOTE, url: 'https://${input:host}/mcp' }, inputs: [input('host')] },
			], resource);

			await scanner.removeMcpServers(['one'], resource);

			assert.strictEqual(await fileService.exists(resource), false);
		});

		test('preserves inputs used by the root sandbox and unrelated inputs', async () => {
			const sandbox = { filesystem: { allowWrite: ['${input:directory}'] } };
			const inputs = [input('directory'), input('unrelated')];
			await write(JSON.stringify({ servers: { one: { type: McpServerType.LOCAL, command: 'node', cwd: '${input:directory}' } }, inputs, sandbox }));

			await scanner.removeMcpServers(['one'], resource);

			assert.deepStrictEqual(JSON.parse(await read()), { servers: {}, inputs, sandbox });
		});

		test('preserves inputs when the server is missing or has no input references', async () => {
			const inputs = [input('unrelated')];
			await scanner.addMcpServers([{ ...server('one'), inputs }], resource);

			await scanner.removeMcpServers(['missing', 'one'], resource);

			assert.deepStrictEqual(JSON.parse(await read()), { servers: {}, inputs });
		});

		test('handles input IDs containing JSON escapes and references in object keys', async () => {
			const id = 'quoted"\\input';
			await write(JSON.stringify({
				servers: { one: { type: McpServerType.LOCAL, command: 'node', env: { [`\${input:${id}}`]: '${input:value}' } } },
				inputs: [input(id), input('value'), input('unrelated')],
			}));

			await scanner.removeMcpServers(['one'], resource);

			assert.deepStrictEqual(JSON.parse(await read()), { servers: {}, inputs: [input('unrelated')] });
		});

		for (const hasRemainingServer of [true, false]) {
			test(`preserves transitive input defaults with remaining server: ${hasRemainingServer}`, async () => {
				const kept = { type: McpServerType.LOCAL, command: '${input:alias}' };
				const inputs = [
					input('shared'),
					{ ...input('middle'), default: '${input:shared}' },
					{ ...input('alias'), default: '${input:middle}' },
				];
				await write(JSON.stringify({
					servers: {
						removed: { type: McpServerType.LOCAL, command: 'node', args: ['${input:shared}', '${input:middle}', '${input:exclusive}'] },
						...(hasRemainingServer ? { kept } : {}),
					},
					inputs: [...inputs, input('exclusive')],
				}));

				await scanner.removeMcpServers(['removed'], resource);

				assert.deepStrictEqual(JSON.parse(await read()), { servers: hasRemainingServer ? { kept } : {}, inputs });
			});
		}

		for (const referencingDeclarationLast of [true, false]) {
			test(`preserves duplicate input dependencies with referencing declaration last: ${referencingDeclarationLast}`, async () => {
				const kept = { type: McpServerType.LOCAL, command: '${input:alias}' };
				const literal = { ...input('alias'), default: 'literal' };
				const referencing = { ...input('alias'), default: '${input:middle}' };
				const inputs = [
					input('shared'),
					{ ...input('middle'), default: '${input:shared}' },
					...(referencingDeclarationLast ? [literal, referencing] : [referencing, literal]),
				];
				await write(JSON.stringify({
					servers: {
						removed: { type: McpServerType.LOCAL, command: 'node', args: ['${input:shared}', '${input:middle}', '${input:exclusive}'] },
						kept,
					},
					inputs: [...inputs, input('exclusive')],
				}));

				await scanner.removeMcpServers(['removed'], resource);

				assert.deepStrictEqual(JSON.parse(await read()), { servers: { kept }, inputs });
			});
		}

		test('preserves cyclic input dependencies without retaining an unreferenced cycle', async () => {
			const inputs = [
				{ ...input('alias'), default: '${input:shared}' },
				{ ...input('shared'), default: '${input:alias}' },
			];
			await write(JSON.stringify({
				servers: { removed: { type: McpServerType.LOCAL, command: 'node', args: ['${input:shared}', '${input:unusedA}', '${input:unusedB}'] } },
				inputs: [...inputs, { ...input('unusedA'), default: '${input:unusedB}' }, { ...input('unusedB'), default: '${input:unusedA}' }],
			}));

			await scanner.removeMcpServers(['removed'], resource);

			assert.deepStrictEqual(JSON.parse(await read()), { servers: {}, inputs });
		});
	});

	suite('Copilot Global', () => {
		const format = McpResourceFormat.CopilotGlobal;

		test('merges queued additions and preserves unknown neighboring CLI entries', async () => {
			const original = '{\r\n  "custom": true,\r\n  "mcpServers": { "keep": { "type": "ws", "url": "ws://localhost", "tools": ["read"] }, "invalid": null }\r\n}\r\n';
			await write(original);
			await Promise.all([
				scanner.addMcpServers([server('one')], resource, undefined, format),
				scanner.addMcpServers([server('two')], resource, undefined, format),
			]);
			await scanner.removeMcpServers(['one'], resource, undefined, format);
			const content = await read();
			assert.deepStrictEqual({
				document: JSON.parse(content),
				lineEndings: content.includes('\r\n') && !content.replaceAll('\r\n', '').includes('\n'),
				names: Object.keys((await scanner.scanMcpServers(resource, undefined, format)).servers ?? {}),
			}, {
				document: { custom: true, mcpServers: { keep: { type: 'ws', url: 'ws://localhost', tools: ['read'] }, invalid: null, two: { type: 'stdio', command: 'two', args: [], tools: ['*'] } } },
				lineEndings: true,
				names: ['two'],
			});
		});

		test('missing reads and removals do not create a file; addition creates Copilot format', async () => {
			await scanner.scanMcpServers(resource, undefined, format);
			await scanner.removeMcpServers(['absent'], resource, undefined, format);
			assert.strictEqual(await fileService.exists(resource), false);
			await scanner.addMcpServers([server('new')], resource, undefined, format);
			assert.deepStrictEqual(JSON.parse(await read()), { mcpServers: { new: { type: 'stdio', command: 'new', args: [], tools: ['*'] } } });
		});

		for (const original of ['', 'null', '[]', '{ broken', '{"mcpServers":null}', '{"mcpServers":[]}', '{"mcpServers":"bad"}']) {
			test(`rejects invalid documents without writes: ${original}`, async () => {
				await write(original);
				await assert.rejects(scanner.addMcpServers([server('new')], resource, undefined, format));
				await assert.rejects(scanner.removeMcpServers(['old'], resource, undefined, format));
				assert.strictEqual(await read(), original);
			});
		}

		test('rejects unsupported and malformed entries before writing any part of a batch', async () => {
			const original = '{"mcpServers":{}}';
			await write(original);
			const invalidServers: IInstallableMcpServer[] = [
				{ ...server('envFile'), config: { type: McpServerType.LOCAL, command: 'node', envFile: '.env' } },
				{ ...server('empty'), config: { type: McpServerType.LOCAL, command: ' ' } },
				{ ...server('input'), config: { type: McpServerType.LOCAL, command: 'node', args: ['${input:token}'] } },
				{ ...server('inputs'), inputs: [{ id: 'token', type: McpServerVariableType.PROMPT, description: 'Token' }] },
				JSON.parse('{"name":"bad-args","config":{"type":"stdio","command":"node","args":[1]}}'),
				JSON.parse('{"name":"bad-env","config":{"type":"stdio","command":"node","env":{"A":{}}}}'),
				JSON.parse('{"name":"bad-oauth","config":{"type":"http","url":"https://example.com","oauth":{"secret":"lost"}}}'),
			];
			for (const invalid of invalidServers) {
				await assert.rejects(scanner.addMcpServers([server('valid'), invalid], resource, undefined, format));
			}
			await assert.rejects(scanner.updateSandboxConfig(data => data, resource, undefined, format));
			assert.strictEqual(await read(), original);
		});

		for (const exists of [false, true]) {
			test(`does not overwrite concurrent ${exists ? 'same-size edits' : 'creation'}`, async () => {
				const concurrent = '{"mcpServers":{"new":{"command":"new"}}}';
				if (exists) {
					await write('{"mcpServers":{"old":{"command":"old"}}}');
					fileService.afterRead = async () => { await write(concurrent); };
				} else {
					fileService.afterMissingRead = async () => { await write(concurrent); };
				}
				await assert.rejects(scanner.addMcpServers([server('mine')], resource, undefined, format));
				assert.strictEqual(await read(), concurrent);
			});
		}

		test('updates only changed properties and keeps CLI-owned fields', async () => {
			await write('{\n  "mcpServers": {\n    "github": { "type": "stdio", "command": "npx", "args": ["server"], "tools": ["read", "write"], "timeout": 30, "env": { "A": "1" } }\n  }\n}\n');
			const previous = (await scanner.scanMcpServers(resource, undefined, format)).servers!.github;
			await scanner.updateMcpServer('github', previous, { type: McpServerType.LOCAL, command: 'npx', args: ['server'], env: { A: '2', B: '3' }, cwd: '/work' }, resource, undefined, format);
			await assert.rejects(scanner.updateMcpServer('missing', previous, previous, resource, undefined, format));
			await assert.rejects(scanner.updateMcpServer('github', previous, { type: McpServerType.LOCAL, command: 'npx', env: { A: '${input:token}' } }, resource, undefined, format));

			assert.deepStrictEqual(JSON.parse(await read()), {
				mcpServers: { github: { type: 'stdio', command: 'npx', args: ['server'], tools: ['read', 'write'], timeout: 30, env: { A: '2', B: '3' }, cwd: '/work' } },
			});
		});

		test('keeps number and null env values and writes the canonical stdio type', async () => {
			await write('{"mcpServers":{"server":{"type":"local","command":"node","env":{"A":"1","PORT":3000,"UNSET":null}},"remote":{"type":"http","url":"https://example.com/mcp","tools":["*"]}}}');
			const servers = (await scanner.scanMcpServers(resource, undefined, format)).servers!;
			await scanner.updateMcpServer('server', servers.server, { type: McpServerType.LOCAL, command: 'node', env: { A: '2', PORT: 3000, UNSET: null } }, resource, undefined, format);
			await scanner.updateMcpServer('remote', servers.remote, { type: McpServerType.LOCAL, command: 'node' }, resource, undefined, format);

			assert.deepStrictEqual(JSON.parse(await read()).mcpServers, {
				server: { type: 'local', command: 'node', env: { A: '2', PORT: 3000, UNSET: null } },
				remote: { type: 'stdio', tools: ['*'], command: 'node', args: [] },
			});
		});

		test('switching from SSE to HTTP rewrites the type however the file spells SSE', async () => {
			await write('{"mcpServers":{"typed":{"type":"sse","url":"https://example.com/a","tools":["*"]},"transport":{"type":"http","transport":"sse","url":"https://example.com/b"}}}');
			const servers = (await scanner.scanMcpServers(resource, undefined, format)).servers!;
			for (const name of ['typed', 'transport']) {
				const previous = servers[name];
				assert.ok(previous.type === McpServerType.REMOTE && previous.transport === 'sse');
				await scanner.updateMcpServer(name, previous, { ...previous, transport: undefined }, resource, undefined, format);
			}
			const reloaded = (await scanner.scanMcpServers(resource, undefined, format)).servers!;

			assert.deepStrictEqual({
				document: JSON.parse(await read()).mcpServers,
				reloadedTransports: Object.values(reloaded).map(server => server.type === McpServerType.REMOTE ? server.transport : undefined),
			}, {
				document: { typed: { type: 'http', url: 'https://example.com/a', tools: ['*'] }, transport: { type: 'http', url: 'https://example.com/b' } },
				reloadedTransports: [undefined, undefined],
			});
		});

		test('switching transport replaces type-specific properties only', async () => {
			await write('{"mcpServers":{"remote":{"type":"local","command":"node","args":["server.js"],"tools":["*"],"custom":1}}}');
			const previous = (await scanner.scanMcpServers(resource, undefined, format)).servers!.remote;
			await scanner.updateMcpServer('remote', previous, { type: McpServerType.REMOTE, transport: 'sse', url: 'https://example.com/sse' }, resource, undefined, format);

			assert.deepStrictEqual(JSON.parse(await read()), {
				mcpServers: { remote: { type: 'sse', tools: ['*'], custom: 1, url: 'https://example.com/sse' } },
			});
		});
	});

	test('switching a root server from SSE to HTTP rewrites the type however the file spells SSE', async () => {
		await write('{ "mcpServers": { "typed": { "type": "sse", "url": "https://example.com/a", "custom": 1 }, "transport": { "type": "http", "transport": "sse", "url": "https://example.com/b" } } }');
		const servers = (await scanner.scanMcpServers(resource, target, format)).servers!;
		for (const name of ['typed', 'transport']) {
			const previous = servers[name];
			assert.ok(previous.type === McpServerType.REMOTE && previous.transport === 'sse');
			await scanner.updateMcpServer(name, previous, { ...previous, transport: undefined }, resource, target, format);
		}
		const reloaded = (await scanner.scanMcpServers(resource, target, format)).servers!;

		assert.deepStrictEqual({
			document: parse(await read()).mcpServers,
			reloadedTransports: Object.values(reloaded).map(server => server.type === McpServerType.REMOTE ? server.transport : undefined),
		}, {
			document: { typed: { type: 'http', url: 'https://example.com/a', custom: 1 }, transport: { type: 'http', url: 'https://example.com/b' } },
			reloadedTransports: [undefined, undefined],
		});
	});

	test('unsupported entries already in a root server env do not block edits to other entries', async () => {
		await write('{ "mcpServers": { "keep": { "command": "node", "env": { "UNSET": null, "PORT": "1" } } } }');
		const previous = { type: McpServerType.LOCAL, command: 'node', env: { UNSET: null, PORT: '1' } } as const;
		await scanner.updateMcpServer('keep', previous, { ...previous, env: { UNSET: null, PORT: '2' } }, resource, target, format);
		await assert.rejects(scanner.updateMcpServer('keep', previous, { ...previous, env: { UNSET: null, PORT: '1', OTHER: null } }, resource, target, format));

		assert.deepStrictEqual(parse(await read()), { mcpServers: { keep: { command: 'node', env: { UNSET: null, PORT: '2' } } } });
	});

	test('unsupported properties already in a root server do not block edits to other properties', async () => {
		await write('{ "mcpServers": { "keep": { "command": "node", "cwd": "/work", "envFile": ".env" } } }');
		const previous = { type: McpServerType.LOCAL, command: 'node', cwd: '/work', envFile: '.env' } as const;
		await scanner.updateMcpServer('keep', previous, { ...previous, env: { A: '1' } }, resource, target, format);
		await assert.rejects(scanner.updateMcpServer('keep', previous, { ...previous, cwd: '/other' }, resource, target, format));

		assert.deepStrictEqual(parse(await read()), { mcpServers: { keep: { command: 'node', cwd: '/work', envFile: '.env', env: { A: '1' } } } });
	});

	test('updates only changed properties of a root server', async () => {
		await write('{\n  // comment\n  "mcpServers": { "keep": { "command": "node", "args": ["a"], "custom": true } }\n}\n');
		await scanner.updateMcpServer('keep', { type: McpServerType.LOCAL, command: 'node', args: ['a'] }, { type: McpServerType.LOCAL, command: 'node', args: ['b'], env: { A: '1' } }, resource, target, format);
		const content = await read();
		assert.deepStrictEqual({ document: parse(content), comment: content.includes('// comment') }, {
			document: { mcpServers: { keep: { command: 'node', args: ['b'], custom: true, env: { A: '1' } } } },
			comment: true,
		});
	});

	test('creates a canonical wrapped JSON document and merges concurrent additions', async () => {
		await Promise.all([
			scanner.addMcpServers([server('one')], resource, target, format),
			scanner.addMcpServers([server('two')], resource, target, format),
		]);
		assert.deepStrictEqual(JSON.parse(await read()), { mcpServers: { one: server('one').config, two: server('two').config } });
	});

	for (const wrapped of [true, false]) {
		test(`preserves ${wrapped ? 'wrapped' : 'flat'} JSONC, unknown properties and invalid neighboring entries`, async () => {
			const entries = '"keep": { "command": "keep", "custom": true }, "invalid": null, "remove": { "command": "old" },';
			await write(wrapped
				? `{\r\n  // document comment\r\n  "mcpServers": { ${entries} },\r\n  "other": { "value": 1 },\r\n}\r\n`
				: `{\r\n  // document comment\r\n  ${entries}\r\n  "other": { "value": 1 },\r\n}\r\n`);
			await scanner.addMcpServers([server('new')], resource, target, format);
			await scanner.removeMcpServers(['remove'], resource, target, format);
			const content = await read();
			const scanned = await scanner.scanMcpServers(resource, target, format);
			const expected = { keep: { command: 'keep', custom: true }, invalid: null, new: server('new').config };
			assert.deepStrictEqual({
				content: parse(content),
				comment: content.includes('// document comment'),
				lineEndings: content.includes('\r\n') && !content.replaceAll('\r\n', '').includes('\n'),
				scannedNames: Object.keys(scanned.servers ?? {}),
			}, {
				content: wrapped ? { mcpServers: expected, other: { value: 1 } } : { ...expected, other: { value: 1 } },
				comment: true,
				lineEndings: true,
				scannedNames: ['keep', 'new'],
			});
		});
	}

	test('removes malformed entries and keeps the empty root document', async () => {
		await write('{"mcpServers":{"invalid":null,"one":{"command":"one"}},"other":true}');
		await scanner.removeMcpServers(['invalid', 'one', 'absent'], resource, target, format);
		assert.deepStrictEqual(JSON.parse(await read()), { mcpServers: {}, other: true });
	});

	test('missing root reads and removals do not create a file', async () => {
		const scanned = await scanner.scanMcpServers(resource, target, format);
		await scanner.removeMcpServers(['absent'], resource, target, format);
		assert.deepStrictEqual({ scanned, exists: await fileService.exists(resource) }, { scanned: { servers: {} }, exists: false });
	});

	test('rejects invalid batches and unsupported sandbox changes without writes', async () => {
		const original = '{"mcpServers":{"keep":{"command":"keep"}}}';
		await write(original);
		await assert.rejects(scanner.addMcpServers([server('valid'), { ...server('invalid'), config: { ...server('invalid').config, gallery: true } }], resource, target, format));
		await assert.rejects(scanner.addMcpServers([{
			...server('assisted'),
			inputs: [{ id: 'token', type: McpServerVariableType.PROMPT, description: 'Token', password: true }],
		}], resource, target, format));
		await assert.rejects(scanner.updateSandboxConfig(data => ({ ...data, sandbox: {} }), resource, target, format));
		assert.strictEqual(await read(), original);
	});

	for (const content of ['{ broken', '{"mcpServers":null}', '{"mcpServers":[]}', '{"mcpServers":"bad"}']) {
		test(`never overwrites invalid root content: ${content}`, async () => {
			await write(content);
			await assert.rejects(scanner.scanMcpServers(resource, target, format));
			await assert.rejects(scanner.addMcpServers([server('new')], resource, target, format));
			await assert.rejects(scanner.removeMcpServers(['old'], resource, target, format));
			assert.strictEqual(await read(), content);
		});
	}

	test('does not turn a flat server named mcpServers into a wrapper accidentally', async () => {
		const content = '{"existing":{"command":"node"}}';
		await write(content);
		await assert.rejects(scanner.addMcpServers([server('mcpServers')], resource, target, format));
		assert.strictEqual(await read(), content);
	});

	test('detects a same-size concurrent edit before overwriting an existing file', async () => {
		await write('{"mcpServers":{"old":{"command":"old"}}}');
		const concurrent = '{"mcpServers":{"new":{"command":"new"}}}';
		fileService.afterRead = async () => { await write(concurrent); };
		await assert.rejects(scanner.addMcpServers([server('mine')], resource, target, format));
		assert.strictEqual(await read(), concurrent);
	});

	test('does not overwrite a concurrently created root file', async () => {
		const concurrent = '{"mcpServers":{"other":{"command":"other"}}}';
		fileService.afterMissingRead = async () => { await write(concurrent); };
		await assert.rejects(scanner.addMcpServers([server('mine')], resource, target, format));
		assert.strictEqual(await read(), concurrent);
	});

	test('does not recreate a concurrently deleted root file', async () => {
		await write('{"mcpServers":{"old":{"command":"old"}}}');
		fileService.afterRead = () => fileService.del(resource);
		await assert.rejects(scanner.addMcpServers([server('mine')], resource, target, format));
		assert.strictEqual(await fileService.exists(resource), false);
	});

	test('omitting format preserves legacy configuration and inputs even for a root-named resource', async () => {
		const inputs = [{ id: 'token', type: McpServerVariableType.PROMPT, description: 'Token', password: true }];
		await scanner.addMcpServers([{ ...server('legacy'), inputs }], resource, target);
		await scanner.updateSandboxConfig(data => ({ ...data, sandbox: { network: { allowedDomains: ['example.com'] } } }), resource, target);
		assert.deepStrictEqual(JSON.parse(await read()), {
			servers: { legacy: server('legacy').config },
			inputs,
			sandbox: { network: { allowedDomains: ['example.com'] } },
		});
	});

	test('should not keep the queue of a file after all operations are done', async () => {
		const add = (name: string) => scanner.addMcpServers([server(name)], resource, target);

		// three is added while two is still running and has to wait in the same queue
		await Promise.all([add('one').then(() => add('three')), add('two')]);

		assert.deepStrictEqual(Object.keys(JSON.parse(await read()).servers), ['one', 'two', 'three']);
		assert.strictEqual((scanner as unknown as { resourcesAccessQueueMap: { size: number } }).resourcesAccessQueueMap.size, 0);
	});
});
