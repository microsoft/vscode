/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { CopilotClient, CopilotSession } from '@microsoft/copilot-sdk';
import { appendFile, mkdir } from 'fs/promises';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { CancellationError } from '../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { ResourceMap, ResourceSet } from '../../../../base/common/map.js';
import { Schemas } from '../../../../base/common/network.js';
import { joinPath, dirname as uriDirname, extUriBiasedIgnorePathCase } from '../../../../base/common/resources.js';
import { compare as compareStrings } from '../../../../base/common/strings.js';
import { localize } from '../../../../nls.js';
import { URI } from '../../../../base/common/uri.js';
import { basename, isAbsolute, dirname as nodeDirname } from '../../../../base/common/path.js';
import { FileChangesEvent, FileChangeType, FileOperationResult, IFileService, IFileStat, toFileOperationResult } from '../../../files/common/files.js';
import { ILogService } from '../../../log/common/log.js';
import { makeMcpServerCustomization, parseAgentFile, parseSkillFile, toSkillInvocationFlags } from '../../../agentPlugins/common/pluginParsers.js';
import { customAgentFileDeclaresHooks } from './copilotPluginConverters.js';
import { AgentCustomization, ChildCustomization, CustomizationLoadStatus, CustomizationType, DirectoryCustomization, McpServerCustomization, PluginCustomization, RuleCustomization, SkillCustomization, customizationId } from '../../common/state/sessionState.js';
import { ChildCustomizationType, McpServerStatus } from '../../common/state/protocol/state.js';
import { toAgentCustomizationMeta } from '../../common/meta/agentCustomizationMeta.js';
import { withSkillArgumentHintMeta } from '../../common/meta/skillCustomizationMeta.js';
import { raceCancellationError } from '../../../../base/common/async.js';
import { AGENT_DISCOVERY_CUSTOMIZATION_SCHEME } from '../../common/agentHostCustomizationUri.js';
import { readCustomizationDiscoveryMeta, withCustomizationDiscoveryMeta } from '../../common/meta/customizationDiscoveryMeta.js';
import { withCustomizationOrganizationMeta } from '../../common/meta/customizationOrganizationMeta.js';
import { withCustomizationTeamProvided } from '../../common/meta/customizationTeamMeta.js';
import { withMcpServerSourceMeta, withMcpServerSourcePluginMeta } from '../../common/meta/mcpCustomizationMeta.js';
import { AgentHostHooksEnabledConfigKey, AgentHostWorkspaceTrustConfigKey, platformRootSchema } from '../../common/agentHostSchema.js';
import { isAgentHostWorkspaceTrusted } from '../../common/agentHostWorkspaceTrust.js';
import { IAgentConfigurationService } from '../agentConfigurationService.js';
import { CLAUDE_WORKTREES_DIRECTORY } from '../shared/customizationWatcher.js';
import { ICopilotHomeService } from '../../../environment/common/copilotHome.js';
import { Promises } from '../../../../base/node/pfs.js';

type AgentsDiscoverRequest = Parameters<CopilotClient['rpc']['agents']['discover']>[0];
type HooksDiscoveryResult = Awaited<ReturnType<CopilotClient['rpc']['hooks']['discover']>>;
type InstructionSource = Awaited<ReturnType<CopilotClient['rpc']['instructions']['discover']>>['sources'][number];
type InstructionDiscoveryPaths = Awaited<ReturnType<CopilotClient['rpc']['instructions']['getDiscoveryPaths']>>;
type SessionPlugin = Awaited<ReturnType<CopilotSession['rpc']['plugins']['list']>>['plugins'][number];
/** Reads the plugin inventory of the session that discovery serves, or `undefined` while that session is not ready. */
export type SessionPluginInventory = () => Promise<readonly SessionPlugin[] | undefined>;
export type SessionDiscoveredCustomization = DirectoryCustomization | ((PluginCustomization | McpServerCustomization) & {
	readonly contents?: undefined;
	readonly writable?: undefined;
	readonly children?: ChildCustomization[];
});

/**
 * Hook origins that sessions leave out when `chat.useHooks` is off: repository hooks through `enableRepositoryHooks`,
 * user and plugin hooks through `enableHostHooks`. Policy hooks keep running.
 */
const turnedOffHookSources: ReadonlySet<string> = new Set(['repository', 'user', 'plugin']);

/**
 * The kinds of customizations the agent host discovers from disk.
 *
 * Re-declared on the platform side so this module has no dependency on the
 * workbench-side `PromptsType` enum.
 */
const enum DiscoveredType {
	Agent = 'agent',
	Skill = 'skill',
	Instruction = 'instruction',
	Hook = 'hook',
	AgentInstruction = 'agentInstruction',
}

interface IDiscoveredDirectory {
	readonly uri: URI;
	readonly type: DiscoveredType;
	readonly name: string;
	readonly writable: boolean;
	readonly files: readonly IDiscoveredFile[];
}

interface IDiscoveryPaths {
	readonly directories: readonly IDiscoveredDirectory[];
	readonly repositoryRoots: ResourceMap<URI>;
}

interface IDiscoveredFile {
	readonly uri: URI;
	readonly etag: string;
}

function compareDiscoveredDirectory(a: IDiscoveredDirectory, b: IDiscoveredDirectory): number {
	const byType = compareStrings(a.type, b.type);
	if (byType !== 0) {
		return byType;
	}
	return compareStrings(a.uri.toString(), b.uri.toString());
}

function compareDirectoryCustomization(a: DirectoryCustomization, b: DirectoryCustomization): number {
	const byUri = compareStrings(a.uri, b.uri);
	if (byUri !== 0) {
		return byUri;
	}
	return compareStrings(a.contents, b.contents);
}

const MAX_HOOKS_RECURSION_DEPTH = 8;

const HOOK_FILE_SUFFIX = '.json';
const CUSTOMIZATION_DISCOVERY_DEBUG_LOG_PATH = undefined; //'/tmp/copilot-customization-discovery-debug.log';
const AGENT_INSTRUCTION_FILENAMES = new Set(['agents.md', 'claude.md', 'gemini.md', 'copilot-instructions.md']);

interface ISearchRoot {
	readonly path: readonly string[];
	readonly type: DiscoveredType;
	readonly recursive?: boolean; // whether to watch recursively for changes (defaults to false)
	readonly name: string;
}

interface IFixedDiscoveryFile {
	readonly path: readonly string[];
	readonly filenames: string[];
	readonly type: DiscoveredType;
}

type PathToUri = (path: string) => URI;

/** `workspace` roots are relative to each working directory; `user` roots are relative to the Copilot home (`COPILOT_HOME`, or `~/.copilot`). */
const searchRoots: { workspace: ISearchRoot[]; user: ISearchRoot[] } = {
	workspace: [
		{ path: ['.github', 'hooks'], recursive: true, type: DiscoveredType.Hook, name: '.github' },
	],
	user: [
		{ path: ['hooks'], recursive: true, type: DiscoveredType.Hook, name: '~/.copilot' },
	],
};

/** Files relative to each working directory. */
const workspaceFixedDiscoveryFiles: IFixedDiscoveryFile[] = [
	{ path: ['.github', 'copilot'], filenames: ['settings.json', 'settings.local.json'], type: DiscoveredType.Hook },
	{ path: ['.claude'], filenames: ['settings.json', 'settings.local.json'], type: DiscoveredType.Hook },
];

interface IDiscoveredRuntimeHooks {
	/** The hooks the runtime loaded, or a failed discovery with no hooks. */
	readonly discovered?: DirectoryCustomization;
	/** Hook files the runtime reported as failing to load, or loading with warnings. */
	readonly diagnostics?: DirectoryCustomization;
}

/** The runtime reports a user or plugin hook once per requested project path. */
function withUniqueHookIds(discovered: HooksDiscoveryResult): HooksDiscoveryResult {
	const seen = new Set<string>();
	return { ...discovered, hooks: discovered.hooks.filter(hook => !seen.has(hook.id) && !!seen.add(hook.id)) };
}

function throwIfCancelled(token: CancellationToken): void {
	if (token.isCancellationRequested) {
		throw new CancellationError();
	}
}

/**
 * How a change to a trigger URI is matched. Ordered from narrowest to
 * broadest so that merging two triggers for the same URI keeps the broader one.
 *
 * Note: `IFileService.onDidFilesChange` delivers events from every watcher in
 * the process (not just the ones created here), so triggers must be matched
 * precisely to avoid unrelated changes causing a rediscovery.
 */
const enum WatchTrigger {
	/** Only the creation or deletion of the resource itself. Used for ancestors of discovered locations. */
	Existence = 1,
	/** Any change to the resource itself. Used for discovered files. */
	Resource = 2,
	/** Any change to the resource or any of its descendants. Used for discovered customization directories. */
	Subtree = 3,
}

interface IWatchSpec {
	readonly recursive: boolean;
	readonly resourcesToWatch: ResourceMap<WatchTrigger>;
	excludeWorktrees?: boolean;
}

/**
 * Register a watcher for `watchUri` and add `resourceToWatch` to its set of
 * trigger URIs. If a non-recursive entry already exists and `recursive` is
 * true, upgrade it to recursive while preserving the accumulated trigger URIs.
 */
