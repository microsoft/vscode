/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../../base/common/async.js';
import { CancellationError } from '../../../../../../base/common/errors.js';
import { CancellationTokenSource } from '../../../../../../base/common/cancellation.js';
import { isWindows } from '../../../../../../base/common/platform.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { URI } from '../../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { IEnvironmentService } from '../../../../../../platform/environment/common/environment.js';
import { IFileService, IFileStatWithMetadata } from '../../../../../../platform/files/common/files.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../../platform/notification/common/notification.js';
import { IProgressService } from '../../../../../../platform/progress/common/progress.js';
import { IStorageService, InMemoryStorageService, StorageScope, StorageTarget } from '../../../../../../platform/storage/common/storage.js';
import { IUserDataProfileService } from '../../../../../services/userDataProfile/common/userDataProfile.js';
import { AgentPluginRepositoryService } from '../../../browser/agentPluginRepositoryService.js';
import { IMarketplacePlugin, IPluginSourceDescriptor, MarketplaceType, parseMarketplaceReference, PluginSourceKind } from '../../../common/plugins/pluginMarketplaceService.js';
import { IPluginGitService } from '../../../common/plugins/pluginGitService.js';
import { ChatConfiguration } from '../../../common/constants.js';
import { parseMarketplaceReferences, readConfiguredMarketplaces } from '../../../common/plugins/marketplaceReference.js';

