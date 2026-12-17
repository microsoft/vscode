/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { Schemas } from '../../../../base/common/network.js';
import { join } from '../../../../base/common/path.js';
import { URI } from '../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { IFileService } from '../../../files/common/files.js';
import { FileService } from '../../../files/common/fileService.js';
import { DiskFileSystemProvider } from '../../../files/node/diskFileSystemProvider.js';
import { createInMemoryFileService } from '../../../files/test/common/inMemoryFileService.js';
import { InstantiationService } from '../../../instantiation/common/instantiationService.js';
import { ServiceCollection } from '../../../instantiation/common/serviceCollection.js';
import { NullLogService } from '../../../log/common/log.js';
import { AhpErrorCodes, ContentEncoding, ResourceType, type ResourceReadResult } from '../../common/state/sessionProtocol.js';
import { AgentHostResourceProviders } from '../../node/agentHostResourceProviders.js';

suite('AgentHostResourceProviders', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	let fileService: FileService;
	let resources: AgentHostResourceProviders;

	setup(() => {
		fileService = createInMemoryFileService(disposables, Schemas.inMemory);
		const instantiationService = disposables.add(new InstantiationService(new ServiceCollection([IFileService, fileService]), true));
		resources = disposables.add(instantiationService.createInstance(AgentHostResourceProviders));
	});

	test('routes by scheme and forwards the URI and encoding', async () => {
		const calls: { scheme: string; uri: string; encoding: ContentEncoding }[] = [];
		for (const scheme of ['first-resource', 'second-resource']) {
			disposables.add(resources.registerProvider(scheme, {
				read: async (uri, encoding) => {
					calls.push({ scheme, uri: uri.toString(), encoding });
					return { data: scheme, encoding, contentType: 'text/plain' };
				},
			}));
		}

		const first = await resources.read(URI.parse('first-resource:/content?query'), ContentEncoding.Utf8);
		const second = await resources.read(URI.parse('second-resource:/other#fragment'), ContentEncoding.Base64);

		assert.deepStrictEqual({ calls, results: [first, second] }, {
			calls: [
				{ scheme: 'first-resource', uri: 'first-resource:/content?query', encoding: ContentEncoding.Utf8 },
				{ scheme: 'second-resource', uri: 'second-resource:/other#fragment', encoding: ContentEncoding.Base64 },
			],
			results: [
				{ data: 'first-resource', encoding: ContentEncoding.Utf8, contentType: 'text/plain' },
				{ data: 'second-resource', encoding: ContentEncoding.Base64, contentType: 'text/plain' },
			],
		});
	});

	test('falls back to the filesystem for unregistered schemes', async () => {
		const uri = URI.from({ scheme: Schemas.inMemory, path: '/content.txt' });
		await fileService.writeFile(uri, VSBuffer.fromString('content'));

		assert.deepStrictEqual([
			await resources.read(uri, ContentEncoding.Utf8),
			await resources.read(uri, ContentEncoding.Base64),
		], [
			{ data: 'content', encoding: ContentEncoding.Utf8, contentType: 'text/plain' },
			{ data: 'Y29udGVudA==', encoding: ContentEncoding.Base64, contentType: 'text/plain' },
		]);
	});

	test('filesystem fallback resolves symlink targets for resourceResolve', async () => {
		const root = await mkdtemp(join(tmpdir(), 'vscode-agent-host-resolve-'));
		try {
			const granted = join(root, 'granted');
			const outside = join(root, 'outside');
			const link = join(granted, 'link');
			const outsideFile = join(outside, 'content.txt');
			const insideFile = join(granted, 'inside.txt');
			await mkdir(granted);
			await mkdir(outside);
			await writeFile(outsideFile, 'outside');
			await writeFile(insideFile, 'inside');
			await symlink(outside, link, process.platform === 'win32' ? 'junction' : 'dir');
			disposables.add(fileService.registerProvider(Schemas.file, disposables.add(new DiskFileSystemProvider(new NullLogService()))));

			const linkUri = URI.file(link);
			const linkedFileUri = URI.file(join(link, 'content.txt'));
			const insideFileUri = URI.file(insideFile);
			const channel = 'ahp-root://';
			const [linkedFolder, linkedFile, noFollow, insideFileResult] = await Promise.all([
				resources.resolve({ channel, uri: linkUri.toString() }),
				resources.resolve({ channel, uri: linkedFileUri.toString() }),
				resources.resolve({ channel, uri: linkUri.toString(), followSymlinks: false }),
				resources.resolve({ channel, uri: insideFileUri.toString() }),
			]);
			assert.deepStrictEqual({
				linkedFolder: linkedFolder.uri,
				linkedFile: linkedFile.uri,
				noFollow: { uri: noFollow.uri, type: noFollow.type },
				insideFile: insideFileResult.uri,
			}, {
				linkedFolder: URI.file(await realpath(outside)).toString(),
				linkedFile: URI.file(await realpath(outsideFile)).toString(),
				noFollow: { uri: linkUri.toString(), type: ResourceType.Symlink },
				insideFile: URI.file(await realpath(insideFile)).toString(),
			});
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	test('filesystem fallback reports a dangling symlink target as not found', async () => {
		const root = await mkdtemp(join(tmpdir(), 'vscode-agent-host-dangling-'));
		try {
			const linkUri = URI.file(join(root, 'dangling'));
			await symlink(join(root, 'missing'), linkUri.fsPath, process.platform === 'win32' ? 'junction' : 'dir');
			disposables.add(fileService.registerProvider(Schemas.file, disposables.add(new DiskFileSystemProvider(new NullLogService()))));

			const params = { channel: 'ahp-root://' as const, uri: linkUri.toString() };
			const noFollow = await resources.resolve({ ...params, followSymlinks: false });
			assert.deepStrictEqual({ uri: noFollow.uri, type: noFollow.type }, { uri: params.uri, type: ResourceType.Symlink });
			await assert.rejects(resources.resolve(params), {
				code: AhpErrorCodes.NotFound,
				message: `Resource not found: ${params.uri}`,
			});
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	test('routes operations by their resource or source URI and forwards parameters', async () => {
		const calls: { operation: string; params: object }[] = [];
		disposables.add(resources.registerProvider('test-resource', {
			list: async uri => {
				calls.push({ operation: 'list', params: uri });
				return { entries: [] };
			},
			write: async params => {
				calls.push({ operation: 'write', params });
				return {};
			},
			copy: async params => {
				calls.push({ operation: 'copy', params });
				return {};
			},
			delete: async params => {
				calls.push({ operation: 'delete', params });
				return {};
			},
			move: async params => {
				calls.push({ operation: 'move', params });
				return {};
			},
			resolve: async params => {
				calls.push({ operation: 'resolve', params });
				return { uri: params.uri, type: ResourceType.File };
			},
			mkdir: async params => {
				calls.push({ operation: 'mkdir', params });
				return {};
			},
		}));
		const channel = 'ahp-root://';
		const uri = URI.parse('test-resource:/content?query#fragment');
		const source = uri.toString();
		const destination = URI.from({ scheme: Schemas.inMemory, path: '/destination' }).toString();

		const results = [
			await resources.list(uri),
			await resources.write({ channel, uri: source, data: 'content', encoding: ContentEncoding.Utf8, createOnly: true }),
			await resources.copy({ channel, source, destination, failIfExists: true }),
			await resources.delete({ channel, uri: source, recursive: true }),
			await resources.move({ channel, source, destination, failIfExists: true }),
			await resources.resolve({ channel, uri: source, followSymlinks: false }),
			await resources.mkdir({ channel, uri: source }),
		];

		assert.deepStrictEqual({ calls, results }, {
			calls: [
				{ operation: 'list', params: uri },
				{ operation: 'write', params: { channel, uri: source, data: 'content', encoding: ContentEncoding.Utf8, createOnly: true } },
				{ operation: 'copy', params: { channel, source, destination, failIfExists: true } },
				{ operation: 'delete', params: { channel, uri: source, recursive: true } },
				{ operation: 'move', params: { channel, source, destination, failIfExists: true } },
				{ operation: 'resolve', params: { channel, uri: source, followSymlinks: false } },
				{ operation: 'mkdir', params: { channel, uri: source } },
			],
			results: [{ entries: [] }, {}, {}, {}, {}, { uri: source, type: ResourceType.File }, {}],
		});
	});

	test('rejects unsupported provider operations and restores filesystem fallback when unregistered', async () => {
		const uri = URI.from({ scheme: Schemas.inMemory, path: '/' });
		await fileService.writeFile(URI.joinPath(uri, 'content.txt'), VSBuffer.fromString('content'));
		const registration = disposables.add(resources.registerProvider(uri.scheme, {
			read: async () => ({ data: 'provider', encoding: ContentEncoding.Utf8, contentType: 'text/plain' }),
		}));

		await assert.rejects(resources.list(uri), {
			code: AhpErrorCodes.NotFound,
			message: `Resource operation 'list' is not supported for: ${uri.toString()}`,
		});
		registration.dispose();

		assert.deepStrictEqual(await resources.list(uri), {
			entries: [{ name: 'content.txt', type: 'file' }],
		});
	});

	test('rejects duplicate scheme registrations without replacing the provider', async () => {
		const result: ResourceReadResult = { data: 'first', encoding: ContentEncoding.Utf8, contentType: 'text/plain' };
		disposables.add(resources.registerProvider('test-resource', { read: async () => result }));

		assert.throws(() => disposables.add(resources.registerProvider('test-resource', {
			read: async () => ({ ...result, data: 'second' }),
		})), { message: 'Resource provider already registered for scheme: test-resource' });
		assert.deepStrictEqual(await resources.read(URI.parse('test-resource:/content'), ContentEncoding.Utf8), result);
	});

	test('unregisters on disposal, restoring fallback and allowing re-registration', async () => {
		const uri = URI.from({ scheme: Schemas.inMemory, path: '/content.txt' });
		await fileService.writeFile(uri, VSBuffer.fromString('file'));
		const result: ResourceReadResult = { data: 'provider', encoding: ContentEncoding.Utf8, contentType: 'text/plain' };
		const registration = disposables.add(resources.registerProvider(uri.scheme, { read: async () => result }));

		const before = await resources.read(uri, ContentEncoding.Utf8);
		registration.dispose();
		const after = await resources.read(uri, ContentEncoding.Utf8);
		disposables.add(resources.registerProvider(uri.scheme, { read: async () => ({ ...result, data: 'replacement' }) }));
		const replacement = await resources.read(uri, ContentEncoding.Utf8);

		assert.deepStrictEqual([before, after, replacement], [
			result,
			{ data: 'file', encoding: ContentEncoding.Utf8, contentType: 'text/plain' },
			{ data: 'replacement', encoding: ContentEncoding.Utf8, contentType: 'text/plain' },
		]);
	});
});