function addWatch(map: ResourceMap<IWatchSpec>, watchUri: URI, recursive: boolean, resourceToWatch: URI, trigger: WatchTrigger): void {
	let entry = map.get(watchUri);
	if (!entry) {
		entry = { recursive, resourcesToWatch: new ResourceMap<WatchTrigger>() };
		map.set(watchUri, entry);
	} else if (recursive && !entry.recursive) {
		entry = { recursive: true, resourcesToWatch: entry.resourcesToWatch };
		map.set(watchUri, entry);
	}
	entry.resourcesToWatch.set(resourceToWatch, Math.max(trigger, entry.resourcesToWatch.get(resourceToWatch) ?? 0));
}

/** The runtime's opaque plugin identity, or the plugin's marketplace specifier on runtimes that do not report one. */
function pluginIdentity(plugin: Pick<SessionPlugin, 'id' | 'name' | 'marketplace'>): string {
	return plugin.id || `${plugin.name}@${plugin.marketplace}`;
}

function isTriggered(e: FileChangesEvent, resource: URI, trigger: WatchTrigger): boolean {
	switch (trigger) {
		case WatchTrigger.Existence: return e.contains(resource, FileChangeType.ADDED, FileChangeType.DELETED);
		case WatchTrigger.Resource: return e.contains(resource);
		case WatchTrigger.Subtree: return e.affects(resource);
	}
}

/**
 * Discovers customization files (agents, skills, instructions, and hooks)
 * under well-known directories of the session's working directories and the
 * user's home, and emits {@link onDidChange} when watched directories or
 * files (including Copilot home settings) change on disk.
 *
 *
 * Workspace roots take precedence over user-home roots when the same URI is
 * discovered through multiple paths (de-duped by URI).
 *
 * `_workingDirectories` is primary-first when non-empty: index 0 is the primary
 * root and indices 1..N are additional multi-root folders. An empty set performs
 * user-home discovery only, which keeps workspace-less scratch content inert.
 */
export class SessionCustomizationDiscovery extends Disposable {

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange: Event<void> = this._onDidChange.event;

	private _discoveryPaths: IDiscoveryPaths | undefined = undefined;
	/** Whether a watched file changed since the runtime's process-wide instruction cache was last cleared. */
	private _instructionCacheStale = false;

	private readonly _userHome: URI;
	private readonly _watchers = new ResourceMap<IWatchSpec & { readonly disposable: IDisposable }>();

	/** Working directories opened through a symbolic link, with the real path the runtime reports files under. */
	private _linkedWorkingDirectories: readonly { readonly opened: URI; readonly real: URI }[] = [];
	private readonly _linkedWorkingDirectoriesResolved: Promise<void>;

	constructor(
		private readonly _workingDirectories: readonly URI[],
		private readonly _osUserHome: URI,
		private readonly _pathToUri: PathToUri = URI.file,
		@IFileService private readonly _fileService: IFileService,
		@ILogService private readonly _logService: ILogService,
		@IAgentConfigurationService private readonly _configurationService: IAgentConfigurationService,
		@ICopilotHomeService private readonly _copilotHomeService: ICopilotHomeService,
	) {
		super();
		this._userHome = this._copilotHomeService.home;
		this._register({ dispose: () => this._disposeAllWatchers() });
		const hookState = () => JSON.stringify([this._workspaceTrust(), this._hooksEnabled()]);
		let state = hookState();
		this._register(this._configurationService.onDidRootConfigChange(() => {
			const next = hookState();
			if (next !== state) {
				state = next;
				this._scheduleRefresh();
			}
		}));
		// The working directories are fixed, so their links are resolved once, alongside the first discovery.
		this._linkedWorkingDirectoriesResolved = this._resolveLinkedWorkingDirectories().then(linked => { this._linkedWorkingDirectories = linked; });
		this._register(this._fileService.onDidFilesChange(e => {
			for (const watcher of this._watchers.values()) {
				for (const [uri, trigger] of watcher.resourcesToWatch) {
					if (isTriggered(e, uri, trigger)) {
						// Recompute the discovered locations on the next discover() so that
						// added or removed customization locations are picked up.
						this._discoveryPaths = undefined;
						this._instructionCacheStale = true;
						this._scheduleRefresh();
						return;
					}
				}
			}
		}));
	}

	private _scheduleRefresh(): void {
		this._onDidChange.fire();
	}

	/**
	 * The runtime caches the instruction files it discovers for the whole process, keyed by the
	 * repository, working directory and instruction directories, and never checks the files again.
	 * A session that is resumed in the same process, for example when the agent host refreshes it
	 * after its agents or plugins change, builds its system prompt from that cache, so it misses
	 * instruction files added, changed or removed since the cache was filled.
	 */
	private async _clearInstructionCache(client: CopilotClient, token: CancellationToken): Promise<void> {
		// `instructions.clearCache` is marked internal in the SDK, so it is only reachable through
		// the client's internal RPC, which the SDK's declarations omit.
		const clearCache = (client as unknown as { readonly internalRpc?: { readonly instructions?: { readonly clearCache?: () => Promise<void> } } }).internalRpc?.instructions?.clearCache;
		if (!clearCache) {
			this._logService.trace('[SessionCustomizationDiscovery] The SDK does not offer instructions.clearCache; resumed sessions may use stale instructions');
			return;
		}
		try {
			await raceCancellationError(clearCache(), token);
		} catch (err) {
			if (err instanceof CancellationError) {
				throw err;
			}
			this._logService.warn(`[SessionCustomizationDiscovery] Failed to clear the instruction cache: ${err instanceof Error ? err.message : String(err)}`);
		}
	}

	private _workspaceTrust() {
		return this._configurationService.getRootValue(platformRootSchema, AgentHostWorkspaceTrustConfigKey);
	}

	/** Whether VS Code's `chat.useHooks` setting allows the hooks that sessions can leave out. */
	private _hooksEnabled(): boolean {
		return this._configurationService.getRootValue(platformRootSchema, AgentHostHooksEnabledConfigKey) !== false;
	}

	/** Whether repository hooks under `root` run: sessions enable them only for folders trusted in VS Code. */
	private _isTrusted(root: URI): boolean {
		return isAgentHostWorkspaceTrusted(root, this._workspaceTrust());
	}

	/**
	 * Stop at workspace roots or the OS user home, not Copilot home: we still
	 * need to watch for creation of the Copilot home directory itself.
	 */
	private _isDiscoveryBoundary(uri: URI): boolean {
		if (extUriBiasedIgnorePathCase.isEqual(uri, this._osUserHome)) {
			return true;
		}
		return this._workingDirectories.some(root => extUriBiasedIgnorePathCase.isEqual(uri, root));
	}

	/**
	 * The workspace root that contains (or equals) `uri`, or `undefined` when it
	 * lives under none of them. Prefers the most specific root when roots nest.
	 */
	private _containingWorkspaceRoot(uri: URI): URI | undefined {
		let best: URI | undefined;
		for (const root of this._workingDirectories) {
			if (extUriBiasedIgnorePathCase.isEqualOrParent(uri, root) && (!best || root.path.length > best.path.length)) {
				best = root;
			}
		}
		return best;
	}

	/**
	 * Maps an SDK-supplied `projectPath` (an fs path string) back to the original
	 * workspace-root {@link URI}, preserving its scheme/authority. Returns
	 * `undefined` when the path matches none of the roots.
	 */
	private _rootForProjectPath(projectPath: string | undefined): URI | undefined {
		if (!projectPath) {
			return undefined;
		}
		const target = this._pathToUri(projectPath);
		return this._workingDirectories.find(root => extUriBiasedIgnorePathCase.isEqual(root, target));
	}

	/**
	 * The working-directory roots that hooks are discovered from: every root, because sessions load
	 * repository hooks from additional directories too.
	 */
	private get _hookWorkingDirectories(): readonly URI[] {
		return this._workingDirectories;
	}

	private async writeCustomizationDiscoveryDebugLog(payload: Record<string, unknown>): Promise<void> {
		if (!CUSTOMIZATION_DISCOVERY_DEBUG_LOG_PATH) {
			return;
		}

		try {
			await mkdir(nodeDirname(CUSTOMIZATION_DISCOVERY_DEBUG_LOG_PATH), { recursive: true });
			await appendFile(CUSTOMIZATION_DISCOVERY_DEBUG_LOG_PATH, `${JSON.stringify({
				timestamp: new Date().toISOString(),
				...payload,
			}, undefined, 2)}\n`, 'utf8');
		} catch (err) {
			this._logService.error(`[SessionCustomizationDiscovery] Failed to write discovery debug log: ${err instanceof Error ? err.message : String(err)}`);
		}
	}

