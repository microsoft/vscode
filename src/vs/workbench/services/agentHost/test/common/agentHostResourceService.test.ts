/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { CancellationError } from '../../../../../base/common/errors.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ConfigurationTarget } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { FileOperationError, FileOperationResult, IFileService } from '../../../../../platform/files/common/files.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import {
	AgentHostAccessMode,
	AgentHostPermissionMode,
	AgentHostPermissionsSetting,
	AgentHostLocalFilePermissionsSettingId,
	AgentHostResourcePermissionError,
	LOCAL_AGENT_HOST_RESOURCE_IDENTITY,
} from '../../../../../platform/agentHost/common/agentHostResourceService.js';
import { ContentEncoding, ResourceCopyParams, ResourceMoveParams } from '../../../../../platform/agentHost/common/state/protocol/commands.js';
import { ROOT_STATE_URI } from '../../../../../platform/agentHost/common/state/sessionState.js';
import { AgentHostResourceService } from '../../common/agentHostResourceService.js';
import { ITextModelService } from '../../../../../editor/common/services/resolverService.js';

const stubTextModelService = {} as unknown as ITextModelService;

class CapturingConfigurationService extends TestConfigurationService {
	override async updateValue(key: string, value: unknown, arg3?: ConfigurationTarget | unknown): Promise<void> {
		const target = typeof arg3 === 'number' ? arg3 as ConfigurationTarget : undefined;
		this.lastUpdate = { key, value, target };
		// Reflect into the inspected value so subsequent inspect() reads it back.
		await this.setUserConfiguration(key, value);
	}

	lastUpdate: { key: string; value: unknown; target?: ConfigurationTarget } | undefined;
}

/**
 * Stub file service that returns the URI as-is from `realpath`, with the
 * lexical normalization that `extUri.normalizePath` applied. This lets the
 * unit tests exercise the policy logic without a real filesystem; canonical
 * form == lexically normalized form.
 *
 * `undefined` realpath responses simulate non-existent paths to drive the
 * `_canonicalize` ancestor walk.
 */
function createStubFileService(opts?: {
	realpathReturns?: (uri: URI) => URI | undefined;
}): IFileService {
	return {
		canHandleResource: async () => true,
		realpath: async (resource: URI) => opts?.realpathReturns ? opts.realpathReturns(resource) : resource,
	} as unknown as IFileService;
}