suite('AgentPluginRepositoryService', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function stubPluginGit(overrides?: Partial<IPluginGitService>): IPluginGitService {
		return {
			_serviceBrand: undefined,
			cloneRepository: async () => { },
			pull: async () => false,
			checkout: async () => { },
			checkoutCommit: async () => { },
			revParse: async () => '',
			fetch: async () => { },
			fetchRepository: async () => { },
			revListCount: async () => 0,
			...overrides,
		} as IPluginGitService;
	}

	function createPlugin(marketplace: string, source: string): IMarketplacePlugin {
		const marketplaceReference = parseMarketplaceReference(marketplace);
		assert.ok(marketplaceReference);
		if (!marketplaceReference) {
			throw new Error('Expected marketplace reference to parse.');
		}

		return {
			name: 'test-plugin',
			description: '',
			version: '',
			source,
			sourceDescriptor: { kind: PluginSourceKind.RelativePath, path: source },
			marketplace: marketplaceReference.displayLabel,
			marketplaceReference,
			marketplaceType: MarketplaceType.Copilot,
		};
	}

	function directoryStat(resource: URI, children: IFileStatWithMetadata[] = []): IFileStatWithMetadata {
		return {
			resource,
			name: resource.path.split('/').pop() ?? '',
			isFile: false,
			isDirectory: true,
			isSymbolicLink: false,
			mtime: 0,
			ctime: 0,
			etag: '',
			size: 0,
			readonly: false,
			locked: false,
			executable: false,
			children,
		};
	}

	function createService(
		onExists?: (resource: URI) => Promise<boolean>,
		onExecuteCommand?: (id: string, ...args: unknown[]) => void,
		pluginGitStub?: Partial<IPluginGitService>,
		fileServiceStub?: Partial<IFileService>,
		storageService?: IStorageService,
		logService?: ILogService,
	): AgentPluginRepositoryService {
		const instantiationService = store.add(new TestInstantiationService());

		const fileService = {
			exists: async (resource: URI) => onExists ? onExists(resource) : true,
			createFolder: async (resource: URI) => directoryStat(resource),
			resolve: async (resource: URI) => directoryStat(resource),
			...fileServiceStub,
		} as unknown as IFileService;

		const progressService = {
			withProgress: async (_options: unknown, callback: (...args: unknown[]) => Promise<unknown>) => callback(),
		} as unknown as IProgressService;

		instantiationService.stub(ICommandService, {
			executeCommand: async (id: string, ...args: unknown[]) => {
				onExecuteCommand?.(id, ...args);
				return undefined;
			},
		} as unknown as ICommandService);
		instantiationService.stub(IEnvironmentService, { cacheHome: URI.file('/cache') } as unknown as IEnvironmentService);
		instantiationService.stub(IUserDataProfileService, { currentProfile: { agentPluginsHome: URI.file('/cache/agentPlugins') } } as unknown as IUserDataProfileService);
		instantiationService.stub(IFileService, fileService);
		instantiationService.stub(ILogService, logService ?? new NullLogService());
		instantiationService.stub(INotificationService, { notify: () => undefined } as unknown as INotificationService);
		instantiationService.stub(IPluginGitService, stubPluginGit({
			...pluginGitStub,
		}));
		instantiationService.stub(IProgressService, progressService);
		instantiationService.stub(IStorageService, storageService ?? store.add(new InMemoryStorageService()));

		return instantiationService.createInstance(AgentPluginRepositoryService);
	}

	for (const [name, cacheSegments] of [
		['outside cache', ['host', 'a', '..', '..', '..', '..', 'outside']],
		['cache root', ['host', '..']],
		['empty cache path', []],
	] as const) {
		test(`rejects marketplace cache destination ${name} before filesystem access`, async () => {
			const operations: string[] = [];
			const service = createService(async () => {
				operations.push('exists');
				return false;
			}, undefined, {
				cloneRepository: async () => { operations.push('clone'); },
			}, {
				createFolder: async resource => { operations.push('createFolder'); return directoryStat(resource); },
			});
			const reference = { ...createPlugin('microsoft/vscode', '').marketplaceReference, cacheSegments };
			await assert.rejects(service.ensureRepository(reference), /Invalid plugin cache path/);
			assert.deepStrictEqual(operations, []);
		});
	}

	for (const [name, cacheSegments] of [
		['repository segments', ['host', '..', '..', '..', 'ref_main']],
		['revision segment', ['host', '..']],
	] as const) {
		test(`rejects ref-specific marketplace cache traversal in ${name}`, async () => {
			const operations: string[] = [];
			const service = createService(async () => {
				operations.push('exists');
				return false;
			}, undefined, {
				cloneRepository: async () => { operations.push('clone'); },
			}, {
				createFolder: async resource => { operations.push('createFolder'); return directoryStat(resource); },
			});
			const reference = { ...createPlugin('microsoft/vscode#main', '').marketplaceReference, cacheSegments };
			await assert.rejects(service.ensureRepository(reference), /Invalid plugin cache path/);
			assert.deepStrictEqual(operations, []);
		});
	}

	for (const [name, path] of [
		['outside cache', '/outside'],
		['cache root', '/cache/agentPlugins'],
		['unnormalized escape', '/cache/agentPlugins/host/../../outside'],
		['cache root with trailing separator', '/cache/agentPlugins/'],
		['cache root after normalization', '/cache/agentPlugins/host/../'],
		...(isWindows ? [
			['Windows parent alias', '/cache/agentPlugins/host/.. /repo'],
			['Windows reserved name', '/cache/agentPlugins/host/NUL/repo'],
		] : []),
	]) {
		test(`recovers from indexed marketplace destination ${name} without accessing it`, async () => {
			const storage = store.add(new InMemoryStorageService());
			storage.store('chat.plugins.marketplaces.index.v1', JSON.stringify({
				'github:microsoft/vscode': { repositoryUri: URI.file(path) },
			}), StorageScope.APPLICATION, StorageTarget.MACHINE);
			const warnings: (string | Error)[] = [];
			const logService = store.add(new class extends NullLogService {
				override warn(message: string | Error): void { warnings.push(message); }
			}());
			const operations: { operation: string; path: string }[] = [];
			const service = createService(async resource => {
				operations.push({ operation: 'exists', path: resource.path });
				return false;
			}, undefined, {
				cloneRepository: async (_url, directory) => { operations.push({ operation: 'clone', path: directory.path }); },
			}, {
				createFolder: async directory => { operations.push({ operation: 'createFolder', path: directory.path }); return directoryStat(directory); },
			}, storage, logService);
			const reference = createPlugin('microsoft/vscode', '').marketplaceReference;
			const result = service.ensureRepository(reference);
			await assert.doesNotReject(result);
			const directory = await result;
			const expected = '/cache/agentPlugins/github.com/microsoft/vscode';
			const restarted = createService(undefined, undefined, undefined, undefined, storage);
			assert.deepStrictEqual({
				directory: directory.path,
				operations,
				restoredDirectory: restarted.getRepositoryUri(reference).path,
				warnings: warnings.length,
			}, {
				directory: expected,
				operations: [
					{ operation: 'exists', path: expected },
					{ operation: 'createFolder', path: '/cache/agentPlugins/github.com/microsoft' },
					{ operation: 'clone', path: expected },
				],
				restoredDirectory: expected,
				warnings: 1,
			});
		});
	}

	test('uses structural URI components for indexed marketplace filesystem paths', async () => {
		const expected = URI.file('/cache/agentPlugins/github.com/microsoft/vscode');
		const storage = store.add(new InMemoryStorageService());
		storage.store('chat.plugins.marketplaces.index.v1', JSON.stringify({
			'github:microsoft/vscode': {
				repositoryUri: { ...expected.toJSON(), fsPath: URI.file('/outside').fsPath, _sep: isWindows ? 1 : undefined },
			},
		}), StorageScope.APPLICATION, StorageTarget.MACHINE);
		const filesystemPaths: string[] = [];
		const service = createService(async resource => {
			filesystemPaths.push(resource.fsPath);
			return false;
		}, undefined, {
			cloneRepository: async (_url, directory) => { filesystemPaths.push(directory.fsPath); },
		}, undefined, storage);
		const directory = await service.ensureRepository(createPlugin('microsoft/vscode', '').marketplaceReference);
		assert.deepStrictEqual({ directory: directory.fsPath, filesystemPaths }, {
			directory: expected.fsPath,
			filesystemPaths: [expected.fsPath, expected.fsPath],
		});
	});

	const unsafeSources: { name: string; descriptor: IPluginSourceDescriptor }[] = [
		{ name: 'Git URL escape', descriptor: { kind: PluginSourceKind.GitUrl, url: 'http://example.com/a/../../../../outside' } },
		{ name: 'encoded Git URL escape', descriptor: { kind: PluginSourceKind.GitUrl, url: 'http://example.com/a/%2e%2e/%2e%2e/%2e%2e/%2e%2e/outside' } },
		{ name: 'Git URL dot segment inside cache', descriptor: { kind: PluginSourceKind.GitUrl, url: 'http://example.com/team/../other.git' } },
		{ name: 'Git URL suffix', descriptor: { kind: PluginSourceKind.GitUrl, url: 'http://example.com/...git' } },
		{ name: 'GitHub cache root', descriptor: { kind: PluginSourceKind.GitHub, repo: '../..' } },
		{ name: 'backslash Git URL', descriptor: { kind: PluginSourceKind.GitUrl, url: String.raw`https://example.com/a\..\b.git` } },
		{ name: 'encoded backslash Git URL', descriptor: { kind: PluginSourceKind.GitUrl, url: 'https://example.com/a%5c..%5cb.git' } },
	];
	for (const { name, descriptor } of unsafeSources) {
		test(`rejects plugin source cache traversal: ${name}`, async () => {
			const operations: string[] = [];
			const service = createService(async () => {
				operations.push('exists');
				return false;
			}, undefined, {
				cloneRepository: async () => { operations.push('clone'); },
			}, {
				createFolder: async resource => { operations.push('createFolder'); return directoryStat(resource); },
			});
			const plugin = { ...createPlugin('microsoft/vscode', ''), sourceDescriptor: descriptor };
			await assert.rejects(service.ensurePluginSource(plugin), /Invalid plugin cache path/);
			assert.deepStrictEqual(operations, []);
		});
	}

	test('uses cacheSegments path for GitHub shorthand plugin references', () => {
		const service = createService();
		const plugin = createPlugin('microsoft/vscode', 'plugins/myPlugin');
		const uri = service.getRepositoryUri(plugin.marketplaceReference, plugin.marketplaceType);

		assert.strictEqual(uri.path, '/cache/agentPlugins/github.com/microsoft/vscode');
	});

	test('uses ref-specific cache path for GitHub shorthand plugin references', () => {
		const service = createService();
		const plugin = createPlugin('microsoft/vscode#marketplace', 'plugins/myPlugin');
		const uri = service.getRepositoryUri(plugin.marketplaceReference, plugin.marketplaceType);

		assert.strictEqual(uri.path, '/cache/agentPlugins/.marketplace-repositories/github.com/microsoft/vscode/ref_marketplace');
	});

	test('uses the same isolated Git cache for equivalent URL forms', () => {
		const service = createService();
		const plugin = createPlugin('https://example.com/org/repo.git', 'plugins/myPlugin');
		const uri = service.getRepositoryUri(plugin.marketplaceReference, plugin.marketplaceType);

		assert.deepStrictEqual({
			isolated: /^\/cache\/agentPlugins\/\.marketplace-repositories\/git\/[0-9a-f]{40}$/.test(uri.path),
			equivalent: service.getRepositoryUri(createPlugin('https://EXAMPLE.COM/org/repo', '').marketplaceReference).path,
		}, { isolated: true, equivalent: uri.path });
	});

	for (const prefix of ['https://example.com/', 'ssh://git@example.com/', 'git@example.com:']) {
		for (const ref of ['', '#Main']) {
			test(`keeps configured Git case variants isolated on a case-insensitive filesystem: ${prefix}${ref}`, async () => {
				const urls = [`${prefix}team/catalog.git${ref}`, `${prefix}Team/Catalog.git${ref}`, `${prefix}Team/Catalog.GIT${ref}`];
				const config = new TestConfigurationService({
					[ChatConfiguration.PluginMarketplaces]: [urls[0], urls[2]],
					[ChatConfiguration.ExtraMarketplaces]: { managed: urls[1] },
				});
				const references = parseMarketplaceReferences(readConfiguredMarketplaces(config).effectiveValues);
				const storage = store.add(new InMemoryStorageService());
				const repositories = new Map<string, string>();
				const clones: string[] = [];
				const service = createService(async resource => repositories.has(resource.path.replace(/\/\.git$/, '').toLowerCase()), undefined, {
					cloneRepository: async (url, directory) => {
						clones.push(url);
						repositories.set(directory.path.toLowerCase(), url);
					},
				}, undefined, storage);
				const directories = [];
				for (const reference of references) {
					directories.push(await service.ensureRepository(reference));
				}
				const restarted = createService(async resource => repositories.has(resource.path.replace(/\/\.git$/, '').toLowerCase()), undefined, {
					cloneRepository: async () => { throw new Error('Unexpected reclone'); },
				}, undefined, storage);
				const restored = [];
				for (const reference of references) {
					restored.push((await restarted.ensureRepository(reference)).path);
				}
				assert.deepStrictEqual({
					clones,
					contents: directories.map(directory => repositories.get(directory.path.toLowerCase())),
					restored,
				}, {
					clones: references.map(reference => reference.cloneUrl),
					contents: references.map(reference => reference.cloneUrl),
					restored: directories.map(directory => directory.path),
				});
			});
		}
	}

	test('does not reuse or delete ambiguous legacy Git caches or index entries', async () => {
		const reference = createPlugin('https://example.com/team/catalog.git', '').marketplaceReference;
		const legacyPath = '/cache/agentPlugins/example.com/Team/Catalog';
		const fallbackPath = '/cache/agentPlugins/.marketplace-repositories/example.com/team/catalog/default';
		const storage = store.add(new InMemoryStorageService());
		storage.store('chat.plugins.marketplaces.index.v1', JSON.stringify({
			[reference.canonicalId]: { repositoryUri: URI.file(legacyPath) },
		}), StorageScope.APPLICATION, StorageTarget.MACHINE);
		const accesses: string[] = [];
		const clones: string[] = [];
		const service = createService(async resource => {
			accesses.push(resource.path);
			return [legacyPath, fallbackPath].some(path => path.toLowerCase() === resource.path.toLowerCase());
		}, undefined, {
			cloneRepository: async url => { clones.push(url); },
		}, {
			del: async () => { throw new Error('Must preserve legacy caches'); },
		}, storage);
		const directory = await service.ensureRepository(reference);
		assert.deepStrictEqual({ accesses, clones }, {
			accesses: [directory.path],
			clones: [reference.cloneUrl],
		});
	});

	test('uses same cache path for equivalent GitHub shorthand and URI references', () => {
		const service = createService();
		const shorthandPlugin = createPlugin('microsoft/vscode', 'plugins/myPlugin');
		const uriPlugin = createPlugin('https://github.com/microsoft/vscode.git', 'plugins/myPlugin');

		const shorthandUri = service.getRepositoryUri(shorthandPlugin.marketplaceReference, shorthandPlugin.marketplaceType);
		const uriRefUri = service.getRepositoryUri(uriPlugin.marketplaceReference, uriPlugin.marketplaceType);

		assert.strictEqual(shorthandUri.path, '/cache/agentPlugins/github.com/microsoft/vscode');
		assert.strictEqual(uriRefUri.path, '/cache/agentPlugins/github.com/microsoft/vscode');
	});

	test('ensures plugin repositories via cacheSegments path', async () => {
		const checkedPaths: string[] = [];
		const service = createService(async resource => {
			checkedPaths.push(resource.path);
			return true;
		});
		const plugin = createPlugin('microsoft/vscode', 'plugins/myPlugin');
		const uri = await service.ensureRepository(plugin.marketplaceReference, { marketplaceType: plugin.marketplaceType });

		assert.deepStrictEqual({ checkedPaths, uri: uri.path }, {
			checkedPaths: [
				'/cache/agentPlugins/github.com/microsoft/vscode',
				'/cache/agentPlugins/github.com/microsoft/vscode/.git',
			],
			uri: '/cache/agentPlugins/github.com/microsoft/vscode',
		});
	});

	test('reclones an existing non-repository cache directory', async () => {
		const operations: string[] = [];
		const service = createService(async () => true, undefined, {
			revParse: async (repoDir, ref) => {
				operations.push(`validate:${repoDir.path}:${ref}`);
				throw new Error('not a repository');
			},
			cloneRepository: async (_cloneUrl, targetDir) => {
				operations.push(`clone:${targetDir.path}`);
			},
		}, {
			del: async (resource, options) => {
				operations.push(`delete:${resource.path}:${options?.recursive}:${options?.useTrash}`);
			},
		});
		const plugin = createPlugin('microsoft/vscode', 'plugins/myPlugin');

		const uri = await service.ensureRepository(plugin.marketplaceReference, { marketplaceType: plugin.marketplaceType });

		assert.deepStrictEqual({ operations, uri: uri.path }, {
			operations: [
				'validate:/cache/agentPlugins/github.com/microsoft/vscode:HEAD',
				'delete:/cache/agentPlugins/github.com/microsoft/vscode:false:false',
				'clone:/cache/agentPlugins/github.com/microsoft/vscode',
			],
			uri: '/cache/agentPlugins/github.com/microsoft/vscode',
		});
	});

	test('does not accept or delete an indexed nested cache that resolves an ancestor repository', async () => {
		const operations: string[] = [];
		const legacyRepositoryPath = '/cache/agentPlugins/github.com/microsoft/vscode/ref_marketplace';
		const isolatedRepositoryPath = '/cache/agentPlugins/.marketplace-repositories/github.com/microsoft/vscode/ref_marketplace';
		const storage = store.add(new InMemoryStorageService());
		storage.store('chat.plugins.marketplaces.index.v1', JSON.stringify({
			'github:microsoft/vscode#marketplace': {
				repositoryUri: URI.file(legacyRepositoryPath),
				marketplaceType: MarketplaceType.Copilot,
			},
		}), StorageScope.APPLICATION, StorageTarget.MACHINE);
		const service = createService(async resource => resource.path === legacyRepositoryPath, undefined, {
			revParse: async () => {
				operations.push('validate');
				return 'ancestor-head';
			},
			cloneRepository: async (_cloneUrl, targetDir) => {
				operations.push(`clone:${targetDir.path}`);
			},
		}, {
			del: async resource => {
				operations.push(`delete:${resource.path}`);
			},
		}, storage);
		const plugin = createPlugin('microsoft/vscode#marketplace', 'plugins/myPlugin');

		const uri = await service.ensureRepository(plugin.marketplaceReference, { marketplaceType: plugin.marketplaceType });

		assert.deepStrictEqual({ operations, uri: uri.path }, {
			operations: [`clone:${isolatedRepositoryPath}`],
			uri: isolatedRepositoryPath,
		});
	});

	test('continues to use a valid indexed legacy ref cache', async () => {
		const operations: string[] = [];
		const legacyRepositoryPath = '/cache/agentPlugins/github.com/microsoft/vscode/ref_marketplace';
		const storage = store.add(new InMemoryStorageService());
		storage.store('chat.plugins.marketplaces.index.v1', JSON.stringify({
			'github:microsoft/vscode#marketplace': {
				repositoryUri: URI.file(legacyRepositoryPath),
				marketplaceType: MarketplaceType.Copilot,
			},
		}), StorageScope.APPLICATION, StorageTarget.MACHINE);
		const service = createService(async resource => resource.path === legacyRepositoryPath || resource.path === `${legacyRepositoryPath}/.git`, undefined, {
			revParse: async repoDir => {
				operations.push(`validate:${repoDir.path}`);
				return 'head';
			},
			cloneRepository: async (_cloneUrl, targetDir) => {
				operations.push(`clone:${targetDir.path}`);
			},
		}, {
			del: async resource => {
				operations.push(`delete:${resource.path}`);
			},
		}, storage);
		const plugin = createPlugin('microsoft/vscode#marketplace', 'plugins/myPlugin');

		const uri = await service.ensureRepository(plugin.marketplaceReference, { marketplaceType: plugin.marketplaceType });

		assert.deepStrictEqual({ operations, uri: uri.path }, {
			operations: [`validate:${legacyRepositoryPath}`],
			uri: legacyRepositoryPath,
		});
	});

	test('preserves legacy ref caches when recovering an unpinned marketplace', async () => {
		const operations: string[] = [];
		const repositoryPath = '/cache/agentPlugins/github.com/microsoft/vscode';
		const legacyRefPath = `${repositoryPath}/ref_marketplace`;
		const fallbackPath = '/cache/agentPlugins/.marketplace-repositories/github.com/microsoft/vscode/default';
		const service = createService(async resource => resource.path === repositoryPath, undefined, {
			cloneRepository: async (_cloneUrl, targetDir) => {
				operations.push(`clone:${targetDir.path}`);
			},
		}, {
			del: async resource => {
				operations.push(`delete:${resource.path}`);
			},
			resolve: async resource => directoryStat(resource, [directoryStat(URI.file(legacyRefPath))]),
		});
		const plugin = createPlugin('microsoft/vscode', 'plugins/myPlugin');

		const uri = await service.ensureRepository(plugin.marketplaceReference, { marketplaceType: plugin.marketplaceType });

		assert.deepStrictEqual({ operations, uri: uri.path }, {
			operations: [`clone:${fallbackPath}`],
			uri: fallbackPath,
		});
	});

	test('falls back without recursive deletion when an empty parent changes concurrently', async () => {
		const operations: string[] = [];
		const repositoryPath = '/cache/agentPlugins/github.com/microsoft/vscode';
		const fallbackPath = '/cache/agentPlugins/.marketplace-repositories/github.com/microsoft/vscode/default';
		const service = createService(async resource => resource.path === repositoryPath, undefined, {
			cloneRepository: async (_cloneUrl, targetDir) => {
				operations.push(`clone:${targetDir.path}`);
			},
		}, {
			del: async (resource, options) => {
				operations.push(`delete:${resource.path}:${options?.recursive}`);
				throw new Error('directory is no longer empty');
			},
		});
		const plugin = createPlugin('microsoft/vscode', 'plugins/myPlugin');

		const uri = await service.ensureRepository(plugin.marketplaceReference, { marketplaceType: plugin.marketplaceType });

		assert.deepStrictEqual({ operations, uri: uri.path }, {
			operations: [
				`delete:${repositoryPath}:false`,
				`clone:${fallbackPath}`,
			],
			uri: fallbackPath,
		});
	});

	test('does not delete a symbolic-link cache directory', async () => {
		const operations: string[] = [];
		const repositoryPath = '/cache/agentPlugins/github.com/microsoft/vscode';
		const fallbackPath = '/cache/agentPlugins/.marketplace-repositories/github.com/microsoft/vscode/default';
		const service = createService(async resource => resource.path === repositoryPath, undefined, {
			cloneRepository: async (_cloneUrl, targetDir) => {
				operations.push(`clone:${targetDir.path}`);
			},
		}, {
			del: async resource => {
				operations.push(`delete:${resource.path}`);
			},
			resolve: async resource => ({ ...directoryStat(resource), isSymbolicLink: true }),
		});
		const plugin = createPlugin('microsoft/vscode', 'plugins/myPlugin');

		const uri = await service.ensureRepository(plugin.marketplaceReference, { marketplaceType: plugin.marketplaceType });

		assert.deepStrictEqual({ operations, uri: uri.path }, {
			operations: [`clone:${fallbackPath}`],
			uri: fallbackPath,
		});
	});

	test('serializes updates for plugins sharing a Git source checkout', async () => {
		let activePulls = 0;
		let maxActivePulls = 0;
		const pulled: string[] = [];
		const service = createService(undefined, undefined, {
			pull: async repoDir => {
				activePulls++;
				maxActivePulls = Math.max(maxActivePulls, activePulls);
				pulled.push(repoDir.path);
				await timeout(0);
				activePulls--;
				return true;
			},
		});
		const base = createPlugin('microsoft/marketplace', '');
		const results = await Promise.all(['first', 'second'].map(name => service.updatePluginSource({
			...base,
			name,
			sourceDescriptor: { kind: PluginSourceKind.GitHub, repo: 'owner/repo', ref: 'main', path: `plugins/${name}` },
		}, { silent: true })));

		assert.deepStrictEqual({ results, maxActivePulls, pulled }, {
			results: [true, true],
			maxActivePulls: 1,
			pulled: ['/cache/agentPlugins/github.com/owner/repo/ref_main', '/cache/agentPlugins/github.com/owner/repo/ref_main'],
		});
	});

	test('cancelling an update during a source clone skips its checkout', async () => {
		const source = store.add(new CancellationTokenSource());
		const calls: string[] = [];
		const service = createService(async () => false, undefined, {
			cloneRepository: async (_url, _directory, _ref, token) => {
				source.cancel();
				calls.push(token?.isCancellationRequested ? 'cancelled' : 'cloned');
			},
			checkout: async () => { calls.push('checkout'); },
		});
		const plugin: IMarketplacePlugin = {
			...createPlugin('microsoft/marketplace', ''),
			sourceDescriptor: { kind: PluginSourceKind.GitHub, repo: 'owner/repo', ref: 'main' },
		};
		await assert.rejects(service.ensurePluginSource(plugin, { token: source.token }), CancellationError);
		assert.deepStrictEqual(calls, ['cancelled']);
	});

	test('refreshes an existing repository without a recorded refresh timestamp', async () => {
		let pullCount = 0;
		const service = createService(async () => true, undefined, {
			pull: async () => {
				pullCount++;
				return false;
			},
		});
		const plugin = createPlugin('microsoft/vscode', 'plugins/myPlugin');

		const uri = await service.ensureRepository(plugin.marketplaceReference, { refreshIfOlderThanMs: 8 * 60 * 60 * 1000 });

		assert.deepStrictEqual({ pullCount, uri: uri.path }, { pullCount: 1, uri: '/cache/agentPlugins/github.com/microsoft/vscode' });
	});

	test('does not refresh an existing repository with a recent refresh timestamp', async () => {
		let pullCount = 0;
		const service = createService(async () => true, undefined, {
			pull: async () => {
				pullCount++;
				return false;
			},
		});
		const plugin = createPlugin('microsoft/vscode', 'plugins/myPlugin');

		await service.ensureRepository(plugin.marketplaceReference, { refreshIfOlderThanMs: 8 * 60 * 60 * 1000 });
		await service.ensureRepository(plugin.marketplaceReference, { refreshIfOlderThanMs: 8 * 60 * 60 * 1000 });

		assert.strictEqual(pullCount, 1);
	});

	test('records a refresh timestamp for a newly cloned repository', async () => {
		let repoExists = false;
		let cloneCount = 0;
		let pullCount = 0;
		const service = createService(async () => repoExists, undefined, {
			cloneRepository: async () => {
				cloneCount++;
				repoExists = true;
			},
			pull: async () => {
				pullCount++;
				return false;
			},
		});
		const plugin = createPlugin('microsoft/vscode', 'plugins/myPlugin');

		await service.ensureRepository(plugin.marketplaceReference, { refreshIfOlderThanMs: 8 * 60 * 60 * 1000 });
		await service.ensureRepository(plugin.marketplaceReference, { refreshIfOlderThanMs: 8 * 60 * 60 * 1000 });

		assert.deepStrictEqual({ cloneCount, pullCount }, { cloneCount: 1, pullCount: 0 });
	});

	test('refreshes an existing repository when refresh age is zero', async () => {
		let pullCount = 0;
		const service = createService(async () => true, undefined, {
			pull: async () => {
				pullCount++;
				return false;
			},
		});
		const plugin = createPlugin('microsoft/vscode', 'plugins/myPlugin');

		await service.ensureRepository(plugin.marketplaceReference, { refreshIfOlderThanMs: 8 * 60 * 60 * 1000 });
		await service.ensureRepository(plugin.marketplaceReference, { refreshIfOlderThanMs: 0 });

		assert.strictEqual(pullCount, 2);
	});

	test('does not refresh an existing repository without a refresh policy', async () => {
		let pullCount = 0;
		const service = createService(async () => true, undefined, {
			pull: async () => {
				pullCount++;
				return false;
			},
		});
		const plugin = createPlugin('microsoft/vscode', 'plugins/myPlugin');

		await service.ensureRepository(plugin.marketplaceReference);

		assert.strictEqual(pullCount, 0);
	});

	test('does not refresh a local file marketplace repository', async () => {
		let pullCount = 0;
		const service = createService(async () => true, undefined, {
			pull: async () => {
				pullCount++;
				return false;
			},
		});
		const plugin = createPlugin('file:///marketplace-repo', 'plugins/myPlugin');

		await service.ensureRepository(plugin.marketplaceReference, { refreshIfOlderThanMs: 0 });

		assert.strictEqual(pullCount, 0);
	});

	for (const sha of ['a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0', 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2']) {
		test(`does not refresh a repository pinned to a ${sha.length} character commit SHA`, async () => {
			let pullCount = 0;
			const service = createService(async () => true, undefined, {
				pull: async () => {
					pullCount++;
					return false;
				},
			});
			const plugin = createPlugin(`microsoft/vscode#${sha}`, 'plugins/myPlugin');

			await service.ensureRepository(plugin.marketplaceReference, { refreshIfOlderThanMs: 0 });

			assert.strictEqual(pullCount, 0);
		});
	}

	test('does not refresh again after an explicit pull already updated the repository', async () => {
		let pullCount = 0;
		const service = createService(async () => true, undefined, {
			pull: async () => {
				pullCount++;
				return false;
			},
		});
		const plugin = createPlugin('microsoft/vscode', 'plugins/myPlugin');

		// `updateAllPlugins` pulls each installed marketplace and then re-reads
		// it, which must not pull the same repository a second time.
		await service.pullRepository(plugin.marketplaceReference, { silent: true });
		await service.ensureRepository(plugin.marketplaceReference, { refreshIfOlderThanMs: 8 * 60 * 60 * 1000 });

		assert.strictEqual(pullCount, 1);
	});

	test('keeps an existing repository after a refresh failure and records the attempt', async () => {
		let pullCount = 0;
		const service = createService(async () => true, undefined, {
			pull: async () => {
				pullCount++;
				throw new Error('Network unavailable');
			},
		});
		const plugin = createPlugin('microsoft/vscode', 'plugins/myPlugin');

		const first = await service.ensureRepository(plugin.marketplaceReference, { refreshIfOlderThanMs: 8 * 60 * 60 * 1000 });
		const second = await service.ensureRepository(plugin.marketplaceReference, { refreshIfOlderThanMs: 8 * 60 * 60 * 1000 });

		assert.deepStrictEqual({ pullCount, first: first.path, second: second.path }, {
			pullCount: 1,
			first: '/cache/agentPlugins/github.com/microsoft/vscode',
			second: '/cache/agentPlugins/github.com/microsoft/vscode',
		});
	});

	test('a cancelled marketplace check cannot start queued Git operations', async () => {
		const source = store.add(new CancellationTokenSource());
		const started = new DeferredPromise<void>();
		const pending = new DeferredPromise<void>();
		const calls: string[] = [];
		const service = createService(undefined, undefined, {
			fetchRepository: async (_uri, token) => {
				calls.push('fetch');
				void started.complete();
				await pending.p;
				if (token?.isCancellationRequested) {
					calls.push('cancelled');
				}
			},
			pull: async () => { calls.push('pull'); return true; },
			revListCount: async () => { calls.push('rev-list'); return 1; },
		});
		const ref = createPlugin('microsoft/vscode', 'plugins/myPlugin').marketplaceReference;
		const active = assert.rejects(service.fetchRepository(ref, source.token), CancellationError);
		await started.p;
		const queued = assert.rejects(service.fetchRepository(ref, source.token), CancellationError);
		const pull = assert.rejects(service.pullRepository(ref, { silent: true, token: source.token }), CancellationError);
		source.cancel();
		await pending.complete();
		await Promise.all([active, queued, pull]);
		assert.deepStrictEqual(calls, ['fetch', 'cancelled']);
	});

	test('cancels a first-time clone when the caller token is cancelled', async () => {
		const cts = store.add(new CancellationTokenSource());
		let cloneCancelled = false;
		const service = createService(async () => false, undefined, {
			cloneRepository: async (_cloneUrl, _targetDir, _ref, token) => {
				// Simulate a long-running clone that the caller aborts.
				cts.cancel();
				cloneCancelled = !!token?.isCancellationRequested;
			},
		});
		const plugin = createPlugin('microsoft/vscode', 'plugins/myPlugin');

		await service.ensureRepository(plugin.marketplaceReference, { token: cts.token });

		assert.strictEqual(cloneCancelled, true);
	});

	test('does not record a cancelled refresh attempt', async () => {
		let pullCount = 0;
		const service = createService(async () => true, undefined, {
			pull: async () => {
				pullCount++;
				throw new CancellationError();
			},
		});
		const plugin = createPlugin('microsoft/vscode', 'plugins/myPlugin');

		const first = await service.ensureRepository(plugin.marketplaceReference, { refreshIfOlderThanMs: 8 * 60 * 60 * 1000 });
		const second = await service.ensureRepository(plugin.marketplaceReference, { refreshIfOlderThanMs: 8 * 60 * 60 * 1000 });

		assert.deepStrictEqual({ pullCount, first: first.path, second: second.path }, {
			pullCount: 2,
			first: '/cache/agentPlugins/github.com/microsoft/vscode',
			second: '/cache/agentPlugins/github.com/microsoft/vscode',
		});
	});

	test('passes marketplace refs through cloneRepository', async () => {
		let clonedRef: string | undefined;
		const instantiationService = store.add(new TestInstantiationService());
		instantiationService.stub(ICommandService, { executeCommand: async () => undefined } as unknown as ICommandService);
		instantiationService.stub(IEnvironmentService, { cacheHome: URI.file('/cache') } as unknown as IEnvironmentService);
		instantiationService.stub(IUserDataProfileService, { currentProfile: { agentPluginsHome: URI.file('/cache/agentPlugins') } } as unknown as IUserDataProfileService);
		instantiationService.stub(IFileService, {
			exists: async () => false,
			createFolder: async () => undefined,
		} as unknown as IFileService);
		instantiationService.stub(ILogService, new NullLogService());
		instantiationService.stub(INotificationService, { notify: () => undefined } as unknown as INotificationService);
		instantiationService.stub(IPluginGitService, stubPluginGit({
			cloneRepository: async (_cloneUrl, _targetDir, ref) => {
				clonedRef = ref;
			},
		}));
		instantiationService.stub(IProgressService, {
			withProgress: async (_options: unknown, callback: (...args: unknown[]) => Promise<unknown>) => callback(),
		} as unknown as IProgressService);
		instantiationService.stub(IStorageService, store.add(new InMemoryStorageService()));

		const service = instantiationService.createInstance(AgentPluginRepositoryService);
		const plugin = createPlugin('microsoft/vscode#marketplace', 'plugins/myPlugin');
		await service.ensureRepository(plugin.marketplaceReference, { marketplaceType: plugin.marketplaceType });

		assert.strictEqual(clonedRef, 'marketplace');
	});

	for (const sourceDescriptor of [
		{ kind: PluginSourceKind.GitHub, repo: 'owner/repo', path: 'plugins/test' },
		{ kind: PluginSourceKind.GitUrl, url: 'https://example.com/repo.git', path: 'plugins/test' },
	] satisfies IPluginSourceDescriptor[]) {
		for (const sha of [undefined, 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0']) {
			test(`clones ${sourceDescriptor.kind} sources at ${sha ? 'the pinned SHA instead of the ref' : 'the requested ref'}`, async () => {
				const calls: { operation: string; revision: string | undefined }[] = [];
				const service = createService(async () => false, undefined, {
					cloneRepository: async (_url, _directory, ref) => { calls.push({ operation: 'clone', revision: ref }); },
					checkoutCommit: async (_directory, commit) => { calls.push({ operation: 'checkoutCommit', revision: commit }); },
					checkout: async (_directory, ref) => { calls.push({ operation: 'checkout', revision: ref }); },
					revParse: async (_directory, ref) => { calls.push({ operation: 'revParse', revision: ref }); return sha?.toUpperCase() ?? ''; },
				});
				const plugin = {
					...createPlugin('microsoft/vscode', 'plugins/test'),
					sourceDescriptor: { ...sourceDescriptor, ref: 'main', sha },
				};

				const installUri = await service.ensurePluginSource(plugin);

				assert.deepStrictEqual({
					calls,
					installPath: installUri.path,
				}, {
					calls: [
						{ operation: 'clone', revision: sha ?? 'main' },
						{ operation: sha ? 'revParse' : 'checkout', revision: sha ? 'HEAD' : 'main' },
					],
					installPath: service.getPluginSourceInstallUri(plugin.sourceDescriptor).path,
				});
			});
		}

		test(`verifies ${sourceDescriptor.kind} pins when a clone reports a different commit`, async () => {
			const sha = 'a'.repeat(40);
			const calls: string[] = [];
			const service = createService(async () => false, undefined, {
				cloneRepository: async () => { calls.push('clone'); },
				revParse: async () => { calls.push('revParse'); return 'b'.repeat(40); },
				checkoutCommit: async (_directory, commit) => {
					calls.push(`checkoutCommit:${commit}`);
					throw new Error('Pinned commit resolved to a different commit');
				},
			});
			const plugin = {
				...createPlugin('microsoft/vscode', 'plugins/test'),
				sourceDescriptor: { ...sourceDescriptor, sha },
			};

			await assert.rejects(service.ensurePluginSource(plugin), /Pinned commit resolved to a different commit/);

			assert.deepStrictEqual(calls, ['clone', 'revParse', `checkoutCommit:${sha}`]);
		});

		test(`still checks out ${sourceDescriptor.kind} pins when reusing a cached repository`, async () => {
			const sha = 'a'.repeat(40);
			const calls: string[] = [];
			const service = createService(async () => true, undefined, {
				cloneRepository: async () => { calls.push('clone'); },
				revParse: async () => { calls.push('revParse'); return sha; },
				checkoutCommit: async (_directory, commit) => { calls.push(`checkoutCommit:${commit}`); },
			});
			const plugin = {
				...createPlugin('microsoft/vscode', 'plugins/test'),
				sourceDescriptor: { ...sourceDescriptor, sha },
			};

			await service.ensurePluginSource(plugin);

			assert.deepStrictEqual(calls, [`checkoutCommit:${sha}`]);
		});
	}

	test('concurrent ensureRepository calls for the same marketplace clone only once', async () => {
		let cloneCount = 0;
		const instantiationService = store.add(new TestInstantiationService());

		// Track whether the repo exists (set to true after the first clone completes)
		let repoExists = false;
		const fileService = {
			exists: async (_resource: URI) => repoExists,
			createFolder: async () => undefined,
		} as unknown as IFileService;

		const progressService = {
			withProgress: async (_options: unknown, callback: (...args: unknown[]) => Promise<unknown>) => callback(),
		} as unknown as IProgressService;

		instantiationService.stub(ICommandService, {
			executeCommand: async () => undefined,
		} as unknown as ICommandService);
		instantiationService.stub(IPluginGitService, stubPluginGit({
			cloneRepository: async () => {
				cloneCount++;
				// Simulate async clone by yielding, then mark repo as existing
				await new Promise<void>(r => setTimeout(r, 0));
				repoExists = true;
			},
		}));
		instantiationService.stub(IEnvironmentService, { cacheHome: URI.file('/cache') } as unknown as IEnvironmentService);
		instantiationService.stub(IUserDataProfileService, { currentProfile: { agentPluginsHome: URI.file('/cache/agentPlugins') } } as unknown as IUserDataProfileService);
		instantiationService.stub(IFileService, fileService);
		instantiationService.stub(ILogService, new NullLogService());
		instantiationService.stub(INotificationService, { notify: () => undefined } as unknown as INotificationService);
		instantiationService.stub(IProgressService, progressService);
		instantiationService.stub(IStorageService, store.add(new InMemoryStorageService()));

		const service = instantiationService.createInstance(AgentPluginRepositoryService);
		const plugin = createPlugin('microsoft/vscode', 'plugins/myPlugin');

		// Fire two concurrent ensureRepository calls for the same marketplace
		const [uri1, uri2] = await Promise.all([
			service.ensureRepository(plugin.marketplaceReference, { marketplaceType: plugin.marketplaceType }),
			service.ensureRepository(plugin.marketplaceReference, { marketplaceType: plugin.marketplaceType }),
		]);

		assert.strictEqual(cloneCount, 1);
		assert.strictEqual(uri1.path, '/cache/agentPlugins/github.com/microsoft/vscode');
		assert.strictEqual(uri2.path, '/cache/agentPlugins/github.com/microsoft/vscode');
	});

	test('serializes clone and recovery across refs of the same repository', async () => {
		const cloneStarted = new DeferredPromise<void>();
		const releaseClone = new DeferredPromise<void>();
		const operations: string[] = [];
		const repositoryPath = '/cache/agentPlugins/github.com/microsoft/vscode';
		const refRepositoryPath = '/cache/agentPlugins/.marketplace-repositories/github.com/microsoft/vscode/ref_marketplace';
		const service = createService(async () => false, undefined, {
			cloneRepository: async (_cloneUrl, targetDir) => {
				operations.push(`clone:start:${targetDir.path}`);
				if (targetDir.path === refRepositoryPath) {
					await cloneStarted.complete();
					await releaseClone.p;
				}
				operations.push(`clone:end:${targetDir.path}`);
			},
		});
		const refPlugin = createPlugin('microsoft/vscode#marketplace', 'plugins/myPlugin');
		const unpinnedPlugin = createPlugin('microsoft/vscode', 'plugins/myPlugin');

		const refEnsure = service.ensureRepository(refPlugin.marketplaceReference);
		await cloneStarted.p;
		const unpinnedEnsure = service.ensureRepository(unpinnedPlugin.marketplaceReference);
		await timeout(0);

		assert.deepStrictEqual(operations, [`clone:start:${refRepositoryPath}`]);

		await releaseClone.complete();
		await Promise.all([refEnsure, unpinnedEnsure]);

		assert.deepStrictEqual(operations, [
			`clone:start:${refRepositoryPath}`,
			`clone:end:${refRepositoryPath}`,
			`clone:start:${repositoryPath}`,
			`clone:end:${repositoryPath}`,
		]);
	});

	test('builds install URI from source inside repository root', () => {
		const service = createService();
		const plugin = createPlugin('microsoft/vscode', 'plugins/myPlugin');
		const uri = service.getPluginInstallUri(plugin);

		assert.strictEqual(uri.path, '/cache/agentPlugins/github.com/microsoft/vscode/plugins/myPlugin');
	});

	for (const { label, indexedPath, expectedPath } of [
		{
			label: 'uses indexed repository URI inside the current plugin home',
			indexedPath: '/cache/agentPlugins/indexed/microsoft/vscode',
			expectedPath: '/cache/agentPlugins/indexed/microsoft/vscode',
		},
		{
			label: 'ignores indexed repository URI from a previous portable install',
			indexedPath: '/previous/VSCode/data/agent-plugins/github.com/microsoft/vscode',
			expectedPath: '/cache/agentPlugins/github.com/microsoft/vscode',
		},
		{
			label: 'ignores indexed repository URI with only a matching path prefix',
			indexedPath: '/cache/agentPlugins-old/github.com/microsoft/vscode',
			expectedPath: '/cache/agentPlugins/github.com/microsoft/vscode',
		},
	]) {
		test(label, () => {
			const storage = store.add(new InMemoryStorageService());
			storage.store('chat.plugins.marketplaces.index.v1', JSON.stringify({
				'github:microsoft/vscode': {
					repositoryUri: URI.file(indexedPath),
					marketplaceType: MarketplaceType.Copilot,
				},
			}), StorageScope.APPLICATION, StorageTarget.MACHINE);

			const instantiationService = store.add(new TestInstantiationService());
			instantiationService.stub(ICommandService, { executeCommand: async () => undefined } as unknown as ICommandService);
			instantiationService.stub(IPluginGitService, stubPluginGit());
			instantiationService.stub(IEnvironmentService, { cacheHome: URI.file('/cache') } as unknown as IEnvironmentService);
			instantiationService.stub(IUserDataProfileService, { currentProfile: { agentPluginsHome: URI.file('/cache/agentPlugins') } } as unknown as IUserDataProfileService);
			instantiationService.stub(IFileService, { exists: async () => true } as unknown as IFileService);
			instantiationService.stub(ILogService, new NullLogService());
			instantiationService.stub(INotificationService, { notify: () => undefined } as unknown as INotificationService);
			instantiationService.stub(IProgressService, { withProgress: async (_options: unknown, callback: (...args: unknown[]) => Promise<unknown>) => callback() } as unknown as IProgressService);
			instantiationService.stub(IStorageService, storage);

			const service = instantiationService.createInstance(AgentPluginRepositoryService);
			const plugin = createPlugin('microsoft/vscode', 'plugins/myPlugin');

			assert.deepStrictEqual({
				repository: service.getRepositoryUri(plugin.marketplaceReference, plugin.marketplaceType).path,
				plugin: service.getPluginInstallUri(plugin).path,
			}, {
				repository: expectedPath,
				plugin: expectedPath + '/plugins/myPlugin',
			});
		});
	}

	test('does not delete an invalid indexed repository outside the cache root', async () => {
		const operations: string[] = [];
		const indexedPath = '/Users/test/Documents/not-a-cache';
		const repositoryPath = '/cache/agentPlugins/github.com/microsoft/vscode';
		const storage = store.add(new InMemoryStorageService());
		storage.store('chat.plugins.marketplaces.index.v1', JSON.stringify({
			'github:microsoft/vscode': {
				repositoryUri: URI.file(indexedPath),
				marketplaceType: MarketplaceType.Copilot,
			},
		}), StorageScope.APPLICATION, StorageTarget.MACHINE);
		const service = createService(async resource => {
			operations.push(`exists:${resource.path}`);
			return resource.path === indexedPath;
		}, undefined, {
			cloneRepository: async (_cloneUrl, targetDir) => {
				operations.push(`clone:${targetDir.path}`);
			},
		}, {
			del: async resource => {
				operations.push(`delete:${resource.path}`);
			},
		}, storage);
		const plugin = createPlugin('microsoft/vscode', 'plugins/myPlugin');

		const uri = await service.ensureRepository(plugin.marketplaceReference, { marketplaceType: plugin.marketplaceType });

		assert.deepStrictEqual({ operations, uri: uri.path }, {
			operations: [
				`exists:${repositoryPath}`,
				`clone:${repositoryPath}`,
			],
			uri: repositoryPath,
		});
	});

	test('does not mutate caches for an already cancelled ensure', async () => {
		const operations: string[] = [];
		const cancellation = store.add(new CancellationTokenSource());
		cancellation.cancel();
		const service = createService(async resource => {
			operations.push(`exists:${resource.path}`);
			return true;
		}, undefined, {
			cloneRepository: async (_cloneUrl, targetDir) => {
				operations.push(`clone:${targetDir.path}`);
			},
		}, {
			del: async resource => {
				operations.push(`delete:${resource.path}`);
			},
		});
		const plugin = createPlugin('microsoft/vscode', 'plugins/myPlugin');

		await assert.rejects(
			service.ensureRepository(plugin.marketplaceReference, { token: cancellation.token }),
			error => error instanceof CancellationError,
		);

		assert.deepStrictEqual(operations, []);
	});

	test('does not mutate caches when cancellation arrives during validation', async () => {
		const operations: string[] = [];
		const cancellation = store.add(new CancellationTokenSource());
		const service = createService(async () => true, undefined, {
			revParse: async () => {
				operations.push('validate');
				cancellation.cancel();
				return 'head';
			},
			cloneRepository: async (_cloneUrl, targetDir) => {
				operations.push(`clone:${targetDir.path}`);
			},
		}, {
			del: async resource => {
				operations.push(`delete:${resource.path}`);
			},
		});
		const plugin = createPlugin('microsoft/vscode', 'plugins/myPlugin');

		await assert.rejects(
			service.ensureRepository(plugin.marketplaceReference, { token: cancellation.token }),
			error => error instanceof CancellationError,
		);

		assert.deepStrictEqual(operations, ['validate']);
	});

	test('rejects plugin source paths that escape repository root', () => {
		const service = createService();
		const plugin = createPlugin('microsoft/vscode', '../outside');

		assert.throws(() => service.getPluginInstallUri(plugin));
	});

	test('uses local repository URI for file marketplace references', () => {
		const service = createService();
		const plugin = createPlugin('file:///tmp/marketplace-repo', 'plugins/myPlugin');
		const uri = service.getRepositoryUri(plugin.marketplaceReference, plugin.marketplaceType);

		assert.strictEqual(uri.scheme, 'file');
		assert.strictEqual(uri.path, '/tmp/marketplace-repo');
	});

	test('does not invoke clone command when ensuring existing local file repository', async () => {
		let commandInvocationCount = 0;
		const service = createService(async () => true, () => {
			commandInvocationCount++;
		});
		const plugin = createPlugin('file:///tmp/marketplace-repo', 'plugins/myPlugin');

		const uri = await service.ensureRepository(plugin.marketplaceReference, { marketplaceType: plugin.marketplaceType });

		assert.strictEqual(uri.path, '/tmp/marketplace-repo');
		assert.strictEqual(commandInvocationCount, 0);
	});

	test('builds revision-aware install URI for github plugin sources', () => {
		const service = createService();
		const uri = service.getPluginSourceInstallUri({
			kind: PluginSourceKind.GitHub,
			repo: 'owner/repo',
			ref: 'release/v1',
		});

		assert.strictEqual(uri.path, '/cache/agentPlugins/github.com/owner/repo/ref_release_v1');
	});

	test('updates git plugin source by pulling and checking out requested revision', async () => {
		const calls: string[] = [];
		const service = createService(async () => true, undefined, {
			revParse: async () => { calls.push('revParse'); return ''; },
			fetch: async () => { calls.push('fetch'); },
			checkoutCommit: async () => { calls.push('checkoutCommit'); },
			pull: async () => { calls.push('pull'); return false; },
		});

		await service.updatePluginSource({
			name: 'my-plugin',
			description: '',
			version: '',
			source: '',
			sourceDescriptor: {
				kind: PluginSourceKind.GitHub,
				repo: 'owner/repo',
				sha: 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0',
			},
			marketplace: 'owner/repo',
			marketplaceReference: parseMarketplaceReference('owner/repo')!,
			marketplaceType: MarketplaceType.Copilot,
		}, {
			pluginName: 'my-plugin',
			failureLabel: 'my-plugin',
			marketplaceType: MarketplaceType.Copilot,
		});

		assert.deepStrictEqual(calls, ['revParse', 'fetch', 'checkoutCommit', 'revParse']);
	});

	// =========================================================================
	// cleanupPluginSource — issue #297251 regression
	// =========================================================================

	suite('cleanupPluginSource', () => {

		function createServiceWithDel(
			onDel: (resource: URI) => void,
			options?: { resolve?: (resource: URI) => { children?: unknown[] } },
		) {
			const instantiationService = store.add(new TestInstantiationService());
			instantiationService.stub(ICommandService, { executeCommand: async () => undefined } as unknown as ICommandService);
			instantiationService.stub(IPluginGitService, stubPluginGit());
			instantiationService.stub(IEnvironmentService, { cacheHome: URI.file('/cache') } as unknown as IEnvironmentService);
			instantiationService.stub(IUserDataProfileService, { currentProfile: { agentPluginsHome: URI.file('/cache/agentPlugins') } } as unknown as IUserDataProfileService);
			instantiationService.stub(IFileService, {
				exists: async () => true,
				del: async (resource: URI) => { onDel(resource); },
				createFolder: async () => undefined,
				resolve: async (resource: URI) => options?.resolve?.(resource) ?? { children: [] },
			} as unknown as IFileService);
			instantiationService.stub(ILogService, new NullLogService());
			instantiationService.stub(INotificationService, { notify: () => undefined } as unknown as INotificationService);
			instantiationService.stub(IProgressService, { withProgress: async (_o: unknown, cb: (...a: unknown[]) => Promise<unknown>) => cb() } as unknown as IProgressService);
			instantiationService.stub(IStorageService, store.add(new InMemoryStorageService()));
			return instantiationService.createInstance(AgentPluginRepositoryService);
		}

		test('does not delete files for relative-path (marketplace) plugin', async () => {
			const deleted: string[] = [];
			const service = createServiceWithDel(r => deleted.push(r.path));

			await service.cleanupPluginSource({
				name: 'marketplace-plugin',
				description: '',
				version: '',
				source: 'plugins/foo',
				sourceDescriptor: { kind: PluginSourceKind.RelativePath, path: 'plugins/foo' },
				marketplace: 'microsoft/vscode',
				marketplaceReference: parseMarketplaceReference('microsoft/vscode')!,
				marketplaceType: MarketplaceType.Copilot,
			});

			assert.strictEqual(deleted.length, 0);
		});

		test('deletes cache for github plugin source', async () => {
			const deleted: string[] = [];
			const service = createServiceWithDel(r => deleted.push(r.path));

			await service.cleanupPluginSource({
				name: 'gh-plugin',
				description: '',
				version: '',
				source: '',
				sourceDescriptor: { kind: PluginSourceKind.GitHub, repo: 'owner/repo' },
				marketplace: 'owner/marketplace',
				marketplaceReference: parseMarketplaceReference('owner/marketplace')!,
				marketplaceType: MarketplaceType.Copilot,
			});

			assert.ok(deleted.length >= 1);
			assert.ok(deleted[0].includes('github.com/owner/repo'));
		});

		test('deletes parent cache dir for npm plugin source', async () => {
			const deleted: string[] = [];
			const service = createServiceWithDel(r => deleted.push(r.path));

			await service.cleanupPluginSource({
				name: 'npm-plugin',
				description: '',
				version: '',
				source: '',
				sourceDescriptor: { kind: PluginSourceKind.Npm, package: '@acme/plugin' },
				marketplace: 'owner/marketplace',
				marketplaceReference: parseMarketplaceReference('owner/marketplace')!,
				marketplaceType: MarketplaceType.Copilot,
			});

			assert.ok(deleted.length >= 1);
			// First delete should be the npm/<sanitized-package> cache dir
			assert.ok(deleted[0].includes('/npm/'), `Expected npm path, got: ${deleted[0]}`);
		});

		test('deletes cache for pip plugin source', async () => {
			const deleted: string[] = [];
			const service = createServiceWithDel(r => deleted.push(r.path));

			await service.cleanupPluginSource({
				name: 'pip-plugin',
				description: '',
				version: '',
				source: '',
				sourceDescriptor: { kind: PluginSourceKind.Pip, package: 'my-pip-pkg' },
				marketplace: 'owner/marketplace',
				marketplaceReference: parseMarketplaceReference('owner/marketplace')!,
				marketplaceType: MarketplaceType.Copilot,
			});

			assert.ok(deleted.length >= 1);
			assert.ok(deleted[0].includes('pip/my-pip-pkg'));
		});

		test('does not throw when delete fails', async () => {
			const instantiationService = store.add(new TestInstantiationService());
			instantiationService.stub(ICommandService, { executeCommand: async () => undefined } as unknown as ICommandService);
			instantiationService.stub(IPluginGitService, stubPluginGit());
			instantiationService.stub(IEnvironmentService, { cacheHome: URI.file('/cache') } as unknown as IEnvironmentService);
			instantiationService.stub(IUserDataProfileService, { currentProfile: { agentPluginsHome: URI.file('/cache/agentPlugins') } } as unknown as IUserDataProfileService);
			instantiationService.stub(IFileService, {
				exists: async () => true,
				del: async () => { throw new Error('permission denied'); },
				createFolder: async () => undefined,
				resolve: async () => ({ children: [] }),
			} as unknown as IFileService);
			instantiationService.stub(ILogService, new NullLogService());
			instantiationService.stub(INotificationService, { notify: () => undefined } as unknown as INotificationService);
			instantiationService.stub(IProgressService, { withProgress: async (_o: unknown, cb: (...a: unknown[]) => Promise<unknown>) => cb() } as unknown as IProgressService);
			instantiationService.stub(IStorageService, store.add(new InMemoryStorageService()));
			const service = instantiationService.createInstance(AgentPluginRepositoryService);

			// Should not throw — cleanup is best-effort
			await service.cleanupPluginSource({
				name: 'gh-plugin',
				description: '',
				version: '',
				source: '',
				sourceDescriptor: { kind: PluginSourceKind.GitHub, repo: 'owner/repo' },
				marketplace: 'owner/marketplace',
				marketplaceReference: parseMarketplaceReference('owner/marketplace')!,
				marketplaceType: MarketplaceType.Copilot,
			});
		});

		test('prunes empty parent directories up to cache root', async () => {
			// After deleting github.com/owner/repo, the "owner" dir is empty
			// and should also be removed.
			const deleted: string[] = [];
			const service = createServiceWithDel(
				r => deleted.push(r.path),
				{ resolve: () => ({ children: [] }) },
			);

			await service.cleanupPluginSource({
				name: 'gh-plugin',
				description: '',
				version: '',
				source: '',
				sourceDescriptor: { kind: PluginSourceKind.GitHub, repo: 'owner/repo' },
				marketplace: 'owner/marketplace',
				marketplaceReference: parseMarketplaceReference('owner/marketplace')!,
				marketplaceType: MarketplaceType.Copilot,
			});

			// Should have deleted the repo dir + empty parents (owner, github.com)
			assert.ok(deleted.length >= 2, `Expected at least 2 deletions (repo + parent), got ${deleted.length}: ${deleted.join(', ')}`);
			assert.ok(deleted[0].includes('github.com/owner/repo'), 'First delete should be the repo dir');
			assert.ok(deleted.some(p => p.endsWith('/owner')), 'Should prune empty owner directory');
		});

		test('stops pruning at non-empty parent', async () => {
			const deleted: string[] = [];
			const service = createServiceWithDel(
				r => deleted.push(r.path),
				{
					resolve: (resource: URI) => {
						// owner dir still has another repo
						if (resource.path.endsWith('/owner')) {
							return { children: [{ name: 'other-repo' }] };
						}
						return { children: [] };
					},
				},
			);

			await service.cleanupPluginSource({
				name: 'gh-plugin',
				description: '',
				version: '',
				source: '',
				sourceDescriptor: { kind: PluginSourceKind.GitHub, repo: 'owner/repo' },
				marketplace: 'owner/marketplace',
				marketplaceReference: parseMarketplaceReference('owner/marketplace')!,
				marketplaceType: MarketplaceType.Copilot,
			});

			// Should only delete the repo dir, stop at non-empty owner dir
			assert.strictEqual(deleted.length, 1);
			assert.ok(deleted[0].includes('github.com/owner/repo'));
		});

		test('skips deletion when another installed plugin shares the same cleanup target', async () => {
			const deleted: string[] = [];
			const service = createServiceWithDel(r => deleted.push(r.path));

			await service.cleanupPluginSource(
				{
					name: 'plugin-a',
					description: '',
					version: '',
					source: '',
					sourceDescriptor: { kind: PluginSourceKind.GitHub, repo: 'owner/repo', path: 'plugins/a' },
					marketplace: 'owner/marketplace',
					marketplaceReference: parseMarketplaceReference('owner/marketplace')!,
					marketplaceType: MarketplaceType.Copilot,
				},
				// Another plugin from the same repo still installed
				[{ kind: PluginSourceKind.GitHub, repo: 'owner/repo', path: 'plugins/b' }],
			);

			assert.strictEqual(deleted.length, 0);
		});

		test('proceeds with deletion when no other plugin shares the cleanup target', async () => {
			const deleted: string[] = [];
			const service = createServiceWithDel(r => deleted.push(r.path));

			await service.cleanupPluginSource(
				{
					name: 'plugin-a',
					description: '',
					version: '',
					source: '',
					sourceDescriptor: { kind: PluginSourceKind.GitHub, repo: 'owner/repo', path: 'plugins/a' },
					marketplace: 'owner/marketplace',
					marketplaceReference: parseMarketplaceReference('owner/marketplace')!,
					marketplaceType: MarketplaceType.Copilot,
				},
				// Only unrelated plugins remain
				[{ kind: PluginSourceKind.GitHub, repo: 'other-owner/other-repo' }],
			);

			assert.ok(deleted.length >= 1);
			assert.ok(deleted[0].includes('github.com/owner/repo'));
		});

		test('proceeds with deletion when otherInstalledDescriptors is empty', async () => {
			const deleted: string[] = [];
			const service = createServiceWithDel(r => deleted.push(r.path));

			await service.cleanupPluginSource(
				{
					name: 'plugin-a',
					description: '',
					version: '',
					source: '',
					sourceDescriptor: { kind: PluginSourceKind.GitHub, repo: 'owner/repo' },
					marketplace: 'owner/marketplace',
					marketplaceReference: parseMarketplaceReference('owner/marketplace')!,
					marketplaceType: MarketplaceType.Copilot,
				},
				[],
			);

			assert.ok(deleted.length >= 1);
			assert.ok(deleted[0].includes('github.com/owner/repo'));
		});
	});
});