	private async getDiscoveryPaths(client: CopilotClient, token: CancellationToken): Promise<IDiscoveryPaths> {
		throwIfCancelled(token);

		const p: AgentsDiscoverRequest = { projectPaths: this._workingDirectories.map(uri => uri.fsPath) };
		const result = this.getHooksDiscoveryPaths();
		let repositoryRoots = new ResourceMap<URI>();
		const workspaceAgentInstructionFilesByRoot = new ResourceMap<IDiscoveredFile[]>();
		const userAgentInstructionFiles: IDiscoveredFile[] = [];

		try {
			const [agentDiscovery, instructionDiscovery, skillDiscovery] = await Promise.all([
				raceCancellationError(client.rpc.agents.getDiscoveryPaths(p), token),
				raceCancellationError(client.rpc.instructions.getDiscoveryPaths(p), token),
				raceCancellationError(client.rpc.skills.getDiscoveryPaths(p), token)
			]);
			repositoryRoots = this._repositoryRoots(instructionDiscovery);

			// Process agent discovery paths
			for (const agentPath of agentDiscovery?.paths ?? []) {
				throwIfCancelled(token);
				result.push({
					uri: this._pathToUri(agentPath.path),
					type: DiscoveredType.Agent,
					files: [],
					name: basename(agentPath.path),
					writable: true
				});
			}

			// Process instruction discovery paths
			for (const instructionPath of instructionDiscovery?.paths ?? []) {
				throwIfCancelled(token);
				if (instructionPath.kind === 'file') {
					const fileUri = this._pathToUri(instructionPath.path);
					const discoveredFile: IDiscoveredFile = { uri: fileUri, etag: '' };
					const containingRoot = this._containingWorkspaceRoot(fileUri);
					if (containingRoot) {
						const files = workspaceAgentInstructionFilesByRoot.get(containingRoot) ?? [];
						files.push(discoveredFile);
						workspaceAgentInstructionFilesByRoot.set(containingRoot, files);
					} else if (extUriBiasedIgnorePathCase.isEqualOrParent(fileUri, this._userHome)) {
						userAgentInstructionFiles.push(discoveredFile);
					}
					continue;
				} else if (instructionPath.kind === 'directory') {
					result.push({
						uri: this._pathToUri(instructionPath.path),
						type: DiscoveredType.Instruction,
						files: [],
						name: basename(instructionPath.path),
						writable: true
					});
				}
			}
			for (const [root, files] of workspaceAgentInstructionFilesByRoot) {
				if (files.length > 0) {
					result.push({
						uri: root,
						type: DiscoveredType.AgentInstruction,
						files,
						name: '',
						writable: false
					});
				}
			}
			if (userAgentInstructionFiles.length > 0) {
				result.push({
					uri: this._userHome,
					type: DiscoveredType.AgentInstruction,
					files: userAgentInstructionFiles,
					name: '',
					writable: false
				});
			}

			// Process skill discovery paths
			for (const skillPath of skillDiscovery?.paths ?? []) {
				throwIfCancelled(token);
				result.push({
					uri: this._pathToUri(skillPath.path),
					type: DiscoveredType.Skill,
					files: [],
					name: basename(skillPath.path),
					writable: true
				});
			}

		} catch (err) {
			if (err instanceof CancellationError) {
				throw err;
			}
			this._logService.debug(`[SessionCustomizationDiscovery] Error getting discovery paths: ${err instanceof Error ? err.message : String(err)}`);
		}

		return { directories: result.sort(compareDiscoveredDirectory), repositoryRoots };
	}

	private _repositoryRoots(discovery: InstructionDiscoveryPaths): ResourceMap<URI> {
		const roots = new ResourceMap<URI>();
		for (const target of discovery.paths) {
			// The canonical repository file identifies the SDK's origin even when the file is absent.
			if (target.location === 'repository' && target.kind === 'file' && target.projectPath) {
				const project = this._rootForProjectPath(target.projectPath);
				const file = this._pathToUri(target.path);
				const github = uriDirname(file);
				if (project && basename(file.path) === 'copilot-instructions.md' && basename(github.path) === '.github') {
					roots.set(project, uriDirname(github));
				}
			}
		}
		return roots;
	}

	private getHooksDiscoveryPaths(): IDiscoveredDirectory[] {
		const byUri = new ResourceMap<IDiscoveredDirectory>();
		const add = (uri: URI, name: string): void => {
			if (!byUri.has(uri)) {
				byUri.set(uri, { uri, type: DiscoveredType.Hook, files: [], name, writable: true });
			}
		};

		for (const root of searchRoots.workspace) {
			if (root.type === DiscoveredType.Hook) {
				for (const workingDirectory of this._hookWorkingDirectories) {
					add(joinPath(workingDirectory, ...root.path), root.name);
				}
			}
		}
		for (const root of searchRoots.user) {
			if (root.type === DiscoveredType.Hook) {
				const home = this._userHome;
				const { source } = this._copilotHomeService;
				const name = source === 'userHome' ? root.name : basename(home.path) || home.fsPath;
				add(joinPath(home, ...root.path), name);
			}
		}
		for (const root of workspaceFixedDiscoveryFiles) {
			if (root.type === DiscoveredType.Hook) {
				for (const workingDirectory of this._hookWorkingDirectories) {
					add(joinPath(workingDirectory, ...root.path), basename(joinPath(workingDirectory, ...root.path).path));
				}
			}
		}
		return [...byUri.values()];
	}

	private async _updateWatchers(discoveredDirectories: readonly IDiscoveredDirectory[], token: CancellationToken): Promise<void> {
		const nextWatchRootUris = new ResourceMap<IWatchSpec>();
		const toResolve = new ResourceSet();
		const recursiveByDirectory = new ResourceMap<boolean>();
		// Settings and MCP configuration are watch targets, not discovery directories.
		const filesToWatch = [joinPath(this._userHome, 'settings.json'), joinPath(this._userHome, 'mcp-config.json')];

		for (const discoveredDir of discoveredDirectories) {
			throwIfCancelled(token);

			const dirUri = discoveredDir.uri;
			const recursive = discoveredDir.type === DiscoveredType.Skill ||
				discoveredDir.type === DiscoveredType.Instruction ||
				discoveredDir.type === DiscoveredType.Hook;
			recursiveByDirectory.set(dirUri, recursive);
			toResolve.add(dirUri);

			let current = dirUri;
			while (!this._isDiscoveryBoundary(current)) {
				const parent = uriDirname(current);
				if (extUriBiasedIgnorePathCase.isEqual(parent, current)) {
					break;
				}
				toResolve.add(parent);
				current = parent;
			}

			for (const file of discoveredDir.files) {
				filesToWatch.push(file.uri);
			}
		}

		for (const file of filesToWatch) {
			throwIfCancelled(token);

			let current = file;
			while (!this._isDiscoveryBoundary(current)) {
				const parent = uriDirname(current);
				if (extUriBiasedIgnorePathCase.isEqual(parent, current)) {
					break;
				}
				toResolve.add(parent);
				current = parent;
			}
		}

		throwIfCancelled(token);

		const toResolveArray = [...toResolve];
		const statResults = await this._fileService.resolveAll(toResolveArray.map(resource => ({ resource })));
		const existingDirectories = new ResourceSet();
		for (let i = 0; i < statResults.length; i++) {
			const result = statResults[i];
			if (result.success && result.stat?.isDirectory) {
				existingDirectories.add(toResolveArray[i]);
			}
		}

		for (const discoveredDir of discoveredDirectories) {
			throwIfCancelled(token);

			const dirUri = discoveredDir.uri;
			const recursive = recursiveByDirectory.get(dirUri) ?? false;
			// Agent-instruction entries only group their files under a root (the
			// workspace folder or user home); watch the files, not the root itself.
			if (discoveredDir.type !== DiscoveredType.AgentInstruction && existingDirectories.has(dirUri)) {
				addWatch(nextWatchRootUris, dirUri, recursive, dirUri, WatchTrigger.Subtree);
			}

			let current = dirUri;
			while (!this._isDiscoveryBoundary(current)) {
				const parent = uriDirname(current);
				if (extUriBiasedIgnorePathCase.isEqual(parent, current)) {
					break;
				}
				if (existingDirectories.has(parent)) {
					addWatch(nextWatchRootUris, parent, false, current, WatchTrigger.Existence);
				}
				current = parent;
			}
		}

		for (const file of filesToWatch) {
			throwIfCancelled(token);

			let current = file;
			while (!this._isDiscoveryBoundary(current)) {
				const parent = uriDirname(current);
				if (extUriBiasedIgnorePathCase.isEqual(parent, current)) {
					break;
				}
				if (existingDirectories.has(parent)) {
					addWatch(nextWatchRootUris, parent, false, current, current === file ? WatchTrigger.Resource : WatchTrigger.Existence);
				}
				current = parent;
			}
		}

		await this._setClaudeWatchExcludes(nextWatchRootUris);
		throwIfCancelled(token);
		if (!this._store.isDisposed) {
			this._reconcileWatchers(nextWatchRootUris);
		}
	}

	private async _setClaudeWatchExcludes(watches: ResourceMap<IWatchSpec>): Promise<void> {
		const roots = [...this._workingDirectories, this._osUserHome].map(root => joinPath(root, '.claude'));
		let realRoots: Promise<URI[]> | undefined;
		await Promise.all([...watches].map(async ([uri, watch]) => {
			if (!watch.recursive) {
				return;
			}
			if (roots.some(root => extUriBiasedIgnorePathCase.isEqual(uri, root))) {
				watch.excludeWorktrees = true;
				return;
			}

			// The SDK can return the real path of a linked folder, or an unrelated skill root named `.claude`.
			realRoots ??= Promise.all(roots.map(root => this._watchDirectoryIdentity(root)));
			const real = await this._watchDirectoryIdentity(uri);
			watch.excludeWorktrees = (await realRoots).some(root => extUriBiasedIgnorePathCase.isEqual(real, root));
		}));
	}

