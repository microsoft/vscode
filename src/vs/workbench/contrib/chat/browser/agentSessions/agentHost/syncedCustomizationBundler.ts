/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Limiter, SequencerByKey } from '../../../../../../base/common/async.js';
import { VSBuffer } from '../../../../../../base/common/buffer.js';
import { CancellationError, isCancellationError } from '../../../../../../base/common/errors.js';
import { Disposable, IDisposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { equals } from '../../../../../../base/common/objects.js';
import { ResourceMap } from '../../../../../../base/common/map.js';
import { basename, dirname, extUri } from '../../../../../../base/common/resources.js';
import { URI } from '../../../../../../base/common/uri.js';
import { hash, hashAsync, StringSHA1 } from '../../../../../../base/common/hash.js';
import { FileOperationResult, FileSystemProviderCapabilities, IFileService, IFileStat, IFileStatWithPartialMetadata, toFileOperationResult } from '../../../../../../platform/files/common/files.js';
import { ILogService } from '../../../../../../platform/log/common/log.js';
import { IMcpServerConfiguration } from '../../../../../../platform/mcp/common/mcpPlatformTypes.js';
import { PromptsType } from '../../../common/promptSyntax/promptTypes.js';
import { AICustomizationSource } from '../../../common/aiCustomizationWorkspaceService.js';
import { toClientPluginMcpDefaultCwdsMeta, toClientPluginStandaloneMeta, type ClientPluginMcpDefaultCwds } from '../../../../../../platform/agentHost/common/meta/clientPluginCustomizationMeta.js';
import { withCustomizationEnablement } from '../../../../../../platform/agentHost/common/customizationEnablement.js';
import { SYNCED_CUSTOMIZATION_EXECUTABLES } from '../../../../../../platform/agentHost/common/agentHostCustomizationUri.js';
import { customizationId, type ClientPluginCustomization } from '../../../../../../platform/agentHost/common/state/sessionState.js';
import { CustomizationEnablementKind, CustomizationType, type CustomizationEnablement, type URI as ProtocolURI } from '../../../../../../platform/agentHost/common/state/protocol/state.js';
import { IAgentHostFileSystemService, SYNCED_CUSTOMIZATION_DISPLAY_NAME, SYNCED_CUSTOMIZATION_SCHEME } from '../../../../../../workbench/services/agentHost/common/agentHostFileSystemService.js';
import { IgnoreFile } from '../../../../../../workbench/services/search/common/ignoreFile.js';

// Re-export so existing consumers don't need to change their import source.
export { SYNCED_CUSTOMIZATION_SCHEME };

const FILE_OPERATION_CONCURRENCY = 10;
const SKILL_DIRECTORY_IGNORE = new IgnoreFile('.git\nnode_modules\n', '/', undefined, true);
const bundleSequencer = new SequencerByKey<string>();
const bundleRootOwners = new WeakMap<IFileService, Map<string, number>>();

const MANIFEST = {
	name: SYNCED_CUSTOMIZATION_DISPLAY_NAME,
	description: 'Customization data synced from VS Code',
};

const STANDALONE_DISPLAY_NAME = 'VS Code Standalone Customizations';

const STANDALONE_MANIFEST = {
	name: STANDALONE_DISPLAY_NAME,
	description: 'Standalone customizations synced from VS Code',
};

/**
 * Maps a {@link PromptsType} to the default plugin directory where that
 * component type is stored. This mirrors the layout used by the Open Plugin
 * format adapter in `agentPluginServiceImpl.ts`.
 *
 * Hooks are omitted — bundling hooks requires merging into `hooks/hooks.json`
 * which is deferred to a follow-up.
 */
function pluginDirForType(type: PromptsType): string | undefined {
	switch (type) {
		case PromptsType.instructions: return 'rules';
		case PromptsType.prompt: return 'commands';
		case PromptsType.agent: return 'agents';
		case PromptsType.skill: return 'skills';
		case PromptsType.hook: return undefined; // TODO: hooks require JSON merging
	}
}

type QueueFileOperation = <T>(operation: () => Promise<T>) => Promise<T>;

/** Cancels queued operations on disposal while allowing already-started operations to settle. */
class DrainingFileOperationLimiter implements IDisposable {

	private readonly _limiter = new Limiter<unknown>(FILE_OPERATION_CONCURRENCY);
	private _isDisposed = false;

	queue<T>(operation: () => Promise<T>): Promise<T> {
		if (this._isDisposed) {
			return Promise.reject(new CancellationError());
		}
		return this._limiter.queue(async () => {
			if (this._isDisposed) {
				throw new CancellationError();
			}
			return operation();
		}) as Promise<T>;
	}

	dispose(): void {
		if (this._isDisposed) {
			return;
		}
		this._isDisposed = true;
		void this._disposeWhenIdle();
	}

	private async _disposeWhenIdle(): Promise<void> {
		await this._limiter.whenIdle();
		this._limiter.dispose();
	}
}

async function collectDirectoryFiles(fileService: IFileService, logService: ILogService, root: URI, directory: URI, queueFileOperation: QueueFileOperation, parentIgnore?: IgnoreFile): Promise<IFileStatWithPartialMetadata[]> {
	const stat = await queueFileOperation(() => fileService.resolve(directory));
	const ignore = await readSkillDirectoryIgnore(fileService, logService, root, directory, stat.children, queueFileOperation, parentIgnore);
	const children = (await Promise.all((stat.children ?? []).map(async child => {
		try {
			return await queueFileOperation(() => fileService.stat(child.resource));
		} catch (error) {
			if (isCancellationError(error)) {
				throw error;
			}
			logService.trace('[SyncedCustomizationBundler] Failed to stat skill resource', child.resource.toString(), error);
			return undefined;
		}
	}))).filter((child): child is IFileStatWithPartialMetadata => child !== undefined);
	const files = await Promise.all(children.map(async child => {
		const relativePath = extUri.relativePath(root, child.resource);
		if (relativePath === undefined) {
			throw new Error(`Unable to resolve skill resource path: ${child.resource.toString()}`);
		}
		// Checked separately so a skill's negated ignore rules cannot re-include these.
		const path = `/${relativePath}`;
		if (child.isSymbolicLink || !SKILL_DIRECTORY_IGNORE.isPathIncludedInTraversal(path, child.isDirectory) || (ignore && !ignore.isPathIncludedInTraversal(path, child.isDirectory))) {
			return [];
		}
		if (child.isDirectory) {
			return collectDirectoryFiles(fileService, logService, root, child.resource, queueFileOperation, ignore);
		}
		return child.isFile ? [child] : [];
	}));
	return files.flat();
}

/**
 * Layers a `.gitignore` found in {@link directory} on top of {@link parent},
 * so data a skill keeps next to its instructions (caches, build output) is
 * not synced to agent hosts. Rules match case-insensitively only when the
 * source file system is case-insensitive.
 */
async function readSkillDirectoryIgnore(fileService: IFileService, logService: ILogService, root: URI, directory: URI, children: readonly IFileStat[] | undefined, queueFileOperation: QueueFileOperation, parent: IgnoreFile | undefined): Promise<IgnoreFile | undefined> {
	const ignoreCase = !fileService.hasCapability(directory, FileSystemProviderCapabilities.PathCaseSensitive);
	const gitignore = children?.find(child => (ignoreCase ? child.name.toLowerCase() : child.name) === '.gitignore' && child.isFile && !child.isSymbolicLink);
	if (!gitignore) {
		return parent;
	}
	const relativeDirectory = extUri.relativePath(root, directory);
	if (relativeDirectory === undefined) {
		return parent;
	}
	try {
		const content = await queueFileOperation(() => fileService.readFile(gitignore.resource));
		return new IgnoreFile(content.value.toString(), `/${relativeDirectory}`, parent, ignoreCase);
	} catch (error) {
		if (isCancellationError(error)) {
			throw error;
		}
		logService.trace('[SyncedCustomizationBundler] Failed to read skill .gitignore', gitignore.resource.toString(), error);
		return parent;
	}
}

export interface ISyncableFile {
	readonly uri: URI;
	readonly type: PromptsType;
	/** Inline content for client-authored rules that have no source file. */
	readonly content?: string;
	/**
	 * Where this file originally came from (extension, plugin, built-in, ...).
	 * Optional because it is only used to populate the provenance reverse map;
	 * files without it simply have no recoverable {@link ISyncedCustomizationOrigin}.
	 */
	readonly source?: AICustomizationSource;
	/** Identifier of the contributing extension, when {@link source} is `extension`. */
	readonly extensionId?: string;
	/** Display name of the contributing extension, when {@link source} is `extension`. */
	readonly extensionLabel?: string;
	/** Root URI of the contributing plugin, when {@link source} is `plugin`. */
	readonly pluginUri?: URI;
}

/**
 * Describes where a file bundled into the synthetic plugin originally came
 * from. The bundle flattens files from many different sources (extensions,
 * plugins, built-ins) into a single in-memory plugin, which erases their
 * provenance. {@link SyncedCustomizationBundler.getOrigin} lets consumers
 * recover it by mapping a synced (destination) URI back to this record.
 */
export interface ISyncedCustomizationOrigin {
	/** The source file URI, or the bundled URI for client-authored content without a source file. */
	readonly uri: URI;
	/** Where the file originally came from (extension, plugin, built-in, ...). */
	readonly source: AICustomizationSource;
	/** Identifier of the contributing extension, when {@link source} is `extension`. */
	readonly extensionId?: string;
	/** Display name of the contributing extension, when {@link source} is `extension`. */
	readonly extensionLabel?: string;
	/** Root URI of the contributing plugin, when {@link source} is `plugin`. */
	readonly pluginUri?: URI;
}

/**
 * An MCP server configured directly in VS Code (i.e. not contributed by an
 * agent plugin) that should be bundled into the synthetic plugin so the
 * agent host can launch it.
 */
export interface ISyncableMcpServer {
	readonly name: string;
	readonly configuration: IMcpServerConfiguration;
	readonly defaultCwd?: URI;
	readonly enablement: readonly CustomizationEnablement[];
}

export interface ISyncedCustomizationBundlerOptions {
	/** Separates colliding agent filenames without changing paths for uniquely named agents. */
	readonly preserveAgentFileCollisions?: boolean;
	/**
	 * Bundles standalone customizations: user and workspace skills and agents,
	 * and the MCP servers that VS Code forwards. The bundle is marked so that a
	 * host does not deliver its contents as plugin-provided, which lets the
	 * runtime apply `strictPluginOnlyCustomization` to them.
	 */
	readonly standalone?: boolean;
}

interface IBundleResult {
	readonly ref: ClientPluginCustomization;
}

/**
 * Bundles individual customization files into a synthetic Open Plugin
 * backed by an in-memory filesystem.
 *
 * Each bundler instance is namespaced by its authority string so that
 * multiple agent workspace scopes can coexist under the same scheme without
 * conflicts.
 * The plugin is mounted at `vscode-synced-customization:///{authority}/`
 * and structured as:
 *
 * ```
 * .plugin/plugin.json
 * .mcp.json        ← MCP servers configured in VS Code
 * rules/          ← instruction files
 * commands/       ← prompt files
 * agents/         ← agent files, optionally namespaced when filenames collide
 * skills/         ← skill directories
 * ```
 *
 * The bundler computes a content-based nonce so the agent host can
 * skip re-loading when nothing has changed.
 *
 * A standalone bundler ({@link ISyncedCustomizationBundlerOptions.standalone})
 * carries standalone customizations separately from other synced content, so
 * the host can keep them out of plugin delivery.
 */
export class SyncedCustomizationBundler extends Disposable {

	private readonly _fileOperationLimiter = this._register(new DrainingFileOperationLimiter());
	private readonly _authority: string;
	private readonly _standalone: boolean;
	private readonly _preserveAgentFileCollisions: boolean;
	private _lastNonce: string | undefined;
	private _lastRef: IBundleResult | undefined;
	private _isDisposed = false;
	/** Maps a synced (destination) URI string back to its original source location. Rebuilt on every {@link bundle}. */
	private _originByDest = new ResourceMap<ISyncedCustomizationOrigin>();

	constructor(
		authority: string,
		options: ISyncedCustomizationBundlerOptions | undefined,
		@IFileService private readonly _fileService: IFileService,
		@IAgentHostFileSystemService agentHostFileSystemService: IAgentHostFileSystemService,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
		this._authority = authority;
		this._standalone = options?.standalone === true;
		this._preserveAgentFileCollisions = options?.preserveAgentFileCollisions === true;
		agentHostFileSystemService.ensureSyncedCustomizationProvider();
		this._register(this._acquireBundleRoot());
	}

	/**
	 * Root URI of the virtual plugin directory for this bundler.
	 * The authority is encoded into the path (not the URI authority) because
	 * {@link InMemoryFileSystemProvider} only routes by path.
	 */
	get rootUri(): URI {
		return URI.from({ scheme: SYNCED_CUSTOMIZATION_SCHEME, path: `/${this._authority}` });
	}

	private _acquireBundleRoot(): IDisposable {
		let owners = bundleRootOwners.get(this._fileService);
		if (!owners) {
			owners = new Map();
			bundleRootOwners.set(this._fileService, owners);
		}
		const rootOwners = owners;
		rootOwners.set(this._authority, (rootOwners.get(this._authority) ?? 0) + 1);
		return toDisposable(() => {
			const remaining = rootOwners.get(this._authority)! - 1;
			if (remaining > 0) {
				rootOwners.set(this._authority, remaining);
				return;
			}
			rootOwners.delete(this._authority);
			// Wait for writes to finish, and preserve a live replacement using the same root.
			void bundleSequencer.queue(this._authority, async () => {
				if (rootOwners.has(this._authority)) {
					return;
				}
				try {
					await this._fileService.del(this.rootUri, { recursive: true });
				} catch (error) {
					if (toFileOperationResult(error) !== FileOperationResult.FILE_NOT_FOUND) {
						this._logService.warn('[SyncedCustomizationBundler] Failed to remove disposed bundle', error);
					}
				}
			});
		});
	}

	private _queueFileOperation<T>(operation: () => Promise<T>): Promise<T> {
		this._throwIfDisposed();
		return this._fileOperationLimiter.queue(operation);
	}

	private _throwIfDisposed(): void {
		if (this._isDisposed) {
			throw new CancellationError();
		}
	}

	/**
	 * Bundles the given files and MCP servers into the in-memory plugin
	 * filesystem.
	 *
	 * Overwrites any previous bundle content. Returns a {@link ClientPluginCustomization}
	 * pointing at the virtual plugin directory with a content-based nonce.
	 *
	 * @returns The bundle result, or `undefined` if there is nothing to sync.
	 */
	async bundle(files: readonly ISyncableFile[], mcpServers: readonly ISyncableMcpServer[] = []): Promise<IBundleResult | undefined> {
		this._throwIfDisposed();
		try {
			const result = await bundleSequencer.queue(this._authority, () => this._bundle(files, mcpServers));
			this._throwIfDisposed();
			return result;
		} catch (error) {
			this._throwIfDisposed();
			throw error;
		}
	}

	private async _bundle(files: readonly ISyncableFile[], mcpServers: readonly ISyncableMcpServer[]): Promise<IBundleResult | undefined> {
		this._throwIfDisposed();
		const syncable = files.filter(f => pluginDirForType(f.type) !== undefined);
		if (syncable.length === 0 && mcpServers.length === 0) {
			return undefined;
		}

		const agentFileCounts = new Map<string, number>();
		if (this._preserveAgentFileCollisions) {
			for (const file of syncable) {
				if (file.type === PromptsType.agent) {
					const name = basename(file.uri).toLowerCase();
					agentFileCounts.set(name, (agentFileCounts.get(name) ?? 0) + 1);
				}
			}
		}
		const entries: { sourceUri: URI; destUri: URI; hashKey: string; content?: string; executable?: boolean }[] = [];
		const agentPaths: string[] = [];
		const originByDest = new ResourceMap<ISyncedCustomizationOrigin>();
		const addEntry = (file: ISyncableFile, sourceUri: URI, destUri: URI, hashKey: string, executable?: boolean): void => {
			entries.push({ sourceUri, destUri, hashKey, content: file.content, executable });
			if (file.source !== undefined) {
				originByDest.set(destUri, {
					uri: file.content === undefined ? sourceUri : destUri,
					source: file.source,
					extensionId: file.extensionId,
					extensionLabel: file.extensionLabel,
					pluginUri: file.pluginUri,
				});
			}
		};
		await Promise.all(syncable.map(async file => {
			const dir = pluginDirForType(file.type)!;
			const fileName = basename(file.uri);

			// Skills are conventionally directories containing SKILL.md.
			// The file locator returns the SKILL.md URI, so basename is
			// always "SKILL.md" — which would cause every skill to collide.
			// Preserve the directory structure: skills/{skillName}/SKILL.md.
			if (file.type === PromptsType.skill && fileName.toLowerCase() === 'skill.md') {
				const skillRoot = dirname(file.uri);
				const skillDirName = basename(skillRoot);
				const sources = await collectDirectoryFiles(this._fileService, this._logService, skillRoot, skillRoot, operation => this._queueFileOperation(operation));
				addEntry(file, file.uri, URI.joinPath(this.rootUri, dir, skillDirName, fileName), `${dir}/${skillDirName}/${fileName}`, sources.find(source => extUri.isEqual(source.resource, file.uri))?.executable);
				for (const source of sources) {
					if (extUri.isEqual(source.resource, file.uri)) {
						continue;
					}
					const relativePath = extUri.relativePath(skillRoot, source.resource);
					if (relativePath === undefined) {
						throw new Error(`Unable to resolve skill resource path: ${source.resource.toString()}`);
					}
					addEntry(
						file,
						source.resource,
						URI.joinPath(this.rootUri, dir, skillDirName, relativePath),
						`${dir}/${skillDirName}/${relativePath}`,
						source.executable,
					);
				}
			} else if (file.type === PromptsType.agent && (agentFileCounts.get(fileName.toLowerCase()) ?? 0) > 1) {
				const sourceHash = new StringSHA1();
				sourceHash.update(file.uri.toString());
				const path = `${dir}/${sourceHash.digest()}/${fileName}`;
				agentPaths.push(`./${path}`);
				addEntry(file, file.uri, URI.joinPath(this.rootUri, path), path);
			} else {
				addEntry(file, file.uri, URI.joinPath(this.rootUri, dir, fileName), `${dir}/${fileName}`);
			}
		}));
		this._throwIfDisposed();

		// Write MCP servers into `.mcp.json`. The agent host's Open Plugin
		// adapter reads this file relative to the plugin root. Servers are
		// sorted by name so the serialized content (and nonce) is stable.
		let mcpContent: string | undefined;
		let mcpDefaultCwds: ClientPluginMcpDefaultCwds | undefined;
		const childEnablement: Record<string, CustomizationEnablement[]> = {};
		if (mcpServers.length > 0) {
			const servers: Record<string, IMcpServerConfiguration> = {};
			const defaultCwds: Record<string, URI | null> = {};
			for (const server of [...mcpServers].sort((a, b) => a.name.localeCompare(b.name))) {
				// Deliberately retain disabled servers: step 4's host gate must
				// apply childEnablement before the SDK discovers this `.mcp.json`.
				servers[server.name] = server.configuration;
				defaultCwds[server.name] = server.defaultCwd ?? null;
				childEnablement[server.name] = server.enablement.slice();
			}
			mcpDefaultCwds = defaultCwds;
			mcpContent = JSON.stringify({ mcpServers: servers }, null, '\t');
		}

		// Same-size edits can preserve mtime, so metadata cannot replace a content check.
		const fileContents = await Promise.all(entries.map(async entry => ({
			destUri: entry.destUri,
			hashKey: entry.hashKey,
			content: entry.content !== undefined ? VSBuffer.fromString(entry.content) : (await this._queueFileOperation(() => this._fileService.readFile(entry.sourceUri))).value,
		})));
		this._throwIfDisposed();

		const contentHashParts = await Promise.all(fileContents.map(async entry => `${entry.hashKey}:${await hashAsync(entry.content)}`));
		const executableFiles = JSON.stringify(entries.filter(entry => entry.executable).map(entry => entry.hashKey).sort());
		contentHashParts.push(`${SYNCED_CUSTOMIZATION_EXECUTABLES}:${executableFiles}`);
		if (mcpContent !== undefined) {
			contentHashParts.push(`.mcp.json:${mcpContent}`);
		}
		if (mcpDefaultCwds !== undefined) {
			contentHashParts.push(`mcpDefaultCwds:${JSON.stringify(toClientPluginMcpDefaultCwdsMeta(mcpDefaultCwds))}`);
		}
		contentHashParts.sort();
		const nonce = String(hash(contentHashParts.join('\n')));
		this._throwIfDisposed();

		if (nonce === this._lastNonce && this._lastRef) {
			return this._reuseLastBundle(this._lastRef, originByDest, childEnablement, mcpServers.length > 0);
		}

		this._lastNonce = undefined;
		this._lastRef = undefined;
		this._originByDest.clear();

		// Delete the previous tree for this authority, preserving other authorities
		try {
			await this._fileService.del(this.rootUri, { recursive: true });
		} catch {
			// Directory may not exist on first bundle
		}

		// Write the manifest
		this._throwIfDisposed();
		const manifestUri = URI.joinPath(this.rootUri, '.plugin', 'plugin.json');
		await this._fileService.writeFile(manifestUri, VSBuffer.fromString(JSON.stringify({
			...(this._standalone ? STANDALONE_MANIFEST : MANIFEST),
			...(agentPaths.length > 0 ? { agents: agentPaths.sort() } : {}),
		}, null, '\t')));
		await this._fileService.writeFile(URI.joinPath(this.rootUri, SYNCED_CUSTOMIZATION_EXECUTABLES), VSBuffer.fromString(executableFiles));

		// Write each source file into the correct plugin directory.
		for (const entry of fileContents) {
			this._throwIfDisposed();
			await this._fileService.writeFile(entry.destUri, entry.content);
		}

		// Write MCP servers into `.mcp.json`. The agent host's Open Plugin
		// adapter reads this file relative to the plugin root.
		if (mcpContent !== undefined) {
			this._throwIfDisposed();
			const mcpUri = URI.joinPath(this.rootUri, '.mcp.json');
			await this._fileService.writeFile(mcpUri, VSBuffer.fromString(mcpContent));
		}

		this._throwIfDisposed();
		this._originByDest = originByDest;
		this._lastNonce = nonce;

		const rootUriString = this.rootUri.toString() as ProtocolURI;
		const meta = this._toMeta(mcpDefaultCwds);
		const result: IBundleResult = {
			ref: {
				type: CustomizationType.Plugin,
				id: customizationId(rootUriString),
				uri: rootUriString,
				name: this._standalone ? STANDALONE_DISPLAY_NAME : SYNCED_CUSTOMIZATION_DISPLAY_NAME,
				nonce,
				...(meta ? { _meta: meta } : {}),
				enablement: withCustomizationEnablement(undefined, CustomizationEnablementKind.Global, {
					kind: CustomizationEnablementKind.Global,
					enabled: true,
				}),
				...(mcpServers.length > 0 ? { childEnablement } : {}),
			},
		};
		this._lastRef = result;
		return result;
	}

	private _toMeta(mcpDefaultCwds: ClientPluginMcpDefaultCwds | undefined): Record<string, unknown> | undefined {
		if (!this._standalone && !mcpDefaultCwds) {
			return undefined;
		}
		return {
			...(this._standalone ? toClientPluginStandaloneMeta() : {}),
			...(mcpDefaultCwds ? toClientPluginMcpDefaultCwdsMeta(mcpDefaultCwds) : {}),
		};
	}

	private _reuseLastBundle(lastRef: IBundleResult, originByDest: ResourceMap<ISyncedCustomizationOrigin>, childEnablement: Record<string, CustomizationEnablement[]>, hasMcpServers: boolean): IBundleResult {
		this._originByDest = originByDest;
		if (hasMcpServers && !equals(childEnablement, lastRef.ref.childEnablement)) {
			this._lastRef = {
				ref: {
					...lastRef.ref,
					childEnablement,
				},
			};
			return this._lastRef;
		}
		return lastRef;
	}

	/**
	 * Returns the last computed nonce, or `undefined` if no bundle has been created.
	 */
	get lastNonce(): string | undefined {
		return this._lastNonce;
	}

	isBundledMcpServer(pluginUri: string, serverName: string): boolean {
		return this._lastRef?.ref.uri === pluginUri
			&& Object.hasOwn(this._lastRef.ref.childEnablement ?? {}, serverName);
	}

	/**
	 * Recovers the original provenance of a file that was flattened into the
	 * synthetic bundle, given its synced (destination) URI. Returns `undefined`
	 * for URIs that are not part of the most recent bundle.
	 */
	getOrigin(syncedUri: URI): ISyncedCustomizationOrigin | undefined {
		return this._originByDest.get(syncedUri);
	}

	/** Finds the bundled URI for a source file in the most recent bundle. */
	getSyncedUri(sourceUri: URI): URI | undefined {
		for (const [destination, origin] of this._originByDest) {
			if (extUri.isEqual(origin.uri, sourceUri)) {
				return destination;
			}
		}
		return undefined;
	}

	override dispose(): void {
		if (this._isDisposed) {
			return;
		}
		this._isDisposed = true;
		super.dispose();
	}
}