suite('AgentHostResourceService', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function createService(initial?: AgentHostPermissionsSetting, fileService = createStubFileService()): { service: AgentHostResourceService; config: CapturingConfigurationService } {
		const config = new CapturingConfigurationService();
		if (initial) {
			void config.setUserConfiguration(AgentHostLocalFilePermissionsSettingId, initial);
		}
		const service = disposables.add(new AgentHostResourceService(config, Object.assign({ canHandleResource: async () => true }, fileService), stubTextModelService, new NullLogService()));
		return { service, config };
	}

	test('check denies when no grant exists', async () => {
		const { service } = createService();
		assert.strictEqual(await service.check('host', URI.file('/etc/passwd'), AgentHostPermissionMode.Read), false);
		assert.strictEqual(await service.check('host', URI.file('/etc/passwd'), AgentHostPermissionMode.Write), false);
	});

	test('trusted local identity cannot be spoofed by a remote local address', async () => {
		const { service } = createService();
		const uri = URI.file('/etc/passwd');

		assert.deepStrictEqual({
			trustedLocal: await service.check(LOCAL_AGENT_HOST_RESOURCE_IDENTITY, uri, AgentHostPermissionMode.Write),
			remoteLocal: await service.check('local', uri, AgentHostPermissionMode.Read),
			normalizedRemoteLocal: await service.check('ws://local', uri, AgentHostPermissionMode.Read),
		}, {
			trustedLocal: true,
			remoteLocal: false,
			normalizedRemoteLocal: false,
		});
	});

	test('remote local address uses the normal permission request flow', async () => {
		const { service } = createService();
		const uri = URI.file('/etc/passwd');
		const promise = service.request('ws://local', { channel: 'ahp-root://', uri: uri.toString(), read: true });
		await new Promise(resolve => setTimeout(resolve, 0));
		const [pending] = service.allPending.get();

		assert.deepStrictEqual({
			address: pending.address,
			uri: pending.uri.toString(),
			mode: pending.mode,
		}, {
			address: 'local',
			uri: uri.toString(),
			mode: AgentHostPermissionMode.Read,
		});

		pending.deny();
		await assert.rejects(promise, (err: unknown) => err instanceof CancellationError);
	});

	test('implicit read grant covers descendants but not parent or sibling', async () => {
		const { service } = createService();
		disposables.add(service.grantImplicitRead('host', URI.file('/plugins/foo')));

		assert.strictEqual(await service.check('host', URI.file('/plugins/foo'), AgentHostPermissionMode.Read), true);
		assert.strictEqual(await service.check('host', URI.file('/plugins/foo/skill.md'), AgentHostPermissionMode.Read), true);
		assert.strictEqual(await service.check('host', URI.file('/plugins'), AgentHostPermissionMode.Read), false);
		assert.strictEqual(await service.check('host', URI.file('/plugins/bar'), AgentHostPermissionMode.Read), false);
	});

	test('implicit grant does not allow write', async () => {
		const { service } = createService();
		disposables.add(service.grantImplicitRead('host', URI.file('/plugins/foo')));
		assert.strictEqual(await service.check('host', URI.file('/plugins/foo'), AgentHostPermissionMode.Write), false);
	});

	test('persisted "r" allows read, denies write', async () => {
		const { service } = createService({
			'host': {
				[URI.file('/etc/foo').toString()]: AgentHostAccessMode.Read,
			},
		});
		assert.strictEqual(await service.check('host', URI.file('/etc/foo'), AgentHostPermissionMode.Read), true);
		assert.strictEqual(await service.check('host', URI.file('/etc/foo/bar'), AgentHostPermissionMode.Read), true);
		assert.strictEqual(await service.check('host', URI.file('/etc/foo'), AgentHostPermissionMode.Write), false);
	});

	test('persisted "rw" allows read and write', async () => {
		const { service } = createService({
			'host': {
				[URI.file('/etc/foo').toString()]: AgentHostAccessMode.ReadWrite,
			},
		});
		assert.strictEqual(await service.check('host', URI.file('/etc/foo'), AgentHostPermissionMode.Read), true);
		assert.strictEqual(await service.check('host', URI.file('/etc/foo'), AgentHostPermissionMode.Write), true);
		assert.strictEqual(await service.check('host', URI.file('/etc/foo/bar'), AgentHostPermissionMode.Write), true);
	});

	test('list projects readable grants through otherwise ungranted ancestors', async () => {
		const resolvedDirectories: string[] = [];
		const fileService = {
			realpath: async (resource: URI) => resource,
			resolve: async (resource: URI) => {
				resolvedDirectories.push(resource.path);
				const childrenByPath: Record<string, Array<{ name: string; isDirectory: boolean }>> = {
					'/': [
						{ name: 'foo', isDirectory: true },
						{ name: 'unrelated-root', isDirectory: true },
					],
					'/foo': [
						{ name: 'bar', isDirectory: true },
						{ name: 'qux', isDirectory: true },
						{ name: 'unrelated.txt', isDirectory: false },
					],
					'/foo/bar': [
						{ name: 'baz', isDirectory: false },
						{ name: 'unrelated.txt', isDirectory: false },
					],
					'/stale': [
						{ name: 'unrelated.txt', isDirectory: false },
					],
				};
				return {
					resource,
					isFile: false,
					isDirectory: true,
					isSymbolicLink: false,
					children: childrenByPath[resource.path] ?? [],
				};
			},
		} as unknown as IFileService;
		const { service } = createService({
			'host': {
				[URI.file('/foo/bar/baz').toString()]: AgentHostAccessMode.Read,
				[URI.file('/stale/missing.txt').toString()]: AgentHostAccessMode.Read,
			},
		}, fileService);
		disposables.add(service.grantImplicitRead('host', URI.file('/foo/qux')));

		assert.deepStrictEqual({
			root: await service.list('host', URI.file('/')),
			foo: await service.list('host', URI.file('/foo')),
			bar: await service.list('host', URI.file('/foo/bar')),
			stale: await service.list('host', URI.file('/stale')),
			resolvedDirectories,
		}, {
			root: { entries: [{ name: 'foo', type: 'directory' }] },
			foo: {
				entries: [
					{ name: 'bar', type: 'directory' },
					{ name: 'qux', type: 'directory' },
				],
			},
			bar: { entries: [{ name: 'baz', type: 'file' }] },
			stale: { entries: [] },
			resolvedDirectories: ['/', '/foo', '/foo/bar', '/stale'],
		});
	});

	test('persisted grants project through the original lexical symlink path', async () => {
		const fileService = {
			realpath: async (resource: URI) => resource.path.startsWith('/safe/link')
				? URI.file('/real' + resource.path.slice('/safe/link'.length))
				: resource,
			resolve: async (resource: URI) => ({
				resource,
				isFile: false,
				isDirectory: true,
				isSymbolicLink: false,
				children: resource.path === '/safe'
					? [{ name: 'link', isDirectory: true }]
					: [{ name: 'file.txt', isDirectory: false }],
			}),
		} as unknown as IFileService;
		const { service, config } = createService(undefined, fileService);
		const lexicalUri = URI.file('/safe/link/file.txt');
		const canonicalUri = URI.file('/real/file.txt');
		const promise = service.request('host', { channel: 'ahp-root://', uri: lexicalUri.toString(), read: true });
		await new Promise(resolve => setTimeout(resolve, 0));
		service.allPending.get()[0].allowAlways();
		await promise;

		const persisted = config.lastUpdate?.value as AgentHostPermissionsSetting;
		assert.deepStrictEqual(persisted, {
			'host': {
				[canonicalUri.toString()]: {
					mode: AgentHostAccessMode.Read,
					lexicalUri: lexicalUri.toString(),
				},
			},
		});

		const { service: restoredService } = createService(persisted, fileService);
		assert.deepStrictEqual({
			safe: await restoredService.list('host', URI.file('/safe')),
			link: await restoredService.list('host', URI.file('/safe/link')),
			read: await restoredService.check('host', lexicalUri, AgentHostPermissionMode.Read),
		}, {
			safe: { entries: [{ name: 'link', type: 'directory' }] },
			link: { entries: [{ name: 'file.txt', type: 'file' }] },
			read: true,
		});
	});

	test('list does not project grants from another host', async () => {
		const { service } = createService({
			'host-a': {
				[URI.file('/foo/bar').toString()]: AgentHostAccessMode.Read,
			},
		});

		await assert.rejects(
			service.list('host-b', URI.file('/')),
			(err: unknown) => err instanceof AgentHostResourcePermissionError,
		);
	});

	test('list returns the full contents of a granted directory', async () => {
		const fileService = {
			realpath: async (resource: URI) => resource,
			resolve: async (resource: URI) => ({
				resource,
				isFile: false,
				isDirectory: true,
				isSymbolicLink: false,
				children: [
					{ name: 'visible.txt', isDirectory: false },
					{ name: 'nested', isDirectory: true },
				],
			}),
		} as unknown as IFileService;
		const { service } = createService({
			'host': {
				[URI.file('/foo').toString()]: AgentHostAccessMode.Read,
			},
		}, fileService);

		assert.deepStrictEqual(await service.list('host', URI.file('/foo')), {
			entries: [
				{ name: 'visible.txt', type: 'file' },
				{ name: 'nested', type: 'directory' },
			],
		});
	});

	test('check canonicalizes via realpath so symlink to outside the grant is denied', async () => {
		// `/safe/sym` is a symlink to `/sensitive`. The grant is for `/safe` only.
		const fileService = createStubFileService({
			realpathReturns: uri => uri.path.startsWith('/safe/sym')
				? URI.file('/sensitive' + uri.path.slice('/safe/sym'.length))
				: uri,
		});
		const { service } = createService(undefined, fileService);
		disposables.add(service.grantImplicitRead('host', URI.file('/safe')));

		// `/safe/foo` resolves to itself; covered by grant.
		assert.strictEqual(await service.check('host', URI.file('/safe/foo'), AgentHostPermissionMode.Read), true);

		// `/safe/sym/leak` resolves through symlink to `/sensitive/leak`; not covered.
		assert.strictEqual(await service.check('host', URI.file('/safe/sym/leak'), AgentHostPermissionMode.Read), false);
	});

	test('implicit grant for a symlinked directory still covers descendants resolved through the symlink', async () => {
		// The grant root is itself a symlink: `/safe/sym` → `/real`.
		// A request for `/safe/sym/leaf` should canonicalize to `/real/leaf`,
		// and the grant should canonicalize to `/real`, so the comparison
		// passes. Pre-fix, the grant URI was stored lexically until realpath
		// completed, which left a window where the comparison failed.
		const fileService = createStubFileService({
			realpathReturns: uri => uri.path.startsWith('/safe/sym')
				? URI.file('/real' + uri.path.slice('/safe/sym'.length))
				: uri,
		});
		const { service } = createService(undefined, fileService);
		// Issue the grant and the check immediately, before any awaits, to
		// reproduce the race window.
		disposables.add(service.grantImplicitRead('host', URI.file('/safe/sym')));
		assert.strictEqual(await service.check('host', URI.file('/safe/sym/leaf'), AgentHostPermissionMode.Read), true);
	});

	test('check rejects path traversal via .. segments', async () => {
		const { service } = createService();
		disposables.add(service.grantImplicitRead('host', URI.file('/safe')));

		// `/safe/../etc/passwd` lexically normalizes to `/etc/passwd` — outside the grant.
		assert.strictEqual(await service.check('host', URI.file('/safe/../etc/passwd'), AgentHostPermissionMode.Read), false);
	});

	test('check canonicalizes nonexistent paths via the parent realpath', async () => {
		// `/safe/sym` is a symlink to `/real`. We're asking about a *new*
		// file at `/safe/sym/new.txt` (e.g. a `resourceWrite` for a file
		// that doesn't exist yet). Realpath returns `undefined` for the
		// file, so the service falls back to realpathing the parent.
		const fileService = createStubFileService({
			realpathReturns: uri => {
				if (uri.path === '/safe/sym/new.txt') {
					return undefined;
				}
				if (uri.path === '/safe/sym') {
					return URI.file('/real');
				}
				return uri;
			},
		});
		const { service } = createService(undefined, fileService);
		disposables.add(service.grantImplicitRead('host', URI.file('/real')));

		// Wait for the implicit-grant realpath upgrade to settle.
		await new Promise(resolve => setTimeout(resolve, 0));

		assert.strictEqual(
			await service.check('host', URI.file('/safe/sym/new.txt'), AgentHostPermissionMode.Read),
			true,
			'nonexistent file under a symlinked parent should canonicalize to /real/new.txt',
		);
	});

	test('check walks ancestors so nested missing paths through a symlink are denied', async () => {
		// `/safe/sym` → `/outside`. Intermediate `/safe/sym/a` and leaf
		// `/safe/sym/a/b.txt` do not exist. One missing component under the
		// symlink is already denied; two or more used to fall back to the
		// lexical workspace path and pass the `/safe` grant.
		const fileService = createStubFileService({
			realpathReturns: uri => {
				if (
					uri.path === '/safe/sym/a/b.txt'
					|| uri.path === '/safe/sym/a'
					|| uri.path === '/safe/sym/new.txt'
					|| uri.path === '/safe/new/dir/file.txt'
					|| uri.path === '/safe/new/dir'
					|| uri.path === '/safe/new'
				) {
					return undefined;
				}
				if (uri.path === '/safe/sym') {
					return URI.file('/outside');
				}
				return uri;
			},
		});
		const { service } = createService({
			'host': {
				[URI.file('/safe').toString()]: AgentHostAccessMode.ReadWrite,
			},
		}, fileService);

		assert.deepStrictEqual({
			nestedMissingThroughSymlink: await service.check('host', URI.file('/safe/sym/a/b.txt'), AgentHostPermissionMode.Write),
			oneLevelMissingThroughSymlink: await service.check('host', URI.file('/safe/sym/new.txt'), AgentHostPermissionMode.Write),
			nestedMissingInsideGrant: await service.check('host', URI.file('/safe/new/dir/file.txt'), AgentHostPermissionMode.Write),
		}, {
			nestedMissingThroughSymlink: false,
			oneLevelMissingThroughSymlink: false,
			nestedMissingInsideGrant: true,
		});
	});

	function describeOutcome(promise: Promise<unknown>): Promise<string> {
		return promise.then(
			() => 'ok',
			err => !(err instanceof AgentHostResourcePermissionError) ? String(err)
				: err.request ? `denied ${URI.parse(err.request.uri).path}`
					: 'denied without request',
		);
	}

	const notFound = () => new FileOperationError('not found', FileOperationResult.FILE_NOT_FOUND);

	suite('move and copy with nested symlinks', () => {
		/**
		 * `/safe/src/docs` links to `/safe/docs`, which links back to `/safe/src`
		 * and optionally to `/sensitive` through `leak` or to the missing
		 * `/safe/gone` through `broken`. Paths map to their realpath by
		 * substituting symlink prefixes until none applies.
		 */
		function createTreeFileService(extraLink: 'leak' | 'broken' | undefined, operations: string[]): IFileService {
			const links: Record<string, string> = {
				'/safe/src/docs': '/safe/docs',
				'/safe/docs/loop': '/safe/src',
				'/safe/docs/leak': '/sensitive',
				'/safe/docs/broken': '/safe/gone',
			};
			const directories: Record<string, Array<{ name: string; isDirectory: boolean; isSymbolicLink?: boolean }>> = {
				'/safe/src': [
					{ name: 'file.txt', isDirectory: false },
					{ name: 'docs', isDirectory: true, isSymbolicLink: true },
				],
				'/safe/docs': [
					{ name: 'loop', isDirectory: true, isSymbolicLink: true },
					...(extraLink ? [{ name: extraLink, isDirectory: extraLink === 'leak', isSymbolicLink: true }] : []),
				],
				'/sensitive': [{ name: 'secret.txt', isDirectory: false }],
			};
			const realpath = (path: string): string => {
				for (const [link, target] of Object.entries(links)) {
					if (path === link || path.startsWith(link + '/')) {
						return realpath(target + path.slice(link.length));
					}
				}
				return path;
			};
			return {
				realpath: async (resource: URI) => {
					const real = realpath(resource.path);
					if (real.startsWith('/safe/gone')) {
						throw notFound();
					}
					return URI.file(real);
				},
				stat: async (resource: URI) => {
					const separator = resource.path.lastIndexOf('/');
					if (!links[realpath(resource.path.slice(0, separator)) + resource.path.slice(separator)]) {
						throw notFound();
					}
					return { resource, isSymbolicLink: true };
				},
				resolve: async (resource: URI) => ({
					resource,
					isDirectory: !!directories[realpath(resource.path)],
					children: directories[realpath(resource.path)]?.map(child => ({ ...child, resource: URI.joinPath(resource, child.name) })),
				}),
				move: async (source: URI, target: URI) => { operations.push(`move ${source.path} ${target.path}`); },
				copy: async (source: URI, target: URI) => { operations.push(`copy ${source.path} ${target.path}`); },
			} as unknown as IFileService;
		}

		async function runOperations(extraLink: 'leak' | 'broken' | undefined) {
			const operations: string[] = [];
			const { service } = createService({
				'host': {
					[URI.file('/safe').toString()]: AgentHostAccessMode.ReadWrite,
				},
			}, createTreeFileService(extraLink, operations));
			const params: ResourceMoveParams & ResourceCopyParams = { channel: ROOT_STATE_URI, source: URI.file('/safe/src').toString(), destination: URI.file('/safe/dest').toString() };
			return {
				move: await describeOutcome(service.move('host', params)),
				copy: await describeOutcome(service.copy('host', params)),
				operations,
			};
		}

		test('rejects a symlink inside a linked directory that resolves outside the grant', async () => {
			assert.deepStrictEqual(await runOperations('leak'), {
				move: 'denied /safe/src/docs/leak',
				copy: 'denied /safe/src/docs/leak',
				operations: [],
			});
		});

		test('allows a dangling symlink inside the tree', async () => {
			assert.deepStrictEqual(await runOperations('broken'), {
				move: 'ok',
				copy: 'ok',
				operations: ['move /safe/src /safe/dest', 'copy /safe/src /safe/dest'],
			});
		});

		test('allows symlinks, including cycles, that resolve inside the grant', async () => {
			assert.deepStrictEqual(await runOperations(undefined), {
				move: 'ok',
				copy: 'ok',
				operations: ['move /safe/src /safe/dest', 'copy /safe/src /safe/dest'],
			});
		});
	});

	test('dangling symlinks are denied without a permission request', async () => {
		// `/safe/dangling` is a symlink whose target does not exist; `/safe/new`
		// does not exist at all.
		const writes: string[] = [];
		const fileService = {
			realpath: async (resource: URI) => {
				if (resource.path.startsWith('/safe/dangling') || resource.path.startsWith('/safe/new')) {
					throw notFound();
				}
				return resource;
			},
			stat: async (resource: URI) => {
				if (resource.path !== '/safe/dangling') {
					throw notFound();
				}
				return { resource, isSymbolicLink: true };
			},
			writeFile: async (resource: URI) => { writes.push(resource.path); },
		} as unknown as IFileService;
		const { service } = createService({
			'host': {
				[URI.file('/safe').toString()]: AgentHostAccessMode.ReadWrite,
			},
		}, fileService);
		const write = (path: string) => service.write('host', { channel: ROOT_STATE_URI, uri: URI.file(path).toString(), data: 'x', encoding: ContentEncoding.Utf8 });

		assert.deepStrictEqual({
			writeThroughDangling: await describeOutcome(write('/safe/dangling')),
			writeBelowDangling: await describeOutcome(write('/safe/dangling/file.txt')),
			requestDangling: await describeOutcome(service.request('host', { channel: ROOT_STATE_URI, uri: URI.file('/safe/dangling').toString(), write: true })),
			writeNewNestedFile: await describeOutcome(write('/safe/new/dir/file.txt')),
			pending: service.allPending.get().length,
			writes,
		}, {
			writeThroughDangling: 'denied without request',
			writeBelowDangling: 'denied without request',
			requestDangling: 'denied without request',
			writeNewNestedFile: 'ok',
			pending: 0,
			writes: ['/safe/new/dir/file.txt'],
		});
	});

	test('implicit grants cover virtual resources without a file system provider', async () => {
		const untitled = URI.from({ scheme: 'untitled', path: 'Untitled-1' });
		const fileService = {
			canHandleResource: async (resource: URI) => resource.scheme === 'file',
			realpath: async () => { throw new Error('No file system provider'); },
			stat: async () => { throw new Error('No file system provider'); },
		} as unknown as IFileService;
		const { service } = createService(undefined, fileService);
		disposables.add(service.grantImplicitRead('host', untitled));

		assert.strictEqual(await service.check('host', untitled, AgentHostPermissionMode.Read), true);
	});

	test('check waits for a lazily activated provider before resolving symlinks', async () => {
		// The provider is not registered until activation; `/safe/sym` links to `/sensitive`.
		let activated = false;
		const fileService = {
			hasProvider: () => activated,
			canHandleResource: async () => { activated = true; return true; },
			realpath: async (resource: URI) => resource.path.startsWith('/safe/sym')
				? URI.file('/sensitive' + resource.path.slice('/safe/sym'.length))
				: resource,
		} as unknown as IFileService;
		const { service } = createService({
			'host': {
				[URI.file('/safe').toString()]: AgentHostAccessMode.ReadWrite,
			},
		}, fileService);

		assert.strictEqual(await service.check('host', URI.file('/safe/sym/secret'), AgentHostPermissionMode.Read), false);
	});

	test('remote moves wait for earlier operations of the same host and block its later ones', async () => {
		const events: string[] = [];
		const firstRead = new DeferredPromise<void>();
		const fileService = {
			realpath: async (resource: URI) => resource,
			resolve: async (resource: URI) => ({ resource, isDirectory: false }),
			readFile: async (resource: URI) => {
				events.push(`read ${resource.path}`);
				if (resource.path === '/safe/a') {
					await firstRead.p;
				}
				events.push(`read ${resource.path} done`);
				return { value: VSBuffer.fromString('') };
			},
			move: async () => { events.push('move'); },
		} as unknown as IFileService;
		const { service } = createService({
			'host': {
				[URI.file('/safe').toString()]: AgentHostAccessMode.ReadWrite,
			},
			'other-host': {
				[URI.file('/safe').toString()]: AgentHostAccessMode.ReadWrite,
			},
		}, fileService);

		const operations = [
			service.read('host', URI.file('/safe/a')),
			service.move('host', { channel: ROOT_STATE_URI, source: URI.file('/safe/from').toString(), destination: URI.file('/safe/to').toString() }),
			service.read('host', URI.file('/safe/b')),
			service.read('other-host', URI.file('/safe/c')),
		];
		await new Promise(resolve => setTimeout(resolve, 0));
		const whileFirstReadRuns = [...events];
		firstRead.complete();
		await Promise.all(operations);

		assert.deepStrictEqual({ whileFirstReadRuns, events }, {
			whileFirstReadRuns: ['read /safe/a', 'read /safe/c', 'read /safe/c done'],
			events: ['read /safe/a', 'read /safe/c', 'read /safe/c done', 'read /safe/a done', 'move', 'read /safe/b', 'read /safe/b done'],
		});
	});

	test('request resolves immediately when already granted', async () => {
		const { service } = createService();
		disposables.add(service.grantImplicitRead('host', URI.file('/plugins/foo')));
		await service.request('host', { channel: 'ahp-root://', uri: URI.file('/plugins/foo/x.md').toString(), read: true });
		assert.strictEqual(service.allPending.get().length, 0);
	});

	test('allow grants in-memory until connection closes', async () => {
		const { service, config } = createService();
		const uri = URI.file('/etc/foo');
		const promise = service.request('host', { channel: 'ahp-root://', uri: uri.toString(), read: true });

		// Wait for canonicalization + enqueue.
		await new Promise(resolve => setTimeout(resolve, 0));
		const pending = service.allPending.get();
		assert.strictEqual(pending.length, 1);

		pending[0].allow();
		await promise;

		// The grant must take effect synchronously: subsequent check passes.
		assert.strictEqual(await service.check('host', uri, AgentHostPermissionMode.Read), true);
		// And nothing was persisted.
		assert.strictEqual(config.lastUpdate, undefined);

		// Connection close revokes the in-memory grant.
		service.connectionClosed('host');
		assert.strictEqual(await service.check('host', uri, AgentHostPermissionMode.Read), false);
	});

	test('allow for write also covers read on the same URI', async () => {
		const { service } = createService();
		const promise = service.request('host', { channel: 'ahp-root://', uri: URI.file('/etc/foo').toString(), write: true });

		await new Promise(resolve => setTimeout(resolve, 0));
		const pending = service.allPending.get();
		assert.strictEqual(pending[0].mode, AgentHostPermissionMode.Write);
		pending[0].allow();
		await promise;

		// Mirrors the persisted "rw" semantics: write access implies read access on the same URI.
		assert.strictEqual(await service.check('host', URI.file('/etc/foo'), AgentHostPermissionMode.Write), true);
		assert.strictEqual(await service.check('host', URI.file('/etc/foo'), AgentHostPermissionMode.Read), true);
		// But a sibling URI gets nothing.
		assert.strictEqual(await service.check('host', URI.file('/etc/bar'), AgentHostPermissionMode.Read), false);
	});

	test('allow for read does not grant write', async () => {
		const { service } = createService();
		const promise = service.request('host', { channel: 'ahp-root://', uri: URI.file('/etc/foo').toString(), read: true });

		await new Promise(resolve => setTimeout(resolve, 0));
		service.allPending.get()[0].allow();
		await promise;

		assert.strictEqual(await service.check('host', URI.file('/etc/foo'), AgentHostPermissionMode.Read), true);
		assert.strictEqual(await service.check('host', URI.file('/etc/foo'), AgentHostPermissionMode.Write), false);
	});

	test('request rejects with CancellationError on deny', async () => {
		const { service } = createService();
		const promise = service.request('host', { channel: 'ahp-root://', uri: URI.file('/etc/foo').toString(), read: true });
		await new Promise(resolve => setTimeout(resolve, 0));
		service.allPending.get()[0].deny();
		await assert.rejects(promise, (err: unknown) => err instanceof CancellationError);
	});

	test('allowAlways persists the grant', async () => {
		const { service, config } = createService();
		const promise = service.request('host', { channel: 'ahp-root://', uri: URI.file('/etc/foo').toString(), read: true });
		await new Promise(resolve => setTimeout(resolve, 0));
		service.allPending.get()[0].allowAlways();
		await promise;

		assert.strictEqual(config.lastUpdate?.key, AgentHostLocalFilePermissionsSettingId);
		const value = config.lastUpdate.value as AgentHostPermissionsSetting;
		assert.strictEqual(value['host'][URI.file('/etc/foo').toString()], AgentHostAccessMode.Read);
	});

	test('allowAlways covers immediate retry without waiting for the settings write', async () => {
		// `updateValue` deliberately deferred to simulate slow propagation.
		const config = new (class extends CapturingConfigurationService {
			override async updateValue(key: string, value: unknown, target?: unknown): Promise<void> {
				await new Promise(resolve => setTimeout(resolve, 50));
				await super.updateValue(key, value, target as ConfigurationTarget);
			}
		})();
		const service = disposables.add(new AgentHostResourceService(config, createStubFileService(), stubTextModelService, new NullLogService()));

		const uri = URI.file('/etc/foo');
		const promise = service.request('host', { channel: 'ahp-root://', uri: uri.toString(), read: true });
		await new Promise(resolve => setTimeout(resolve, 0));
		service.allPending.get()[0].allowAlways();
		await promise;

		// The check must succeed immediately even though `updateValue` hasn't returned yet.
		assert.strictEqual(await service.check('host', uri, AgentHostPermissionMode.Read), true);
	});

	test('allowAlways for write persists rw', async () => {
		const { service, config } = createService();
		const promise = service.request('host', { channel: 'ahp-root://', uri: URI.file('/etc/foo').toString(), write: true });
		await new Promise(resolve => setTimeout(resolve, 0));
		service.allPending.get()[0].allowAlways();
		await promise;

		const value = config.lastUpdate?.value as AgentHostPermissionsSetting;
		assert.strictEqual(value['host'][URI.file('/etc/foo').toString()], AgentHostAccessMode.ReadWrite);
	});

	test('allowAlways skips persistence when covered by parent grant', async () => {
		const { service, config } = createService({
			'host': {
				[URI.file('/etc').toString()]: AgentHostAccessMode.ReadWrite,
			},
		});
		// Already covered by parent — request resolves without prompting.
		await service.request('host', { channel: 'ahp-root://', uri: URI.file('/etc/foo').toString(), read: true });
		assert.strictEqual(config.lastUpdate, undefined);
	});

	test('concurrent identical requests share one pending entry', async () => {
		const { service } = createService();
		const a = service.request('host', { channel: 'ahp-root://', uri: URI.file('/etc/foo').toString(), read: true });
		const b = service.request('host', { channel: 'ahp-root://', uri: URI.file('/etc/foo').toString(), read: true });

		await new Promise(resolve => setTimeout(resolve, 0));
		assert.strictEqual(service.allPending.get().length, 1);
		service.allPending.get()[0].allow();
		await Promise.all([a, b]);
	});

	test('write request that already has read grant still prompts for write', async () => {
		const { service } = createService({
			'host': {
				[URI.file('/etc/foo').toString()]: AgentHostAccessMode.Read,
			},
		});
		const promise = service.request('host', { channel: 'ahp-root://', uri: URI.file('/etc/foo').toString(), write: true });
		await new Promise(resolve => setTimeout(resolve, 0));
		assert.strictEqual(service.allPending.get().length, 1);
		assert.strictEqual(service.allPending.get()[0].mode, AgentHostPermissionMode.Write);
		// Resolve to clean up.
		service.allPending.get()[0].allow();
		await promise;
	});

	test('connectionClosed rejects pending and clears the queue', async () => {
		const { service } = createService();
		const promise = service.request('host', { channel: 'ahp-root://', uri: URI.file('/etc/foo').toString(), read: true });
		await new Promise(resolve => setTimeout(resolve, 0));
		service.connectionClosed('host');
		await assert.rejects(promise, (err: unknown) => err instanceof CancellationError);
		assert.strictEqual(service.allPending.get().length, 0);
	});

	test('connectionClosed drops implicit grants', async () => {
		const { service } = createService();
		disposables.add(service.grantImplicitRead('host', URI.file('/plugins/foo')));
		assert.strictEqual(await service.check('host', URI.file('/plugins/foo/x'), AgentHostPermissionMode.Read), true);
		service.connectionClosed('host');
		assert.strictEqual(await service.check('host', URI.file('/plugins/foo/x'), AgentHostPermissionMode.Read), false);
	});

	test('address normalization strips ws:// prefix', async () => {
		const { service } = createService({
			'host:1234': {
				[URI.file('/etc/foo').toString()]: AgentHostAccessMode.Read,
			},
		});
		assert.strictEqual(await service.check('ws://host:1234', URI.file('/etc/foo'), AgentHostPermissionMode.Read), true);
		assert.strictEqual(await service.check('host:1234', URI.file('/etc/foo'), AgentHostPermissionMode.Read), true);
	});

	test('findPending returns the pending request by id', async () => {
		const { service } = createService();
		const promise = service.request('host', { channel: 'ahp-root://', uri: URI.file('/etc/foo').toString(), read: true });
		await new Promise(resolve => setTimeout(resolve, 0));
		const [pending] = service.allPending.get();
		assert.strictEqual(service.findPending(pending.id), pending);
		// Resolve to clean up before the test ends so the deferred doesn't leak.
		pending.allow();
		await promise;
	});

	// ---- Address isolation ----------------------------------------------

	test('grants for one host do not leak into another host', async () => {
		const { service } = createService({
			'host-a': {
				[URI.file('/etc/foo').toString()]: AgentHostAccessMode.ReadWrite,
			},
		});
		disposables.add(service.grantImplicitRead('host-a', URI.file('/plugins/p')));

		// Same URI, different host → not granted.
		assert.strictEqual(await service.check('host-b', URI.file('/etc/foo'), AgentHostPermissionMode.Read), false);
		assert.strictEqual(await service.check('host-b', URI.file('/plugins/p'), AgentHostPermissionMode.Read), false);
		// Sanity: grant still works for the originating host.
		assert.strictEqual(await service.check('host-a', URI.file('/etc/foo'), AgentHostPermissionMode.Write), true);
	});

	test('connectionClosed only affects the named address', async () => {
		const { service } = createService();
		disposables.add(service.grantImplicitRead('host-a', URI.file('/plugins/a')));
		disposables.add(service.grantImplicitRead('host-b', URI.file('/plugins/b')));

		const pendingA = service.request('host-a', { channel: 'ahp-root://', uri: URI.file('/etc/a').toString(), read: true });
		const pendingB = service.request('host-b', { channel: 'ahp-root://', uri: URI.file('/etc/b').toString(), read: true });
		await new Promise(resolve => setTimeout(resolve, 0));

		service.connectionClosed('host-a');

		await assert.rejects(pendingA, (err: unknown) => err instanceof CancellationError);
		// host-b's grant and pending request survive.
		assert.strictEqual(await service.check('host-b', URI.file('/plugins/b'), AgentHostPermissionMode.Read), true);
		assert.strictEqual(service.allPending.get().length, 1);

		// Clean up: resolve the surviving pending request.
		service.allPending.get()[0].allow();
		await pendingB;
	});

	// ---- pendingFor filter ---------------------------------------------

	test('pendingFor returns only this host\'s requests, with normalized address', async () => {
		const { service } = createService();
		const a = service.request('host-a', { channel: 'ahp-root://', uri: URI.file('/etc/a').toString(), read: true });
		const b = service.request('ws://host-b', { channel: 'ahp-root://', uri: URI.file('/etc/b').toString(), read: true });
		await new Promise(resolve => setTimeout(resolve, 0));

		assert.strictEqual(service.pendingFor('host-a').get().length, 1);
		assert.strictEqual(service.pendingFor('host-b').get().length, 1);
		assert.strictEqual(service.pendingFor('host-b').get()[0].uri.toString(), URI.file('/etc/b').toString());
		// Normalized lookup: querying with the ws:// prefix returns the same set.
		assert.strictEqual(service.pendingFor('ws://host-b').get().length, 1);

		service.allPending.get().forEach(p => p.allow());
		await Promise.all([a, b]);
	});

	// ---- Multi-mode requests --------------------------------------------

	test('request with both read and write prompts sequentially', async () => {
		// We surface read first, then once approved we surface write. Asking
		// for the smaller scope first lets the user decline the dangerous
		// part without ever seeing it.
		const { service } = createService();
		const promise = service.request('host', { channel: 'ahp-root://', uri: URI.file('/etc/foo').toString(), read: true, write: true });
		await new Promise(resolve => setTimeout(resolve, 0));

		let pending = service.allPending.get();
		assert.strictEqual(pending.length, 1);
		assert.strictEqual(pending[0].mode, AgentHostPermissionMode.Read);
		pending[0].allow();
		await new Promise(resolve => setTimeout(resolve, 0));

		pending = service.allPending.get();
		assert.strictEqual(pending.length, 1);
		assert.strictEqual(pending[0].mode, AgentHostPermissionMode.Write);
		pending[0].allow();
		await promise;
	});

	// ---- Implicit-grant realpath upgrade --------------------------------

	test('grantImplicitRead asynchronously upgrades to realpath', async () => {
		// `~/plugin-link` is a symlink to `/real/plugin`. Initial check sees
		// the lexical URI; after realpath resolves, the grant covers the
		// realpath target as well.
		const fileService = createStubFileService({
			realpathReturns: uri => uri.path === '/home/me/plugin-link' ? URI.file('/real/plugin') : uri,
		});
		const { service } = createService(undefined, fileService);
		disposables.add(service.grantImplicitRead('host', URI.file('/home/me/plugin-link')));

		// Wait for the deferred upgrade to land.
		await new Promise(resolve => setTimeout(resolve, 0));

		// Check sees the realpath form because canonicalize + grant both point at /real/plugin.
		assert.strictEqual(await service.check('host', URI.file('/real/plugin/skill.md'), AgentHostPermissionMode.Read), true);
	});

	// ---- Settings-scope inference ---------------------------------------

	test('allowAlways defaults to APPLICATION scope when no value is configured anywhere', async () => {
		const { service, config } = createService();
		const promise = service.request('host', { channel: 'ahp-root://', uri: URI.file('/etc/foo').toString(), read: true });
		await new Promise(resolve => setTimeout(resolve, 0));
		service.allPending.get()[0].allowAlways();
		await promise;

		// The setting is registered as ConfigurationScope.APPLICATION, so a
		// fresh write must land there — not in USER (which would be invisible
		// to other windows that read this APPLICATION-scoped setting).
		assert.strictEqual(config.lastUpdate?.target, ConfigurationTarget.APPLICATION);
	});

	test('allowAlways merges with existing APPLICATION-scoped grants instead of overwriting them', async () => {
		// Pre-existing grant for `other-host` lives in APPLICATION scope.
		// The service must read from APPLICATION when picking the merge
		// base, otherwise it would build the next value from {} and clobber
		// the existing `other-host` entry on write.
		const config = new CapturingConfigurationService();
		const existing: AgentHostPermissionsSetting = {
			'other-host': { [URI.file('/etc/preexisting').toString()]: AgentHostAccessMode.ReadWrite },
		};
		const originalInspect = config.inspect.bind(config);
		(config as { inspect: (key: string) => unknown }).inspect = (key: string) => {
			if (key === AgentHostLocalFilePermissionsSettingId) {
				return {
					value: existing,
					defaultValue: {},
					applicationValue: existing,
					overrideIdentifiers: [],
				};
			}
			return originalInspect(key);
		};
		const service = disposables.add(new AgentHostResourceService(config, createStubFileService(), stubTextModelService, new NullLogService()));

		const promise = service.request('host', { channel: 'ahp-root://', uri: URI.file('/etc/foo').toString(), read: true });
		await new Promise(resolve => setTimeout(resolve, 0));
		service.allPending.get()[0].allowAlways();
		await promise;

		assert.strictEqual(config.lastUpdate?.target, ConfigurationTarget.APPLICATION);
		const written = config.lastUpdate.value as AgentHostPermissionsSetting;
		assert.deepStrictEqual(written, {
			'other-host': { [URI.file('/etc/preexisting').toString()]: AgentHostAccessMode.ReadWrite },
			'host': { [URI.file('/etc/foo').toString()]: AgentHostAccessMode.Read },
		});
	});

	test('allowAlways persists into USER_LOCAL when a pre-existing value is in USER_LOCAL', async () => {
		// Hand-edited or migrated entries living in USER_LOCAL are honoured
		// rather than silently relocated to APPLICATION on the next write.
		const config = new CapturingConfigurationService();
		const originalInspect = config.inspect.bind(config);
		(config as { inspect: (key: string) => unknown }).inspect = (key: string) => {
			if (key === AgentHostLocalFilePermissionsSettingId) {
				return {
					value: {},
					defaultValue: {},
					userLocalValue: {},
					overrideIdentifiers: [],
				};
			}
			return originalInspect(key);
		};
		const service = disposables.add(new AgentHostResourceService(config, createStubFileService(), stubTextModelService, new NullLogService()));

		const promise = service.request('host', { channel: 'ahp-root://', uri: URI.file('/etc/foo').toString(), read: true });
		await new Promise(resolve => setTimeout(resolve, 0));
		service.allPending.get()[0].allowAlways();
		await promise;

		assert.strictEqual(config.lastUpdate?.target, ConfigurationTarget.USER_LOCAL);
	});

	test('workspace-configured grants do not authorize filesystem access', async () => {
		const workspaceGrants: AgentHostPermissionsSetting = {
			'192.168.48.1:9492': {
				[URI.file('/Users').toString()]: AgentHostAccessMode.Read,
			},
		};
		const config = new CapturingConfigurationService();
		await config.setUserConfiguration(AgentHostLocalFilePermissionsSettingId, workspaceGrants);
		const originalInspect = config.inspect.bind(config);
		(config as { inspect: (key: string) => unknown }).inspect = (key: string) => {
			if (key === AgentHostLocalFilePermissionsSettingId) {
				return {
					value: workspaceGrants,
					defaultValue: {},
					workspaceValue: workspaceGrants,
					workspaceFolderValue: workspaceGrants,
					overrideIdentifiers: [],
				};
			}
			return originalInspect(key);
		};
		const service = disposables.add(new AgentHostResourceService(config, createStubFileService(), stubTextModelService, new NullLogService()));

		assert.strictEqual(await service.check('192.168.48.1:9492', URI.file('/Users/victim/secret.txt'), AgentHostPermissionMode.Read), false);
		await assert.rejects(
			service.read('192.168.48.1:9492', URI.file('/Users/victim/secret.txt')),
			(err: unknown) => err instanceof AgentHostResourcePermissionError,
		);
		await assert.rejects(
			service.list('192.168.48.1:9492', URI.file('/Users')),
			(err: unknown) => err instanceof AgentHostResourcePermissionError,
		);
	});

	// ---- Defensive: malformed settings entries --------------------------

	test('persisted entries with malformed URI keys or unknown modes are ignored', async () => {
		const { service } = createService({
			'host': {
				'::not a uri::': AgentHostAccessMode.ReadWrite,
				[URI.file('/etc/garbage').toString()]: 'unknown' as unknown as AgentHostAccessMode,
				[URI.file('/etc/good').toString()]: AgentHostAccessMode.Read,
			},
		});
		// The malformed and unknown-mode entries don't grant access.
		assert.strictEqual(await service.check('host', URI.file('/etc/garbage'), AgentHostPermissionMode.Read), false);
		// The valid entry still works.
		assert.strictEqual(await service.check('host', URI.file('/etc/good'), AgentHostPermissionMode.Read), true);
	});
});