	private async _watchDirectoryIdentity(uri: URI): Promise<URI> {
		try {
			return await this._fileService.realpath(uri, { strict: true }) ?? uri;
		} catch (error) {
			if (toFileOperationResult(error) !== FileOperationResult.FILE_NOT_FOUND) {
				this._logService.warn(`[SessionCustomizationDiscovery] Failed to resolve watch directory '${uri.toString()}'`, error);
			}
			return uri;
		}
	}


	public async discover(client: CopilotClient, token: CancellationToken, sessionPlugins?: SessionPluginInventory): Promise<readonly SessionDiscoveredCustomization[]> {
		await this.writeCustomizationDiscoveryDebugLog({
			method: 'discover',
			workingDirectories: this._workingDirectories.map(d => d.toString()),
			userHome: this._userHome.toString(),
		});
		if (this._instructionCacheStale) {
			this._instructionCacheStale = false;
			try {
				await this._clearInstructionCache(client, token);
			} catch (err) {
				this._instructionCacheStale = true;
				throw err;
			}
		}
		const p: AgentsDiscoverRequest = { projectPaths: this._workingDirectories.map(uri => uri.fsPath) };
		let discoveryPaths = this._discoveryPaths;
		if (!discoveryPaths) {
			discoveryPaths = this._discoveryPaths = await this.getDiscoveryPaths(client, token);
		} else {
			try {
				const instructions = await raceCancellationError(client.rpc.instructions.getDiscoveryPaths(p), token);
				discoveryPaths = { ...discoveryPaths, repositoryRoots: this._repositoryRoots(instructions) };
			} catch (error) {
				if (error instanceof CancellationError) {
					throw error;
				}
				this._logService.warn(`[SessionCustomizationDiscovery] Error getting instruction discovery paths: ${error instanceof Error ? error.message : String(error)}`);
				discoveryPaths = { ...discoveryPaths, repositoryRoots: new ResourceMap<URI>() };
			}
		}
		const discoveredDirectories = discoveryPaths.directories;

		throwIfCancelled(token);

		try {
			const [agents, rules, skills, hooks, mcpDiscovery] = await Promise.all([
				this.discoverAgents(p, client, token),
				this.discoverRules(p, client, discoveryPaths, token),
				this.discoverSkills(p, client, token),
				this.discoverHooks(client, token),
				this.discoverMcpServers(client, token),
				this._updateWatchers(discoveredDirectories, token)
			]);
			throwIfCancelled(token);
			const mcpServers = mcpDiscovery.servers;
			// With `chat.useHooks` off, sessions leave out repository, user and plugin hooks; policy hooks still run.
			const isTurnedOff = (hook: ChildCustomization) => !hooks.enabled && turnedOffHookSources.has(readCustomizationDiscoveryMeta(hook)?.source ?? '');
			const discoveredHooks = hooks.discovered?.children ?? [];
			// A plugin hook that won't run is published once, with the reason in the turned-off directory, and keeps its plugin
			// identity in its discovery metadata. Its plugin is still listed.
			const pluginCustomizations = (await this.toPluginCustomizations(client, [...agents, ...skills, ...rules, ...discoveredHooks, ...mcpServers], token, sessionPlugins))
				.map(plugin => plugin.children?.some(isTurnedOff) ? { ...plugin, children: plugin.children.filter(child => !isTurnedOff(child)) } : plugin);
			const nestedMcpNames = new Set(pluginCustomizations.flatMap(plugin => plugin.children?.filter(child => child.type === CustomizationType.McpServer).map(child => child.name) ?? []));
			const nestedHookIds = new Set(pluginCustomizations.flatMap(plugin => plugin.children?.filter(child => child.type === CustomizationType.Hook).map(child => child.id) ?? []));
			const remainingHooks = hooks.discovered && { ...hooks.discovered, children: hooks.discovered.children?.filter(hook => !nestedHookIds.has(hook.id) && !isTurnedOff(hook)) };
			const notRunningFiles = [...hooks.untrusted, ...await this.discoverNotRunningAgentHookFiles(agents, hooks.enabled, token)];
			const notRunningHooks = hooks.enabled
				? this.toUntrustedHooksDirectory(notRunningFiles)
				: this.toTurnedOffHooksDirectory([...discoveredHooks.filter(isTurnedOff), ...notRunningFiles.map(file => this.toNotRunningHookFile(file))]);
			const isPluginChild = (customization: ChildCustomization) => readCustomizationDiscoveryMeta(customization)?.source === 'plugin';
			const result: DirectoryCustomization[] = [];
			await this.toDirectoryCustomizations(CustomizationType.Agent, agents.filter(agent => !isPluginChild(agent)), discoveredDirectories, result);
			await this.toDirectoryCustomizations(CustomizationType.Rule, rules.filter(rule => !isPluginChild(rule)), discoveredDirectories, result);
			await this.toDirectoryCustomizations(CustomizationType.Skill, skills.filter(skill => !isPluginChild(skill)), discoveredDirectories, result);
			await this.toDirectoryCustomizations(CustomizationType.Hook, [], discoveredDirectories, result);
			const sortedResult: SessionDiscoveredCustomization[] = [
				...result.sort(compareDirectoryCustomization),
				...(remainingHooks && (remainingHooks.children?.length || remainingHooks.load?.kind !== CustomizationLoadStatus.Loaded) ? [remainingHooks] : []),
				...(hooks.diagnostics ? [hooks.diagnostics] : []),
				...(notRunningHooks ? [notRunningHooks] : []),
				...(mcpDiscovery.error ? [mcpDiscovery.error] : []),
				...pluginCustomizations.sort((a, b) => compareStrings(a.uri, b.uri)),
				...mcpServers.filter(server => !nestedMcpNames.has(server.name)),
			];
			await this.writeCustomizationDiscoveryDebugLog({
				method: 'discover',
				result: sortedResult.map(customization => ({
					type: customization.type,
					contents: customization.type === CustomizationType.Directory ? customization.contents : undefined,
					uri: customization.uri,
					children: customization.type === CustomizationType.McpServer ? undefined : (customization.children ?? []).map(child => ({ type: child.type, uri: child.uri, name: child.name })),
				})),
			});
			return sortedResult;
		} catch (err) {
			if (err instanceof CancellationError) {
				throw err;
			}

			this._logService.error(`[SessionCustomizationDiscovery] Error during discovery: ${err instanceof Error ? err.message : String(err)}, projectPaths: ${(p.projectPaths ?? []).join(', ')}`);
			return [];
		}
	}

	private async discoverAgents(discoveryRequest: AgentsDiscoverRequest, client: CopilotClient, token: CancellationToken): Promise<AgentCustomization[]> {
		const agents: AgentCustomization[] = [];

		const agentDiscovery = await raceCancellationError(client.rpc.agents.discover(discoveryRequest), token);
		for (const agent of agentDiscovery.agents) {
			if (agent.path) {
				const uri = this._pathToUri(agent.path);
				if (agent.source === 'builtin') {
					continue;
				}
				// Older runtimes omit effort from discovery even though session creation reads it.
				const parsed = await parseAgentFile(uri, this._fileService);
				const reasoningEffort = agent.reasoningEffort ?? parsed.reasoningEffort;
				const isPlugin = agent.source === 'plugin';
				const model = agent.model ?? (isPlugin ? parsed.model : undefined);
				const meta = toAgentCustomizationMeta({
					userInvocable: agent.userInvocable,
					'vscode.models': agent.models,
					'vscode.reasoningEffort': reasoningEffort,
					'vscode.modelPolicy': parsed.modelPolicy,
					'vscode.assistedApprovalInstructions': parsed.assistedApprovalInstructions,
					'vscode.argumentHint': parsed.argumentHint,
					'vscode.welcomeMessage': parsed.welcomeMessage,
				});
				agents.push({
					type: CustomizationType.Agent, uri: uri.toString(), id: agent.id, name: isPlugin ? parsed.name : agent.name, description: agent.description,
					...(model ? { model } : {}),
					...(isPlugin ? {
						...toSkillInvocationFlags(agent.userInvocable ?? parsed.userInvocable, parsed.disableModelInvocation),
						...(parsed.tools?.length ? { tools: [...parsed.tools] } : {}),
					} : {}),
					_meta: isPlugin ? withCustomizationDiscoveryMeta(meta, { source: 'plugin', pluginId: agent.pluginId }) : meta,
				});
			}
		}
		return agents;
	}

