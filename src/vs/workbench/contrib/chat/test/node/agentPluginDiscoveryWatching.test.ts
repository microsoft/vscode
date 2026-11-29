/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { promises, realpathSync } from 'fs';
import { tmpdir } from 'os';
import { isEqual, isEqualOrParent } from '../../../../../base/common/extpath.js';
import { DisposableStore, IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { observableValue, waitForState } from '../../../../../base/common/observable.js';
import { dirname, join, normalize, relative } from '../../../../../base/common/path.js';
import { isLinux, isWindows } from '../../../../../base/common/platform.js';
import { URI } from '../../../../../base/common/uri.js';
import { Promises, RimRafMode } from '../../../../../base/node/pfs.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { getRandomTestPath } from '../../../../../base/test/node/testUtils.js';
import { AGENT_PLUGIN_SCHEMA } from '../../../../../platform/agentPlugins/common/agentPluginParser.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { FileChangeType, IFileChange, IFileRealpathOptions, IFileService, IWatchOptions } from '../../../../../platform/files/common/files.js';
import { IRecursiveWatchRequest, IUniversalWatchRequest, isRecursiveWatchRequest, parseWatcherPatterns } from '../../../../../platform/files/common/watcher.js';
import { DiskFileSystemProvider } from '../../../../../platform/files/node/diskFileSystemProvider.js';
import { ParcelWatcher } from '../../../../../platform/files/node/watcher/parcel/parcelWatcher.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { testWorkspace } from '../../../../../platform/workspace/test/common/testWorkspace.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { TestContextService } from '../../../../test/common/workbenchTestServices.js';
import { ContributionEnablementState, IEnablementModel } from '../../common/enablement.js';
import { AbstractAgentPluginDiscovery } from '../../common/plugins/agentPluginServiceImpl.js';

class DeduplicatingParcelWatcher extends ParcelWatcher {
	deduplicate(requests: IRecursiveWatchRequest[]): Promise<IRecursiveWatchRequest[]> {
		return this.removeDuplicateRequests([...requests], true /* validatePaths on real disk */);
	}
}

/**
 * Real disk-backed `DiskFileSystemProvider` whose `watch()` uses the real
 * `ParcelWatcher.removeDuplicateRequests` (including on-disk `lstat`/`stat`
 * validation and same-root `excludes` intersection) and `parseWatcherPatterns`
 * without starting OS-level watcher threads, keeping tests deterministic and
 * leak-free on every CI platform.
 */
class DeterministicDiskWatchFileSystemProvider extends DiskFileSystemProvider {
	private readonly _requests = new Set<IUniversalWatchRequest>();
	private readonly _requestsVersion = observableValue(this, 0);
	private readonly _inFlightRealpaths = observableValue(this, 0);
	private readonly _parcelWatcher = this._register(new DeduplicatingParcelWatcher());

	override watch(resource: URI, opts: IWatchOptions): IDisposable {
		const request: IUniversalWatchRequest = {
			path: normalize(resource.fsPath),
			excludes: opts.excludes,
			includes: opts.includes,
			recursive: opts.recursive,
			filter: opts.filter,
			correlationId: opts.correlationId,
		};
		this._requests.add(request);
		this._requestsVersion.set(this._requestsVersion.get() + 1, undefined);
		return toDisposable(() => {
			this._requests.delete(request);
			this._requestsVersion.set(this._requestsVersion.get() + 1, undefined);
		});
	}

	override async realpath(resource: URI, options?: IFileRealpathOptions): Promise<string> {
		this._inFlightRealpaths.set(this._inFlightRealpaths.get() + 1, undefined);
		try {
			return await super.realpath(resource, options);
		} finally {
			this._inFlightRealpaths.set(this._inFlightRealpaths.get() - 1, undefined);
		}
	}

	async waitForWatch(predicate: (request: IUniversalWatchRequest) => boolean): Promise<void> {
		await waitForState(this._requestsVersion, () => Array.from(this._requests).some(predicate));
	}

	async waitForRealpathsToSettle(): Promise<void> {
		await waitForState(this._inFlightRealpaths, count => count === 0);
		// Flush microtasks scheduled right after realpath() resolves.
		await Promise.resolve();
		await Promise.resolve();
	}

	async getDeduplicatedRecursiveRequests(): Promise<IRecursiveWatchRequest[]> {
		const recursive = Array.from(this._requests).filter(isRecursiveWatchRequest);
		return this._parcelWatcher.deduplicate(recursive);
	}

	async emitDiskChange(filePath: string, type: FileChangeType): Promise<void> {
		let realFile: string;
		try {
			realFile = await promises.realpath(filePath);
		} catch {
			realFile = filePath;
		}

		const changes: IFileChange[] = [];
		const ignoreCase = !isLinux;

		// 1. Recursive watches (ParcelWatcher semantics: deduplicated on real disk,
		// does not follow nested directory symlinks, applies parsed excludes).
		const recursiveRequests = await this.getDeduplicatedRecursiveRequests();
		for (const req of recursiveRequests) {
			let realReq: string;
			try {
				realReq = await promises.realpath(req.path);
			} catch {
				continue;
			}
			if (!isEqualOrParent(realFile, realReq, ignoreCase)) {
				continue;
			}
			const rel = relative(realReq, realFile);
			const reportedPath = rel ? join(req.path, rel) : req.path;
			const excludePatterns = parseWatcherPatterns(req.path, req.excludes, ignoreCase);
			if (excludePatterns.some(pattern => pattern(reportedPath))) {
				continue;
			}
			changes.push({
				resource: URI.file(reportedPath),
				type,
				cId: req.correlationId,
			});
		}

		// 2. Non-recursive watches (NodeJSWatcher semantics: follows symlinks via
		// realpath, reports exact path or immediate children, isolated by correlationId).
		for (const req of this._requests) {
			if (isRecursiveWatchRequest(req)) {
				continue;
			}
			let realReq: string;
			try {
				realReq = await promises.realpath(req.path);
			} catch {
				continue;
			}
			const isSelf = isEqual(realFile, realReq, ignoreCase);
			const isDirectChild = !isSelf && isEqual(dirname(realFile), realReq, ignoreCase);
			if (!isSelf && !isDirectChild) {
				continue;
			}
			const rel = relative(realReq, realFile);
			const reportedPath = rel ? join(req.path, rel) : req.path;
			const excludePatterns = parseWatcherPatterns(req.path, req.excludes, ignoreCase);
			if (excludePatterns.some(pattern => pattern(reportedPath))) {
				continue;
			}
			changes.push({
				resource: URI.file(reportedPath),
				type,
				cId: req.correlationId,
			});
		}

		if (changes.length > 0) {
			this._onDidChangeFile.fire(changes);
		}
	}
}

class DiskTestPluginDiscovery extends AbstractAgentPluginDiscovery {
	protected readonly _discoveryKind = 'configured';
	private _sources: URI[] = [];

	constructor(
		fileService: IFileService,
		pathService: IPathService,
		logService: ILogService,
		workspaceContextService: IWorkspaceContextService,
	) {
		super(fileService, pathService, logService, workspaceContextService);
	}

	start(enablementModel: IEnablementModel): void {
		this._enablementModel = enablementModel;
	}

	async setSourcesAndRefresh(uris: URI[]): Promise<void> {
		this._sources = [...uris];
		await this._refreshPlugins();
	}

	protected override async _discoverPluginSources() {
		return this._sources.map(uri => ({
			uri,
			fromMarketplace: undefined,
			remove: undefined,
		}));
	}
}

async function writeDiskFile(filePath: string, content: string): Promise<void> {
	await promises.mkdir(dirname(filePath), { recursive: true });
	await promises.writeFile(filePath, content, 'utf8');
}

suite('AgentPlugin disk-backed file watching', function () {
	this.timeout(15_000);

	const logService = new NullLogService();
	const symlinkType = isWindows ? 'junction' : 'dir';

	const mockEnablementModel: IEnablementModel = {
		readEnabled: () => ContributionEnablementState.EnabledProfile,
		readProfileEnabled: () => true,
		setEnabled: () => { },
		remove: () => { },
	};

	let testDir: string;
	let testStore: DisposableStore;
	let diskProvider: DeterministicDiskWatchFileSystemProvider;
	let fileService: FileService;

	setup(async () => {
		testDir = getRandomTestPath(realpathSync(tmpdir()), 'vsctests', 'agentpluginwatcher');
		await promises.mkdir(testDir, { recursive: true });

		testStore = new DisposableStore();
		fileService = testStore.add(new FileService(logService));
		diskProvider = testStore.add(new DeterministicDiskWatchFileSystemProvider(logService));
		testStore.add(fileService.registerProvider(Schemas.file, diskProvider));
	});

	teardown(async () => {
		testStore.dispose();
		await Promises.rm(testDir, RimRafMode.MOVE);
	});

	ensureNoDisposablesAreLeakedInTestSuite();

	function createPathService(): IPathService {
		return {
			userHome: async () => URI.file(testDir),
		} as Partial<IPathService> as IPathService;
	}

	test('refreshes symlinked component dirs and paths beneath symlinked ancestors on disk', async () => {
		const pluginDir = join(testDir, 'plugin');
		const externalAgentsDir = join(testDir, 'external-agents');
		const externalAncestorDir = join(testDir, 'external-ancestor');
		const externalSkillsDir = join(testDir, 'external-skills');

		await writeDiskFile(join(pluginDir, '.claude-plugin', 'plugin.json'), JSON.stringify({
			name: 'symlink-plugin',
			version: '1.0.0',
			agents: ['./linked-root/agents'],
		}));
		await promises.mkdir(externalAgentsDir, { recursive: true });
		await promises.mkdir(externalAncestorDir, { recursive: true });
		await writeDiskFile(join(externalSkillsDir, 'alpha', 'SKILL.md'), '---\nname: alpha\ndescription: Initial\n---\n');

		await promises.symlink(externalAgentsDir, join(pluginDir, 'agents'), symlinkType);
		await promises.symlink(externalAncestorDir, join(pluginDir, 'linked-root'), symlinkType);
		await promises.symlink(externalSkillsDir, join(pluginDir, 'skills'), symlinkType);

		const contextService = new TestContextService(testWorkspace(URI.file(join(testDir, 'unrelated-workspace'))));
		const discovery = testStore.add(new DiskTestPluginDiscovery(fileService, createPathService(), logService, contextService));
		discovery.start(mockEnablementModel);
		await discovery.setSourcesAndRefresh([URI.file(pluginDir)]);

		const plugin = discovery.plugins.get()?.[0];
		assert.ok(plugin);
		await waitForState(plugin.skills, skills => skills.map(s => s.name).includes('alpha'));
		await Promise.all([
			diskProvider.waitForWatch(req => req.recursive && isEqual(req.path, externalAgentsDir, !isLinux)),
			diskProvider.waitForWatch(req => req.recursive && isEqual(req.path, externalAncestorDir, !isLinux)),
			diskProvider.waitForWatch(req => req.recursive && isEqual(req.path, externalSkillsDir, !isLinux)),
		]);

		// 1. Direct symlinked component dir: plugin/agents -> external-agents
		const versionBeforeDirect = plugin.contentVersion!.get();
		const directAgent = join(externalAgentsDir, 'direct.agent.md');
		await writeDiskFile(directAgent, '---\nname: Direct\n---\n');
		await diskProvider.emitDiskChange(directAgent, FileChangeType.ADDED);
		await waitForState(plugin.agents, agents => agents.some(a => a.name === 'direct.agent'));
		await waitForState(plugin.contentVersion!, version => version > versionBeforeDirect);

		// 2. Component dir beneath symlinked ancestor: plugin/linked-root/agents
		// (where agents/ did not exist initially inside external-ancestor)
		const versionBeforeAncestor = plugin.contentVersion!.get();
		const nestedAgent = join(externalAncestorDir, 'agents', 'nested.agent.md');
		await writeDiskFile(nestedAgent, '---\nname: Nested\n---\n');
		await diskProvider.emitDiskChange(nestedAgent, FileChangeType.ADDED);
		await waitForState(plugin.agents, agents => agents.some(a => a.name === 'nested.agent'));
		await waitForState(plugin.contentVersion!, version => version > versionBeforeAncestor);

		// 3. Nested file edit and addition inside symlinked skills dir: plugin/skills -> external-skills
		const versionBeforeSkillEdit = plugin.contentVersion!.get();
		const alphaSkill = join(externalSkillsDir, 'alpha', 'SKILL.md');
		await writeDiskFile(alphaSkill, '---\nname: alpha\ndescription: Updated\n---\n');
		await diskProvider.emitDiskChange(alphaSkill, FileChangeType.UPDATED);
		await waitForState(plugin.contentVersion!, version => version > versionBeforeSkillEdit);

		const betaSkill = join(externalSkillsDir, 'beta', 'SKILL.md');
		await writeDiskFile(betaSkill, '---\nname: beta\ndescription: Added\n---\n');
		await diskProvider.emitDiskChange(betaSkill, FileChangeType.ADDED);
		await waitForState(plugin.skills, skills => skills.some(s => s.name === 'beta'));

		assert.deepStrictEqual({
			agents: plugin.agents.get().map(a => a.name).sort(),
			skills: plugin.skills.get().map(s => s.name).sort(),
		}, {
			agents: ['direct.agent', 'nested.agent'],
			skills: ['alpha', 'beta'],
		});
	});

	test('refreshes internal symlinked component dirs pointing elsewhere inside the plugin root', async () => {
		const pluginDir = join(testDir, 'internal-symlink-plugin');
		const sharedAgentsDir = join(pluginDir, 'shared', 'agents');

		await writeDiskFile(join(pluginDir, '.claude-plugin', 'plugin.json'), JSON.stringify({
			name: 'internal-symlink-plugin',
			version: '1.0.0',
		}));
		await promises.mkdir(sharedAgentsDir, { recursive: true });
		await promises.symlink(sharedAgentsDir, join(pluginDir, 'agents'), symlinkType);

		const contextService = new TestContextService(testWorkspace(URI.file(join(testDir, 'unrelated-workspace'))));
		const discovery = testStore.add(new DiskTestPluginDiscovery(fileService, createPathService(), logService, contextService));
		discovery.start(mockEnablementModel);
		await discovery.setSourcesAndRefresh([URI.file(pluginDir)]);

		const plugin = discovery.plugins.get()?.[0];
		assert.ok(plugin);
		await diskProvider.waitForWatch(req => req.recursive && isEqual(req.path, pluginDir, !isLinux));
		await diskProvider.waitForRealpathsToSettle();

		const versionBefore = plugin.contentVersion!.get();
		const internalAgent = join(sharedAgentsDir, 'internal.agent.md');
		await writeDiskFile(internalAgent, '---\nname: Internal\n---\n');
		await diskProvider.emitDiskChange(internalAgent, FileChangeType.ADDED);

		await waitForState(plugin.agents, agents => agents.some(a => a.name === 'internal.agent'));
		assert.deepStrictEqual({
			agents: plugin.agents.get().map(a => a.name),
			bumpedVersion: plugin.contentVersion!.get() > versionBefore,
		}, {
			agents: ['internal.agent'],
			bumpedVersion: true,
		});
	});

	test('refreshes workspace-excluded component paths without weakening workspace watcher excludes', async () => {
		const workspacePluginDir = join(testDir, 'workspace-plugin');
		const workspacePluginUri = URI.file(workspacePluginDir);
		const workspaceExcludes = ['**/agents/**', '**/skills/**', '**/ignored-by-workspace/**'];

		await writeDiskFile(join(workspacePluginDir, 'plugin.json'), JSON.stringify({
			$schema: AGENT_PLUGIN_SCHEMA,
			name: 'excluded-workspace-plugin',
			version: '1.0.0',
		}));
		await writeDiskFile(join(workspacePluginDir, 'com.github.copilot', 'agents', 'initial.agent.md'), '---\nname: Initial\n---\n');
		await writeDiskFile(join(workspacePluginDir, 'skills', 'alpha', 'SKILL.md'), '---\nname: alpha\ndescription: Initial\n---\n');
		await writeDiskFile(join(workspacePluginDir, 'ignored-by-workspace', 'seed.txt'), 'seed');

		// Simulate WorkspaceWatcher with `files.watcherExclude` hiding plugin component paths
		// and an unrelated excluded directory.
		testStore.add(fileService.watch(workspacePluginUri, {
			recursive: true,
			excludes: workspaceExcludes,
		}));

		const uncorrelatedPaths: string[] = [];
		testStore.add(fileService.onDidFilesChange(event => {
			for (const uri of [...event.rawAdded, ...event.rawUpdated, ...event.rawDeleted]) {
				uncorrelatedPaths.push(uri.fsPath);
			}
		}));

		const contextService = new TestContextService(testWorkspace(workspacePluginUri));
		const discovery = testStore.add(new DiskTestPluginDiscovery(fileService, createPathService(), logService, contextService));
		discovery.start(mockEnablementModel);
		await discovery.setSourcesAndRefresh([workspacePluginUri]);

		const plugin = discovery.plugins.get()?.[0];
		assert.ok(plugin);
		await waitForState(plugin.agents, agents => agents.some(a => a.name === 'initial.agent'));
		await waitForState(plugin.skills, skills => skills.some(s => s.name === 'alpha'));
		await Promise.all([
			diskProvider.waitForWatch(req => !req.recursive && isEqual(req.path, join(workspacePluginDir, 'com.github.copilot', 'agents'), !isLinux)),
			diskProvider.waitForWatch(req => !req.recursive && isEqual(req.path, join(workspacePluginDir, 'skills', 'alpha'), !isLinux)),
		]);

		// 1. Excluded agent component dir still updates discovery and contentVersion.
		const versionBeforeAgent = plugin.contentVersion!.get();
		const addedAgent = join(workspacePluginDir, 'com.github.copilot', 'agents', 'added.agent.md');
		await writeDiskFile(addedAgent, '---\nname: Added\n---\n');
		await diskProvider.emitDiskChange(addedAgent, FileChangeType.ADDED);
		await waitForState(plugin.agents, agents => agents.some(a => a.name === 'added.agent'));
		await waitForState(plugin.contentVersion!, version => version > versionBeforeAgent);

		// 2. Excluded skill file edit and newly created skill subdir both refresh.
		const versionBeforeSkillEdit = plugin.contentVersion!.get();
		const alphaSkill = join(workspacePluginDir, 'skills', 'alpha', 'SKILL.md');
		await writeDiskFile(alphaSkill, '---\nname: alpha\ndescription: Updated\n---\n');
		await diskProvider.emitDiskChange(alphaSkill, FileChangeType.UPDATED);
		await waitForState(plugin.contentVersion!, version => version > versionBeforeSkillEdit);

		const betaDir = join(workspacePluginDir, 'skills', 'beta');
		await promises.mkdir(betaDir, { recursive: true });
		await diskProvider.emitDiskChange(betaDir, FileChangeType.ADDED);
		await diskProvider.waitForWatch(req => !req.recursive && isEqual(req.path, betaDir, !isLinux));
		const betaSkill = join(betaDir, 'SKILL.md');
		await writeDiskFile(betaSkill, '---\nname: beta\ndescription: Added\n---\n');
		await diskProvider.emitDiskChange(betaSkill, FileChangeType.ADDED);
		await waitForState(plugin.skills, skills => skills.some(s => s.name === 'beta'));

		// 3. Unrelated workspace-excluded path still emits no uncorrelated workspace events,
		// and ParcelWatcher's deduplicated workspace request preserves every exclude intact.
		const ignoredNoise = join(workspacePluginDir, 'ignored-by-workspace', 'noise.txt');
		await writeDiskFile(ignoredNoise, 'noise');
		await diskProvider.emitDiskChange(ignoredNoise, FileChangeType.ADDED);

		const deduplicatedRecursive = await diskProvider.getDeduplicatedRecursiveRequests();
		const workspaceWatchExcludes = deduplicatedRecursive
			.find(req => isEqual(req.path, workspacePluginDir, !isLinux))?.excludes;

		assert.deepStrictEqual({
			agents: plugin.agents.get().map(a => a.name).sort(),
			skills: plugin.skills.get().map(s => s.name).sort(),
			workspaceWatchExcludes,
			uncorrelatedPaths,
		}, {
			agents: ['added.agent', 'initial.agent'],
			skills: ['alpha', 'beta'],
			workspaceWatchExcludes: workspaceExcludes,
			uncorrelatedPaths: [],
		});
	});
});