	private async discoverRules(discoveryRequest: AgentsDiscoverRequest, client: CopilotClient, discoveryPaths: IDiscoveryPaths, token: CancellationToken): Promise<RuleCustomization[]> {
		const rules: RuleCustomization[] = [];
		const seenRuleUris = new Set<string>();

		const instructionDiscovery = await raceCancellationError(client.rpc.instructions.discover(discoveryRequest), token);
		await this.writeCustomizationDiscoveryDebugLog({
			method: 'discoverRules.instructions.discover',
			sources: instructionDiscovery.sources.map(source => ({
				id: source.id,
				label: source.label,
				sourcePath: source.sourcePath,
				applyTo: source.applyTo,
				type: source.type,
			})),
		});

		for (const instruction of instructionDiscovery.sources) {
			let uri: URI;
			if (isAbsolute(instruction.sourcePath)) {
				uri = this._pathToUri(instruction.sourcePath);
			} else {
				const anchor = this._rootForProjectPath(instruction.projectPath) ?? this._workingDirectories[0] ?? this._userHome;
				// The SDK reports working-directory VS Code rules relative to the workspace, unlike other repository sources.
				const root = instruction.location === 'working-directory' && instruction.type === 'vscode'
					? anchor
					: discoveryPaths.repositoryRoots.get(anchor) ?? anchor;
				uri = joinPath(root, instruction.sourcePath);
			}
			const isPlugin = instruction.type === 'plugin' || instruction.location === 'plugin';
			const uriString = uri.toString();
			rules.push({
				type: CustomizationType.Rule,
				uri: uriString,
				id: isPlugin ? customizationId(uriString) : instruction.id,
				name: instruction.label,
				description: instruction.description,
				globs: instruction.applyTo ? [...instruction.applyTo] : undefined,
				alwaysApply: this._isAgentInstructionSource(instruction),
				...(isPlugin ? { _meta: withCustomizationDiscoveryMeta(undefined, { source: 'plugin', pluginId: instruction.pluginId }) } : {}),
			});
			seenRuleUris.add(uriString);
		}

		for (const directory of discoveryPaths.directories) {
			if (directory.type !== DiscoveredType.AgentInstruction) {
				continue;
			}

			for (const file of directory.files) {
				const uri = file.uri.toString();
				if (seenRuleUris.has(uri)) {
					continue;
				}

				rules.push({
					type: CustomizationType.Rule,
					uri,
					id: customizationId(uri),
					name: basename(file.uri.path),
					alwaysApply: true,
				});
				seenRuleUris.add(uri);
			}
		}

		return rules;
	}

	private _isAgentInstructionSource(instruction: InstructionSource): boolean {
		if (instruction.type === 'home' || instruction.type === 'repo' || instruction.type === 'model') {
			return true;
		}

		const filename = basename(instruction.sourcePath).toLowerCase();
		return AGENT_INSTRUCTION_FILENAMES.has(filename);
	}

	private async discoverSkills(discoveryRequest: AgentsDiscoverRequest, client: CopilotClient, token: CancellationToken): Promise<SkillCustomization[]> {
		const skillDiscovery = await raceCancellationError(client.rpc.skills.discover(discoveryRequest), token);
		const skills = await Promise.all(skillDiscovery.skills.map(async skill => {
			if (!skill.path) {
				return undefined;
			}
			const uri = this._pathToUri(skill.path);
			if (skill.source === 'builtin') {
				return undefined;
			}
			const parsed = await parseSkillFile(uri, this._fileService);
			const meta = withSkillArgumentHintMeta(skill.source === 'plugin' ? withCustomizationDiscoveryMeta(undefined, { source: 'plugin', pluginId: skill.pluginId }) : undefined, skill.argumentHint?.trim() || parsed.argumentHint);
			return {
				type: CustomizationType.Skill,
				uri: uri.toString(),
				id: skill.source === 'plugin' ? customizationId(uri.toString()) : skill.path,
				name: skill.source === 'plugin' ? parsed.name : skill.name,
				description: skill.source === 'plugin' ? skill.description || parsed.description : skill.description,
				enabled: skill.enabled,
				...toSkillInvocationFlags(skill.userInvocable, parsed.disableModelInvocation),
				...(meta ? { _meta: meta } : {}),
			} satisfies SkillCustomization;
		}));
		throwIfCancelled(token);
		return skills.filter(skill => skill !== undefined);
	}

	/**
	 * Joins native contributions to runtime-resolved roots using complete opaque plugin IDs.
	 * Plugins managed by enterprise settings are published even without contributions or a
	 * resolved root, so a required plugin that failed to install still shows its organization state.
	 * The runtime resolves managed settings per session, so only `sessionPlugins` lists such a plugin.
	 */
	private async toPluginCustomizations(client: CopilotClient, children: readonly ChildCustomization[], token: CancellationToken, sessionPlugins?: SessionPluginInventory): Promise<PluginCustomization[]> {
		const pluginIds = new Set(children.flatMap(child => {
			const pluginId = readCustomizationDiscoveryMeta(child)?.pluginId;
			return pluginId ? [pluginId] : [];
		}));
		let plugins;
		try {
			({ plugins } = await raceCancellationError(client.rpc.plugins.list(), token));
		} catch (error) {
			if (error instanceof CancellationError) {
				throw error;
			}
			this._logService.error(`[SessionCustomizationDiscovery] Plugin inventory failed: ${error instanceof Error ? error.message : String(error)}`);
			return [];
		}
		const result = new ResourceMap<PluginCustomization>();
		for (const plugin of [...plugins, ...await this.managedPluginsWithoutContent(sessionPlugins, plugins, token)]) {
			const contributes = !!plugin.id && pluginIds.has(plugin.id) && !!plugin.rootPath;
			if (!contributes && !plugin.managed) {
				continue;
			}
			throwIfCancelled(token);
			// Plugins the host registers itself (such as Computer Use) ship with the agent rather than being installed by the user.
			const discoveryMeta = plugin.source === 'builtin' ? withCustomizationDiscoveryMeta(undefined, { source: 'builtin' }) : undefined;
			if (!plugin.rootPath) {
				// Without a root the plugin isn't usable; only a plugin the organization requires needs explaining.
				if (plugin.managedDesiredEnabled !== false) {
					const uri = URI.from({ scheme: AGENT_DISCOVERY_CUSTOMIZATION_SCHEME, authority: 'copilot', path: `/plugins/${encodeURIComponent(pluginIdentity(plugin))}` });
					result.set(uri, {
						type: CustomizationType.Plugin,
						id: customizationId(uri.toString()),
						uri: uri.toString(),
						name: plugin.name,
						version: plugin.version,
						load: { kind: CustomizationLoadStatus.Error, message: localize('copilot.managedPluginNotInstalled', "Your organization requires this plugin, but it isn't installed.") },
						children: [],
						_meta: withCustomizationTeamProvided(withCustomizationOrganizationMeta(discoveryMeta, { requiredEnabled: plugin.managedDesiredEnabled }), plugin.team),
					});
				}
				continue;
			}
			const root = this._pathToUri(plugin.rootPath);
			const uri = root.toString();
			const pluginChildren = new Map<string, ChildCustomization>(result.get(root)?.children?.map(child => [child.id, child]));
			for (const child of children) {
				if (readCustomizationDiscoveryMeta(child)?.pluginId === plugin.id) {
					let projected = child;
					if (child.type === CustomizationType.McpServer) {
						const { id, mcpApp } = makeMcpServerCustomization(URI.parse(child.uri), child.name);
						projected = { ...child, id, mcpApp: child.mcpApp ?? mcpApp };
					}
					pluginChildren.set(projected.id, projected);
				}
			}
			const meta = withCustomizationTeamProvided(plugin.managed ? withCustomizationOrganizationMeta(discoveryMeta, { requiredEnabled: plugin.managedDesiredEnabled }) : discoveryMeta, plugin.team);
			result.set(root, {
				type: CustomizationType.Plugin,
				id: customizationId(uri),
				uri,
				name: plugin.name,
				version: plugin.version,
				load: { kind: CustomizationLoadStatus.Loaded },
				children: [...pluginChildren.values()],
				...(meta ? { _meta: meta } : {}),
			});
		}
		for (const id of pluginIds) {
			if (!plugins.some(plugin => plugin.id === id && plugin.rootPath)) {
				this._logService.warn(`[SessionCustomizationDiscovery] No resolved plugin root for '${id}'.`);
			}
		}
		return [...result.values()];
	}

	/** Plugins the session reports as managed by the organization that have no content and that `plugins` does not list. */
	private async managedPluginsWithoutContent(sessionPlugins: SessionPluginInventory | undefined, plugins: readonly Pick<SessionPlugin, 'id' | 'name' | 'marketplace'>[], token: CancellationToken): Promise<readonly SessionPlugin[]> {
		if (!sessionPlugins) {
			return [];
		}
		try {
			const listed = new Set(plugins.map(pluginIdentity));
			const inventory = await raceCancellationError(sessionPlugins(), token);
			return inventory?.filter(plugin => plugin.managed && !plugin.rootPath && !listed.has(pluginIdentity(plugin))) ?? [];
		} catch (error) {
			if (error instanceof CancellationError) {
				throw error;
			}
			this._logService.warn(`[SessionCustomizationDiscovery] Session plugin inventory failed: ${error instanceof Error ? error.message : String(error)}`);
			return [];
		}
	}

	private async discoverHooks(client: CopilotClient, token: CancellationToken): Promise<IDiscoveredRuntimeHooks & { readonly untrusted: readonly URI[]; readonly enabled: boolean }> {
		const enabled = this._hooksEnabled();
		const untrustedRoots = this._untrustedHookWorkingDirectories();
		const [runtimeHooks, untrusted] = await Promise.all([
			this.discoverRuntimeHooks(client, untrustedRoots, token),
			this.discoverUntrustedHookFiles(untrustedRoots, token),
		]);
		return { ...runtimeHooks, untrusted, enabled };
	}

	private _untrustedHookWorkingDirectories(): readonly URI[] {
		return this._hookWorkingDirectories.filter(root => !this._isTrusted(root));
	}

	/**
	 * Custom agent files that declare hooks, when sessions leave out the hooks of every custom agent: when `chat.useHooks`
	 * is off, or when a folder of the session is untrusted, because an agent's source folder is not always known.
	 */
	private async discoverNotRunningAgentHookFiles(agents: readonly AgentCustomization[], hooksEnabled: boolean, token: CancellationToken): Promise<readonly URI[]> {
		if (hooksEnabled && this._workingDirectories.every(root => this._isTrusted(root))) {
			return [];
		}
		// Plugin agents are listed with their plugin, whose rows show that their hooks won't run.
		const candidates = agents.filter(agent => readCustomizationDiscoveryMeta(agent)?.source !== 'plugin').map(agent => URI.parse(agent.uri));
		const declaring = await Promise.all(candidates.map(async uri => {
			try {
				return customAgentFileDeclaresHooks((await raceCancellationError(this._fileService.readFile(uri), token)).value.toString()) ? uri : undefined;
			} catch (error) {
				if (error instanceof CancellationError) {
					throw error;
				}
				return undefined;
			}
		}));
		return declaring.filter(uri => uri !== undefined);
	}

	private async discoverRuntimeHooks(client: CopilotClient, untrustedRoots: readonly URI[], token: CancellationToken): Promise<IDiscoveredRuntimeHooks> {
		const uri = URI.from({ scheme: AGENT_DISCOVERY_CUSTOMIZATION_SCHEME, authority: 'copilot', path: '/hooks' });
		try {
			const discovered = await raceCancellationError(client.rpc.hooks.discover({
				projectPaths: this._hookWorkingDirectories.map(directory => directory.fsPath),
			}), token);
			await this._linkedWorkingDirectoriesResolved;
			const result = await this.discoverWorkspaceHooksFallback(client, this.withoutUntrustedRepositoryHooks(withUniqueHookIds(discovered), untrustedRoots), untrustedRoots, token);
			for (const warning of result.warnings) {
				this._logService.warn(`[SessionCustomizationDiscovery] Hook discovery: ${warning}`);
			}
			for (const error of result.errors) {
				this._logService.error(`[SessionCustomizationDiscovery] Hook discovery: ${error}`);
			}
			return {
				discovered: result.hooks.length === 0 ? undefined : {
					type: CustomizationType.Directory, id: customizationId(uri.toString()), uri: uri.toString(),
					name: localize('copilot.discoveredHooks', "Copilot hooks"), contents: CustomizationType.Hook,
					enabled: true, writable: false,
					load: { kind: CustomizationLoadStatus.Loaded },
					children: result.hooks.map(hook => ({
						type: CustomizationType.Hook,
						id: hook.id,
						uri: hook.definitionFileUri ? this._definitionUri(hook.definitionFileUri).toString() : uri.with({ fragment: hook.id }).toString(),
						name: hook.hookType,
						enabled: hook.enabled,
						_meta: withCustomizationDiscoveryMeta(undefined, { source: hook.origin, sourceLabel: hook.source, hookType: hook.hookType, pluginId: hook.pluginId }),
					})),
				},
				diagnostics: this.toHookDiagnosticsDirectory(result.errors, result.warnings),
			};
		} catch (error) {
			if (error instanceof CancellationError) {
				throw error;
			}
			const message = error instanceof Error ? error.message : String(error);
			this._logService.error(`[SessionCustomizationDiscovery] Hook discovery failed: ${message}`);
			return {
				discovered: {
					type: CustomizationType.Directory, id: customizationId(uri.toString()), uri: uri.toString(),
					name: localize('copilot.hookDiscoveryFailed', "Couldn't load hooks"), contents: CustomizationType.Hook,
					enabled: true, writable: false, load: { kind: CustomizationLoadStatus.Error, message }, children: [],
				},
			};
		}
	}

	/**
	 * Reports partial hook discovery diagnostics in their own empty directory, so that they describe the files that
	 * failed rather than each hook that loaded. The runtime's messages are shown as they are, one per line.
	 */
	private toHookDiagnosticsDirectory(errors: readonly string[], warnings: readonly string[]): DirectoryCustomization | undefined {
		if (errors.length === 0 && warnings.length === 0) {
			return undefined;
		}
		const uri = URI.from({ scheme: AGENT_DISCOVERY_CUSTOMIZATION_SCHEME, authority: 'copilot', path: '/hooks/diagnostics' }).toString();
		return {
			type: CustomizationType.Directory, id: customizationId(uri), uri,
			name: errors.length
				? localize('copilot.hookLoadErrors', "Some hook files could not be loaded")
				: localize('copilot.hookLoadWarnings', "Some hook files have warnings"),
			contents: CustomizationType.Hook, enabled: true, writable: false,
			load: { kind: CustomizationLoadStatus.Degraded, message: [...errors, ...warnings].join('\n') },
			children: [],
		};
	}

	/**
	 * Removes repository hooks of folders that are not trusted in VS Code. The runtime can still report them when its own
	 * trusted folders cover the folder, but sessions do not enable repository hooks there. A repository hook reported
	 * without a location cannot be attributed to a folder, so it is removed too.
	 */
	private withoutUntrustedRepositoryHooks(discovered: HooksDiscoveryResult, untrustedRoots: readonly URI[]): HooksDiscoveryResult {
		if (untrustedRoots.length === 0) {
			return discovered;
		}
		const isUntrusted = (hook: HooksDiscoveryResult['hooks'][number]) => {
			const location = hook.projectPath ? this._pathToUri(hook.projectPath) : hook.definitionFileUri ? this._definitionUri(hook.definitionFileUri) : undefined;
			return !location || untrustedRoots.some(root => extUriBiasedIgnorePathCase.isEqualOrParent(location, root));
		};
		return { ...discovered, hooks: discovered.hooks.filter(hook => hook.origin !== 'repository' || !isUntrusted(hook)) };
	}

	/**
	 * Lists the `.github/hooks` files of folders that are not trusted in VS Code. Sessions do not run them, and the
	 * runtime does not report them, so they are shown as not running until the folder is trusted.
	 */
	private async discoverUntrustedHookFiles(untrustedRoots: readonly URI[], token: CancellationToken): Promise<readonly URI[]> {
		const files: URI[] = [];
		for (const root of untrustedRoots) {
			try {
				files.push(...await listWorkspaceHookFiles(this._fileService, root, token));
			} catch (error) {
				if (error instanceof CancellationError) {
					throw error;
				}
				this._logService.warn(`[SessionCustomizationDiscovery] Listing hooks of untrusted folder ${root.toString()} failed: ${error instanceof Error ? error.message : String(error)}`);
			}
		}
		return files;
	}

	private toUntrustedHooksDirectory(files: readonly URI[]): DirectoryCustomization | undefined {
		if (files.length === 0) {
			return undefined;
		}
		const uri = URI.from({ scheme: AGENT_DISCOVERY_CUSTOMIZATION_SCHEME, authority: 'copilot', path: '/hooks/untrusted' });
		return {
			type: CustomizationType.Directory, id: customizationId(uri.toString()), uri: uri.toString(),
			name: localize('copilot.untrustedHooks', "Hooks in untrusted folders"), contents: CustomizationType.Hook,
			enabled: false, writable: false,
			load: { kind: CustomizationLoadStatus.Degraded, message: localize('copilot.untrustedHooksMessage', "Won't run until you trust this folder.") },
			children: files.map(file => this.toNotRunningHookFile(file)),
		};
	}

	private toNotRunningHookFile(file: URI): ChildCustomization {
		return {
			type: CustomizationType.Hook,
			id: customizationId(file.toString()),
			uri: file.toString(),
			name: basename(file.path),
			enabled: false,
			// Custom agent files can come from the user's home as well as from the session's folders.
			_meta: withCustomizationDiscoveryMeta(undefined, { source: this._containingWorkspaceRoot(file) ? 'repository' : 'user' }),
		};
	}

	/**
	 * The hooks that sessions leave out because `chat.useHooks` is off. Published even without hooks, because sessions
	 * also leave out the hooks of custom agents the host doesn't list, such as agents forwarded by the client.
	 */
	private toTurnedOffHooksDirectory(hooks: readonly ChildCustomization[]): DirectoryCustomization {
		const uri = URI.from({ scheme: AGENT_DISCOVERY_CUSTOMIZATION_SCHEME, authority: 'copilot', path: '/hooks/turnedOff' });
		return {
			type: CustomizationType.Directory, id: customizationId(uri.toString()), uri: uri.toString(),
			name: localize('copilot.turnedOffHooks', "Hooks turned off"), contents: CustomizationType.Hook,
			enabled: false, writable: false,
			load: { kind: CustomizationLoadStatus.Degraded, message: localize('copilot.turnedOffHooksMessage', "Won't run because hooks are turned off in the {0} setting.", 'chat.useHooks') },
			children: hooks.map(hook => ({ ...hook, enabled: false })),
		};
	}

	/** TODO: Remove when https://github.com/github/copilot-agent-runtime/issues/30644 is fixed. */
	private async discoverWorkspaceHooksFallback(client: CopilotClient, discovered: HooksDiscoveryResult, untrustedRoots: readonly URI[], token: CancellationToken): Promise<HooksDiscoveryResult> {
		const hasRepositoryHooks = (root: URI) => discovered.hooks.some(hook => hook.origin === 'repository' && hook.projectPath !== undefined && extUriBiasedIgnorePathCase.isEqual(this._pathToUri(hook.projectPath), root));
		// Explicit hook directories ignore whether repository hooks are enabled, so untrusted folders are left out.
		const roots = this._hookWorkingDirectories.filter(root => !untrustedRoots.some(untrusted => extUriBiasedIgnorePathCase.isEqual(untrusted, root)) && !hasRepositoryHooks(root));
		if (roots.length === 0) {
			return discovered;
		}
		try {
			const hookDirectories: string[] = [];
			for (const directory of roots) {
				for (const root of searchRoots.workspace.filter(root => root.type === DiscoveredType.Hook)) {
					throwIfCancelled(token);
					const uri = joinPath(directory, ...root.path);
					try {
						if ((await raceCancellationError(this._fileService.resolve(uri), token)).isDirectory) {
							hookDirectories.push(uri.fsPath);
						}
					} catch (error) {
						if (toFileOperationResult(error) !== FileOperationResult.FILE_NOT_FOUND) {
							throw error;
						}
					}
				}
			}
			if (hookDirectories.length === 0) {
				return discovered;
			}
			let fallback: HooksDiscoveryResult | undefined;
			let isUnsupportedServerError = false;
			try {
				fallback = await raceCancellationError(client.rpc.hooks.discover({
					projectPaths: this._hookWorkingDirectories.map(directory => directory.fsPath),
					hookDirectories,
				}), token);
			} catch (rpcError) {
				if (rpcError instanceof CancellationError) {
					throw rpcError;
				}
				const rpcMessage = rpcError instanceof Error ? rpcError.message : String(rpcError);
				if (rpcMessage.includes('hooks_explicit_plugins')) {
					isUnsupportedServerError = true;
				} else {
					throw rpcError;
				}
			}

			const allDiscoveredErrors = discovered.errors.filter(e => {
				if (e.includes('hooks_explicit_plugins')) {
					isUnsupportedServerError = true;
					return false;
				}
				return true;
			});

			const fallbackErrors = (fallback?.errors ?? []).filter(e => {
				if (e.includes('hooks_explicit_plugins')) {
					isUnsupportedServerError = true;
					return false;
				}
				return true;
			});

			const seen = new Set(discovered.hooks.map(hook => hook.id));
			const hooks: HooksDiscoveryResult['hooks'] = [...discovered.hooks];
			for (const hook of fallback?.hooks ?? []) {
				if (hook.origin === 'user' && !seen.has(hook.id)) {
					seen.add(hook.id);
					hooks.push({ ...hook, origin: 'repository' as const });
				}
			}

			if (isUnsupportedServerError) {
				this._logService.debug('[SessionCustomizationDiscovery] Standalone server does not support explicit hook plugins; falling back to workspace disk discovery.');
				const diskHooks = await this._discoverWorkspaceHooksFromDisk(token);
				for (const hook of diskHooks) {
					if (!seen.has(hook.id)) {
						seen.add(hook.id);
						hooks.push(hook);
					}
				}
			}

			return {
				hooks,
				warnings: [...new Set([...discovered.warnings, ...(fallback?.warnings ?? [])])],
				errors: [...new Set([...allDiscoveredErrors, ...fallbackErrors])],
			};
		} catch (error) {
			if (error instanceof CancellationError) {
				throw error;
			}
			const message = error instanceof Error ? error.message : String(error);
			if (message.includes('hooks_explicit_plugins')) {
				const diskHooks = await this._discoverWorkspaceHooksFromDisk(token);
				const seen = new Set(discovered.hooks.map(hook => hook.id));
				const hooks: HooksDiscoveryResult['hooks'] = [...discovered.hooks];
				for (const hook of diskHooks) {
					if (!seen.has(hook.id)) {
						seen.add(hook.id);
						hooks.push(hook);
					}
				}
				return {
					hooks,
					warnings: discovered.warnings,
					errors: discovered.errors.filter(e => !e.includes('hooks_explicit_plugins')),
				};
			}
			return { ...discovered, errors: [...discovered.errors, localize('copilot.workspaceHooksFallbackFailed', "Workspace hook discovery failed: {0}", message)] };
		}
	}

	private async _discoverWorkspaceHooksFromDisk(token: CancellationToken): Promise<HooksDiscoveryResult['hooks']> {
		const hooks: HooksDiscoveryResult['hooks'] = [];
		for (const directory of this._hookWorkingDirectories) {
			for (const root of searchRoots.workspace.filter(root => root.type === DiscoveredType.Hook)) {
				throwIfCancelled(token);
				const dirUri = joinPath(directory, ...root.path);
				let stat;
				try {
					stat = await raceCancellationError(this._fileService.resolve(dirUri, { resolveMetadata: true }), token);
				} catch {
					continue;
				}
				if (!stat.children) {
					continue;
				}
				for (const child of stat.children) {
					throwIfCancelled(token);
					if (!child.isFile || !child.name.toLowerCase().endsWith('.json')) {
						continue;
					}
					try {
						const fileContent = await raceCancellationError(this._fileService.readFile(child.resource), token);
						const json = JSON.parse(fileContent.value.toString());
						const hooksObj = json && typeof json === 'object' && json.hooks && typeof json.hooks === 'object' && !Array.isArray(json.hooks)
							? json.hooks
							: (json && typeof json === 'object' && !Array.isArray(json) ? json : undefined);
						if (!hooksObj) {
							continue;
						}
						for (const [hookType, actions] of Object.entries(hooksObj)) {
							if (hookType === 'version' || !Array.isArray(actions) || actions.length === 0) {
								continue;
							}
							hooks.push({
								id: `workspace-hook:${child.resource.toString()}#${hookType}`,
								hookType,
								origin: 'repository',
								source: child.name,
								enabled: true,
								definitionFileUri: child.resource.toString(),
							});
						}
					} catch {
						// Ignore unparseable hook files
					}
				}
			}
		}
		return hooks;
	}

	private async discoverMcpServers(client: CopilotClient, token: CancellationToken): Promise<{ servers: McpServerCustomization[]; error?: DirectoryCustomization }> {
		let result;
		try {
			result = await raceCancellationError(client.rpc.mcp.discover({
				workingDirectory: this._workingDirectories[0]?.fsPath,
				includeEffectiveSource: true,
			}), token);
		} catch (error) {
			if (error instanceof CancellationError) {
				throw error;
			}
			const message = error instanceof Error ? error.message : String(error);
			this._logService.error(`[SessionCustomizationDiscovery] MCP discovery failed: ${message}`);
			const uri = URI.from({ scheme: AGENT_DISCOVERY_CUSTOMIZATION_SCHEME, authority: 'copilot', path: '/mcp' }).toString();
			return {
				servers: [], error: {
					type: CustomizationType.Directory, id: customizationId(uri), uri,
					name: localize('copilot.discoveredMcpServers', "Copilot MCP servers"), contents: CustomizationType.McpServer,
					enabled: true, writable: false, load: { kind: CustomizationLoadStatus.Error, message }, children: [],
				}
			};
		}
		await this._linkedWorkingDirectoriesResolved;
		return {
			servers: result.servers.map(server => {
				const source = server.effectiveSource;
				const id = URI.from({ scheme: AGENT_DISCOVERY_CUSTOMIZATION_SCHEME, authority: 'copilot', path: '/mcp', fragment: server.name }).toString();
				const file = source?.file && this._definitionUri(source.file.uri);
				return {
					type: CustomizationType.McpServer,
					id,
					uri: file?.toString() ?? id,
					name: server.name,
					state: { kind: McpServerStatus.Stopped },
					_meta: withCustomizationDiscoveryMeta(
						withMcpServerSourcePluginMeta(withMcpServerSourceMeta(undefined, server.source), source?.plugin?.name ?? server.sourcePlugin),
						{ source: server.source, sourceId: source?.id, pluginId: source?.plugin?.id, defaultEnabled: server.enabled },
					),
				};
			})
		};
	}

	private _definitionUri(value: string): URI {
		const parsed = URI.parse(value);
		const uri = parsed.scheme === Schemas.file ? this._pathToUri(parsed.fsPath) : parsed;
		for (const { opened, real } of this._linkedWorkingDirectories) {
			if (extUriBiasedIgnorePathCase.isEqualOrParent(uri, real)) {
				const relative = extUriBiasedIgnorePathCase.relativePath(real, uri);
				return relative ? joinPath(opened, relative) : opened;
			}
		}
		return uri;
	}

	private async _resolveLinkedWorkingDirectories(): Promise<readonly { readonly opened: URI; readonly real: URI }[]> {
		const linked = await Promise.all(this._workingDirectories.map(async opened => {
			// Only folders the runtime sees as local paths; virtual workspaces have no real path.
			if (!extUriBiasedIgnorePathCase.isEqual(this._pathToUri(opened.fsPath), opened)) {
				return undefined;
			}
			try {
				const real = this._pathToUri(await this._realpath(opened.fsPath));
				return extUriBiasedIgnorePathCase.isEqual(real, opened) ? undefined : { opened, real };
			} catch {
				return undefined;
			}
		}));
		return linked.filter(entry => entry !== undefined);
	}

	/** Resolves symbolic links in a working-directory path. */
	protected _realpath(path: string): Promise<string> {
		return Promises.realpath(path, { strict: true });
	}

	private async toDirectoryCustomizations(type: ChildCustomizationType, customizations: readonly ChildCustomization[], allDiscoveredDirectories: readonly IDiscoveredDirectory[], result: DirectoryCustomization[]): Promise<void> {
		const discoveredDirectories = allDiscoveredDirectories.filter(d => {
			if (type === CustomizationType.Agent) {
				return d.type === DiscoveredType.Agent;
			}
			if (type === CustomizationType.Rule) {
				return d.type === DiscoveredType.Instruction || d.type === DiscoveredType.AgentInstruction;
			}
			if (type === CustomizationType.Hook) {
				return d.type === DiscoveredType.Hook;
			}
			return d.type === DiscoveredType.Skill;
		});
		const outputDirectories = type === CustomizationType.Skill
			? discoveredDirectories.filter(directory => !discoveredDirectories.some(candidate =>
				!extUriBiasedIgnorePathCase.isEqual(directory.uri, candidate.uri)
				&& extUriBiasedIgnorePathCase.isEqualOrParent(directory.uri, candidate.uri)
			))
			: discoveredDirectories;
		const byParent = new ResourceMap<{ readonly uri: URI; readonly name: string; readonly writable: boolean; readonly children: ChildCustomization[] }>();
		for (const discoveredDirectory of outputDirectories) {
			byParent.set(discoveredDirectory.uri, {
				uri: discoveredDirectory.uri,
				name: discoveredDirectory.name || basename(discoveredDirectory.uri.path),
				writable: discoveredDirectory.writable,
				children: []
			});
		}

		const fixedHookDirectoryUris = type === CustomizationType.Hook
			? new ResourceSet(this._hookWorkingDirectories.flatMap(workingDirectory => workspaceFixedDiscoveryFiles
				.filter(root => root.type === DiscoveredType.Hook)
				.map(root => joinPath(workingDirectory, ...root.path))))
			: undefined;

		const agentInstructionDirectoryUris = new ResourceSet(
			outputDirectories
				.filter(directory => directory.type === DiscoveredType.AgentInstruction)
				.map(directory => directory.uri)
		);

		for (const customization of customizations) {
			if (customization.type !== type) {
				continue;
			}

			const childUri = URI.parse(customization.uri);
			let bestParent = outputDirectories.find(d => extUriBiasedIgnorePathCase.isEqualOrParent(childUri, d.uri));
			if (!bestParent && customization.type === CustomizationType.Rule && customization.alwaysApply && customization.name.match(/\.md$/i)) {
				bestParent = outputDirectories.find(d =>
					d.type === DiscoveredType.AgentInstruction && extUriBiasedIgnorePathCase.isEqualOrParent(childUri, d.uri)
				) ?? outputDirectories.find(d => d.type === DiscoveredType.AgentInstruction);
			}
			if (bestParent) {
				for (const candidate of outputDirectories) {
					if (extUriBiasedIgnorePathCase.isEqualOrParent(childUri, candidate.uri) && candidate.uri.path.length > bestParent.uri.path.length) {
						bestParent = candidate;
					}
				}
			}

			const parentUri = bestParent?.uri ?? uriDirname(childUri);
			let entry = byParent.get(parentUri);
			if (!entry) {
				this._logService.trace(`[SessionCustomizationDiscovery] BUG: customization '${customization.uri}' of type '${customization.type}' is outside discovered directories; creating fallback directory '${parentUri.toString()}'.`);
				entry = {
					uri: parentUri,
					name: basename(parentUri.path),
					writable: true,
					children: []
				};
				byParent.set(parentUri, entry);
			}
			entry.children.push(customization);
		}

		for (const { uri, name, writable, children } of byParent.values()) {
			if (type === CustomizationType.Hook && fixedHookDirectoryUris?.has(uri) && children.length === 0) {
				continue;
			}

			if (type === CustomizationType.Rule && agentInstructionDirectoryUris.has(uri)) {
				const existingChildren: ChildCustomization[] = [];
				for (const child of children) {
					const childUri = URI.parse(child.uri);
					try {
						const stat = await this._fileService.resolve(childUri, { resolveMetadata: true });
						if (stat.isFile) {
							existingChildren.push(child);
						}
					} catch {
						// Ignore missing agent-instruction files; they should not surface.
					}
				}
				if (existingChildren.length === 0) {
					continue;
				}
				children.length = 0;
				children.push(...existingChildren);
			}

			children.sort((a, b) => compareStrings(a.uri, b.uri));
			result.push({
				type: CustomizationType.Directory,
				id: customizationId(uri.toString()),
				uri: uri.toString(),
				name,
				enabled: true,
				contents: type,
				writable,
				load: { kind: CustomizationLoadStatus.Loaded },
				children,
			});
		}
	}


	private _reconcileWatchers(nextWatchRootUris: ResourceMap<IWatchSpec>): void {
		// A link can change targets without changing the requested watch path.
		for (const [rootUri, watcher] of this._watchers.entries()) {
			const next = nextWatchRootUris.get(rootUri);
			if (!next || next.recursive !== watcher.recursive || next.excludeWorktrees !== watcher.excludeWorktrees) {
				watcher.disposable.dispose();
				this._watchers.delete(rootUri);
			}
		}

		for (const [rootUri, next] of nextWatchRootUris.entries()) {
			const existing = this._watchers.get(rootUri);
			if (existing) {
				// Refresh trigger URIs in place; the underlying watcher is unchanged.
				existing.resourcesToWatch.clear();
				for (const [uri, trigger] of next.resourcesToWatch) {
					existing.resourcesToWatch.set(uri, trigger);
				}
				continue;
			}
			try {
				const excludes = next.excludeWorktrees ? [CLAUDE_WORKTREES_DIRECTORY] : [];
				const disposable = this._fileService.watch(rootUri, { recursive: next.recursive, excludes });
				this._watchers.set(rootUri, { ...next, disposable });
			} catch (err) {
				this._logService.warn(`[SessionCustomizationDiscovery] Failed to watch '${rootUri.toString()}': ${err instanceof Error ? err.message : String(err)}`);
			}
		}
	}

	private _disposeAllWatchers(): void {
		for (const watcher of this._watchers.values()) {
			watcher.disposable.dispose();
		}
		this._watchers.clear();
	}

}

/**
 * Resolves `true` if a hook file (`*.json`) exists anywhere under
 * `<workingDirectory>/.github/hooks/`, else `false`; a missing directory is a
 * definitive `false`, but any other IO failure is rethrown so the caller can fail
 * open, and the optional {@link token} aborts the scan.
 */
export async function workspaceDirectoryHasHooks(fileService: IFileService, workingDirectory: URI, token: CancellationToken = CancellationToken.None): Promise<boolean> {
	// Linked to the caller's token so external cancellation aborts the scan, and
	// cancelled internally the moment a hook is found so the remaining parallel
	// branches stop launching further reads.
	const discoveryCts = new CancellationTokenSource(token);
	let found = false;
	const containsHook = async (directory: URI, depth: number): Promise<void> => {
		if (discoveryCts.token.isCancellationRequested) {
			return;
		}
		let stat: IFileStat;
		try {
			stat = await fileService.resolve(directory, { resolveMetadata: false });
		} catch (err) {
			// Ignore failures once we're winding down (a sibling already found a
			// hook, or the caller cancelled). Otherwise treat a missing directory
			// as "no hooks" and surface every other error so the caller fails open.
			if (!discoveryCts.token.isCancellationRequested && toFileOperationResult(err as Error) !== FileOperationResult.FILE_NOT_FOUND) {
				throw err;
			}
			return;
		}
		const children = stat.children ?? [];
		if (children.some(child => child.isFile && child.name.toLowerCase().endsWith(HOOK_FILE_SUFFIX))) {
			found = true;
			discoveryCts.cancel();
			return;
		}
		if (depth >= MAX_HOOKS_RECURSION_DEPTH) {
			return;
		}
		await Promise.all(children
			.filter(child => child.isDirectory)
			.map(child => containsHook(child.resource, depth + 1)));
	};
	try {
		await containsHook(joinPath(workingDirectory, '.github', 'hooks'), 0);
	} finally {
		// Cancel (not merely dispose) so that if a branch threw, sibling scans
		// still in flight wind down instead of leaking outstanding recursive IO
		// on the fail-open error path.
		discoveryCts.dispose(true);
	}
	// A caller-cancelled scan has an unreliable result; signal it rather than
	// reporting a (possibly premature) `false`.
	if (token.isCancellationRequested) {
		throw new CancellationError();
	}
	return found;
}

/**
 * Lists the hook files (`*.json`) anywhere under `<workingDirectory>/.github/hooks/`. A missing directory has none;
 * any other IO failure is rethrown.
 */
export async function listWorkspaceHookFiles(fileService: IFileService, workingDirectory: URI, token: CancellationToken = CancellationToken.None): Promise<URI[]> {
	const files: URI[] = [];
	const collect = async (directory: URI, depth: number): Promise<void> => {
		throwIfCancelled(token);
		let stat: IFileStat;
		try {
			stat = await fileService.resolve(directory, { resolveMetadata: false });
		} catch (err) {
			if (toFileOperationResult(err as Error) !== FileOperationResult.FILE_NOT_FOUND) {
				throw err;
			}
			return;
		}
		const children = stat.children ?? [];
		files.push(...children.filter(child => child.isFile && child.name.toLowerCase().endsWith(HOOK_FILE_SUFFIX)).map(child => child.resource));
		if (depth < MAX_HOOKS_RECURSION_DEPTH) {
			for (const child of children.filter(child => child.isDirectory)) {
				await collect(child.resource, depth + 1);
			}
		}
	};
	await collect(joinPath(workingDirectory, '.github', 'hooks'), 0);
	return files.sort((a, b) => compareStrings(a.toString(), b.toString()));
}
