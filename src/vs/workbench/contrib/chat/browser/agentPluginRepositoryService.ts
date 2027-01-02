/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Action } from '../../../../base/common/actions.js';
import { SequencerByKey } from '../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { CancellationError, isCancellationError } from '../../../../base/common/errors.js';
import { StringSHA1 } from '../../../../base/common/hash.js';
import { Lazy } from '../../../../base/common/lazy.js';
import { revive } from '../../../../base/common/marshalling.js';
import { Schemas } from '../../../../base/common/network.js';
import { dirname, getComparisonKey, isEqual, isEqualOrParent, joinPath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IWorkbenchEnvironmentService } from '../../../services/environment/common/environmentService.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { isGitObjectId } from '../../../../platform/git/common/gitObjectId.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { IProgressService, ProgressLocation } from '../../../../platform/progress/common/progress.js';
import { NotificationTelemetryId } from '../../../../platform/notification/common/notificationTelemetry.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IUserDataProfileService } from '../../../services/userDataProfile/common/userDataProfile.js';
import type { Dto } from '../../../services/extensions/common/proxyIdentifier.js';
import { IAgentPluginRepositoryService, IEnsureRepositoryOptions, IPullRepositoryOptions } from '../common/plugins/agentPluginRepositoryService.js';
import { getPluginCacheUri, validatePluginCacheUri } from '../common/plugins/marketplaceReference.js';
import { checkPluginSourceSupported, IMarketplacePlugin, IMarketplaceReference, IPluginSourceDescriptor, MarketplaceReferenceKind, MarketplaceType, PluginSourceKind } from '../common/plugins/pluginMarketplaceService.js';
import { IPluginSource } from '../common/plugins/pluginSource.js';
import { IPluginGitService } from '../common/plugins/pluginGitService.js';
import { GitHubPluginSource, GitUrlPluginSource, NpmPluginSource, PipPluginSource, RelativePathPluginSource } from './pluginSources.js';
import { IProductService } from '../../../../platform/product/common/productService.js';
import { IPathService } from '../../../services/path/common/pathService.js';

const MARKETPLACE_INDEX_STORAGE_KEY = 'chat.plugins.marketplaces.index.v1';
const MARKETPLACE_VARIANT_CACHE_SEGMENT = '.marketplace-repositories';

interface IMarketplaceIndexEntry {
	repositoryUri: URI;
	marketplaceType?: MarketplaceType;
	lastRefreshedAt?: number;
}

type IStoredMarketplaceIndex = Dto<Record<string, IMarketplaceIndexEntry>>;

export class AgentPluginRepositoryService implements IAgentPluginRepositoryService {
	declare readonly _serviceBrand: undefined;
	agentPluginsHome: URI;
	private _cacheRoot: URI;
	private readonly _legacyCacheRoot: URI;
	private readonly _marketplaceIndex = new Lazy<Map<string, IMarketplaceIndexEntry>>(() => this._loadMarketplaceIndex());
	private readonly _pluginSources: ReadonlyMap<PluginSourceKind, IPluginSource>;
	private readonly _cloneSequencer = new SequencerByKey<string>();
	private readonly _migrationDone: Promise<void>;

	constructor(
		@ICommandService private readonly _commandService: ICommandService,
		@IWorkbenchEnvironmentService environmentService: IWorkbenchEnvironmentService,
		@IFileService private readonly _fileService: IFileService,
		@IInstantiationService instantiationService: IInstantiationService,
		@ILogService private readonly _logService: ILogService,
		@INotificationService private readonly _notificationService: INotificationService,
		@IPluginGitService private readonly _pluginGit: IPluginGitService,
		@IProgressService private readonly _progressService: IProgressService,
		@IStorageService private readonly _storageService: IStorageService,
		@IUserDataProfileService userDataProfileService: IUserDataProfileService,
		@IProductService private readonly _productService: IProductService,
		@IPathService private readonly _pathService: IPathService,
	) {
		// On native, use the well-known ~/{dataFolderName}/agent-plugins/ path
		// so that external tools can discover it. On web, fall back to the
		// internal cache location.
		this.agentPluginsHome = userDataProfileService.currentProfile.agentPluginsHome;
		const legacyCacheRoot = joinPath(environmentService.cacheHome, 'agentPlugins');
		this._legacyCacheRoot = legacyCacheRoot;
		const oldCacheRoot = environmentService.cacheHome.scheme === 'file'
			? legacyCacheRoot
			: this.agentPluginsHome;
		this._cacheRoot = this.agentPluginsHome;
		this._migrationDone = this._resolveRemoteHome(environmentService).then(() => {
			if (!environmentService.remoteAuthority && !isEqual(oldCacheRoot, this.agentPluginsHome)) {
				return this._migrateDirectory(oldCacheRoot);
			}
			return Promise.resolve();
		});

		// Build per-kind source repository map via instantiation service so
		// each repository can inject its own dependencies.
		this._pluginSources = new Map<PluginSourceKind, IPluginSource>([
			[PluginSourceKind.RelativePath, new RelativePathPluginSource()],
			[PluginSourceKind.GitHub, instantiationService.createInstance(GitHubPluginSource)],
			[PluginSourceKind.GitUrl, instantiationService.createInstance(GitUrlPluginSource)],
			[PluginSourceKind.Npm, instantiationService.createInstance(NpmPluginSource)],
			[PluginSourceKind.Pip, instantiationService.createInstance(PipPluginSource)],
		]);
	}
	get whenReady(): Promise<void> {
		return this._migrationDone;
	}
	private async _resolveRemoteHome(environmentService: IWorkbenchEnvironmentService): Promise<void> {
		if (environmentService.remoteAuthority) {
			const remoteUserHome = await this._pathService.userHome();
			this.agentPluginsHome = joinPath(remoteUserHome, this._productService.dataFolderName, 'agent-plugins');
			this._cacheRoot = this.agentPluginsHome;
		}
	}
	getPluginSource(kind: PluginSourceKind): IPluginSource {
		checkPluginSourceSupported(kind);
		const repo = this._pluginSources.get(kind);
		if (!repo) {
			throw new Error(`No source repository registered for kind '${kind}'`);
		}
		return repo;
	}

	getRepositoryUri(marketplace: IMarketplaceReference, marketplaceType?: MarketplaceType): URI {
		if (marketplace.kind === MarketplaceReferenceKind.LocalFileUri && marketplace.localRepositoryUri) {
			return marketplace.localRepositoryUri;
		}

		const indexed = this._getIndexedRepositoryUri(marketplace);
		if (indexed) {
			return indexed;
		}

		return this._getRepoCacheDirForReference(marketplace);
	}

	getPluginInstallUri(plugin: IMarketplacePlugin): URI {
		if (plugin.sourceDescriptor.kind !== PluginSourceKind.RelativePath) {
			return this.getPluginSourceInstallUri(plugin.sourceDescriptor);
		}
		const repoDir = this.getRepositoryUri(plugin.marketplaceReference, plugin.marketplaceType);
		const normalizedSource = plugin.source.trim().replace(/^\.?\/+|\/+$/g, '');
		const pluginDir = normalizedSource ? joinPath(repoDir, normalizedSource) : repoDir;
		if (!isEqualOrParent(pluginDir, repoDir)) {
			throw new Error(`Invalid plugin source path '${plugin.source}'`);
		}
		return pluginDir;
	}

	async ensureRepository(marketplace: IMarketplaceReference, options?: IEnsureRepositoryOptions): Promise<URI> {
		await this._migrationDone;
		const repoDir = this.getRepositoryUri(marketplace, options?.marketplaceType);
		return this._cloneSequencer.queue(this._getRepositoryOperationKey(marketplace, repoDir), async () => {
			if (marketplace.kind === MarketplaceReferenceKind.LocalFileUri) {
				if (await this._fileService.exists(repoDir)) {
					return repoDir;
				}
				throw new Error(`Local marketplace repository does not exist: ${repoDir.fsPath}`);
			}

			return this._ensureRemoteRepository(marketplace, options);
		});
	}

	private async _ensureRemoteRepository(marketplace: IMarketplaceReference, options: IEnsureRepositoryOptions | undefined): Promise<URI> {
		const indexedRepoDir = this._getIndexedRepositoryUri(marketplace);
		const primaryRepoDir = this._getRepoCacheDirForReference(marketplace);
		const fallbackRepoDir = marketplace.ref || this._getCaseSensitiveGitCacheDir(marketplace) ? undefined : this._getMarketplaceVariantCacheDir(marketplace, 'default');
		const candidates: URI[] = [];
		const candidateKeys = new Set<string>();
		for (const candidate of [indexedRepoDir, primaryRepoDir, fallbackRepoDir]) {
			if (!candidate) {
				continue;
			}
			const key = getComparisonKey(candidate);
			if (!candidateKeys.has(key)) {
				candidateKeys.add(key);
				candidates.push(candidate);
			}
		}

		for (const repoDir of candidates) {
			this._throwIfCancelled(options?.token);
			const repoExists = await this._fileService.exists(repoDir);
			const repositoryIsValid = repoExists && await this._isValidRepository(repoDir, marketplace);
			this._throwIfCancelled(options?.token);
			if (repositoryIsValid) {
				const refreshedAt = this._isRefreshDue(marketplace, options)
					? await this._refreshRepository(repoDir, marketplace, options?.token)
					: undefined;
				this._updateMarketplaceIndex(marketplace, repoDir, options?.marketplaceType, refreshedAt);
				return repoDir;
			}

			if (indexedRepoDir && isEqual(repoDir, indexedRepoDir)) {
				this._removeMarketplaceIndex(marketplace);
			}

			const managedRepoDir = isEqual(repoDir, primaryRepoDir) || (!!fallbackRepoDir && isEqual(repoDir, fallbackRepoDir));
			if (!managedRepoDir) {
				continue;
			}

			if (repoExists) {
				const deleteOptions = await this._getRepositoryCacheDeleteOptions(repoDir, marketplace, primaryRepoDir);
				if (!deleteOptions) {
					this._logService.warn(`[AgentPluginRepositoryService] Preserving invalid repository cache '${repoDir.toString()}' and trying an isolated cache location`);
					continue;
				}
				this._throwIfCancelled(options?.token);
				try {
					await this._fileService.del(repoDir, deleteOptions);
				} catch (error) {
					this._logService.warn(`[AgentPluginRepositoryService] Failed to remove invalid repository cache '${repoDir.toString()}'; trying an isolated cache location:`, error);
					continue;
				}
			}

			const progressTitle = options?.progressTitle ?? localize('preparingMarketplace', "Preparing plugin marketplace '{0}'...", marketplace.displayLabel);
			const failureLabel = options?.failureLabel ?? marketplace.displayLabel;
			await this._cloneRepository(repoDir, marketplace.cloneUrl, progressTitle, failureLabel, marketplace.ref, options?.token);
			this._updateMarketplaceIndex(marketplace, repoDir, options?.marketplaceType, Date.now());
			return repoDir;
		}

		throw new Error(`No safe cache location is available for marketplace '${marketplace.displayLabel}'`);
	}

	private _getRepositoryOperationKey(marketplace: IMarketplaceReference, repoDir: URI): string {
		if (marketplace.kind === MarketplaceReferenceKind.LocalFileUri || this._getCaseSensitiveGitCacheDir(marketplace)) {
			return getComparisonKey(repoDir);
		}

		const cacheSegments = marketplace.ref ? marketplace.cacheSegments.slice(0, -1) : marketplace.cacheSegments;
		return getComparisonKey(joinPath(this._cacheRoot, ...cacheSegments));
	}

	private async _isValidRepository(repoDir: URI, marketplace: IMarketplaceReference): Promise<boolean> {
		if (marketplace.kind === MarketplaceReferenceKind.LocalFileUri) {
			return true;
		}

		if (repoDir.scheme === Schemas.file && !await this._fileService.exists(joinPath(repoDir, '.git'))) {
			this._logService.warn(`[AgentPluginRepositoryService] Invalid repository cache without Git metadata '${repoDir.toString()}'`);
			return false;
		}

		try {
			await this._pluginGit.revParse(repoDir, 'HEAD');
			return true;
		} catch (error) {
			this._logService.warn(`[AgentPluginRepositoryService] Invalid repository cache '${repoDir.toString()}':`, error);
			return false;
		}
	}

	private async _getRepositoryCacheDeleteOptions(repoDir: URI, marketplace: IMarketplaceReference, primaryRepoDir: URI): Promise<{ recursive: boolean; useTrash: false } | undefined> {
		if (!isEqualOrParent(repoDir, this._cacheRoot) || isEqual(repoDir, this._cacheRoot)) {
			return undefined;
		}
		const stat = await this._fileService.resolve(repoDir);
		if (!stat.isDirectory || stat.isSymbolicLink) {
			return undefined;
		}
		if (marketplace.ref || !isEqual(repoDir, primaryRepoDir)) {
			return { recursive: true, useTrash: false };
		}

		return stat.children?.length === 0
			? { recursive: false, useTrash: false }
			: undefined;
	}

	private _throwIfCancelled(token: CancellationToken | undefined): void {
		if (token?.isCancellationRequested) {
			throw new CancellationError();
		}
	}

	private _getIndexedRepositoryUri(marketplace: IMarketplaceReference): URI | undefined {
		const indexed = this._marketplaceIndex.value.get(marketplace.canonicalId);
		if (!indexed?.repositoryUri) {
			return undefined;
		}
		const caseSensitiveCacheDir = this._getCaseSensitiveGitCacheDir(marketplace);
		if (caseSensitiveCacheDir && !isEqual(indexed.repositoryUri, caseSensitiveCacheDir)) {
			this._logService.warn(`[AgentPluginRepositoryService] Discarding ambiguous legacy Git marketplace cache for ${marketplace.displayLabel}`);
			this._removeMarketplaceIndex(marketplace);
			return undefined;
		}
		let validationError: unknown;
		for (const root of [this._cacheRoot, this._legacyCacheRoot]) {
			try {
				return validatePluginCacheUri(root, indexed.repositoryUri);
			} catch (error) {
				validationError = error;
			}
		}
		this._logService.warn(`[AgentPluginRepositoryService] Discarding invalid cached marketplace location for ${marketplace.displayLabel}`, validationError);
		this._removeMarketplaceIndex(marketplace);
		return undefined;
	}

	/**
	 * Whether an existing clone is stale enough to warrant a silent pull.
	 * Local (user-owned) directories and SHA-pinned refs are never refreshed.
	 */
	private _isRefreshDue(marketplace: IMarketplaceReference, options: IEnsureRepositoryOptions | undefined): boolean {
		const refreshIfOlderThanMs = options?.refreshIfOlderThanMs;
		if (refreshIfOlderThanMs === undefined || options?.token?.isCancellationRequested) {
			return false;
		}

		if (marketplace.kind === MarketplaceReferenceKind.LocalFileUri || isGitObjectId(marketplace.ref ?? '')) {
			return false;
		}

		const lastRefreshedAt = this._marketplaceIndex.value.get(marketplace.canonicalId)?.lastRefreshedAt;
		return lastRefreshedAt === undefined || Date.now() - lastRefreshedAt >= refreshIfOlderThanMs;
	}

	/**
	 * Silently pulls an existing clone, never throwing — a marketplace that
	 * cannot be refreshed still serves its cached contents.
	 *
	 * Returns the timestamp to record as the last refresh attempt, or
	 * `undefined` when the pull was cancelled so that cancellation does not
	 * suppress the next attempt. Genuine failures are recorded, otherwise an
	 * unreachable remote would be retried on every single fetch.
	 */
	private async _refreshRepository(repoDir: URI, marketplace: IMarketplaceReference, token: CancellationToken | undefined): Promise<number | undefined> {
		try {
			await this._pluginGit.pull(repoDir, token);
		} catch (err) {
			if (isCancellationError(err)) {
				return undefined;
			}
			this._logService.debug(`[AgentPluginRepositoryService] Failed to refresh ${marketplace.displayLabel}:`, err);
		}

		return token?.isCancellationRequested ? undefined : Date.now();
	}

	async pullRepository(marketplace: IMarketplaceReference, options?: IPullRepositoryOptions): Promise<boolean> {
		const operationKey = this._getRepositoryOperationKey(marketplace, this.getRepositoryUri(marketplace, options?.marketplaceType));
		return this._cloneSequencer.queue(operationKey, async () => {
			this._throwIfCancelled(options?.token);
			const repoDir = this.getRepositoryUri(marketplace, options?.marketplaceType);
			const repoExists = await this._fileService.exists(repoDir);
			this._throwIfCancelled(options?.token);
			if (!repoExists) {
				this._logService.warn(`[AgentPluginRepositoryService] Cannot update plugin '${options?.pluginName ?? marketplace.displayLabel}': repository not cloned`);
				return false;
			}

			const updateLabel = options?.pluginName ?? marketplace.displayLabel;

			try {
				const changed = options?.silent
					? await this._pluginGit.pull(repoDir, options.token)
					: await this._pullWithProgress(repoDir, updateLabel, options?.token);

				// An explicit pull leaves the clone exactly as fresh as a stale
				// refresh would, so record it — otherwise flows that pull and then
				// re-read the marketplace (e.g. `updateAllPlugins`) would pull the
				// same repository twice in a row.
				this._updateMarketplaceIndex(marketplace, repoDir, options?.marketplaceType, Date.now());
				return changed;
			} catch (err) {
				if (isCancellationError(err)) {
					throw err;
				}
				this._logService.error(`[AgentPluginRepositoryService] Failed to update ${marketplace.displayLabel}:`, err);
				if (!options?.silent) {
					const primaryActions = [new Action('showGitOutput', localize('showGitOutput', "Show Git Output"), undefined, true, () => this._commandService.executeCommand('git.showOutput'))];
					const failureLabel = options?.failureLabel ?? updateLabel;

					if (marketplace.kind !== MarketplaceReferenceKind.LocalFileUri) {
						primaryActions.push(new Action('purgeAndRecloneMarketplace', localize('purgeAndRecloneMarketplace', "Purge Marketplace Cache and Reclone"), undefined, true, () => this._purgeAndRecloneMarketplace(marketplace, options?.marketplaceType, failureLabel)));
					}

					this._notificationService.notify({
						severity: Severity.Error,
						message: localize('pullFailed', "Failed to update plugin '{0}': {1}", failureLabel, err?.message ?? String(err)),
						actions: {
							primary: primaryActions,
						},
					});
				}
				throw err;
			}
		});
	}

	/** Pulls a clone behind a cancellable progress notification. */
	private async _pullWithProgress(repoDir: URI, updateLabel: string, token?: CancellationToken): Promise<boolean> {
		const cts = new CancellationTokenSource(token);
		try {
			return await this._progressService.withProgress(
				{
					location: ProgressLocation.Notification,
					telemetry: NotificationTelemetryId.PluginRepositoryUpdate,
					title: localize('updatingPlugin', "Updating plugin '{0}'...", updateLabel),
					cancellable: true,
				},
				() => this._pluginGit.pull(repoDir, cts.token),
				() => cts.dispose(true),
			);
		} finally {
			cts.dispose();
		}
	}

	private async _purgeAndRecloneMarketplace(marketplace: IMarketplaceReference, marketplaceType: MarketplaceType | undefined, label: string): Promise<void> {
		if (marketplace.kind === MarketplaceReferenceKind.LocalFileUri) {
			return;
		}

		const repoDir = this.getRepositoryUri(marketplace, marketplaceType);
		try {
			await this._progressService.withProgress(
				{
					location: ProgressLocation.Notification,
					telemetry: NotificationTelemetryId.PluginRepositoryRepair,
					title: localize('purgingMarketplace', "Purging plugin marketplace '{0}'...", marketplace.displayLabel),
					cancellable: false,
				},
				async () => {
					const exists = await this._fileService.exists(repoDir);
					if (exists) {
						await this._fileService.del(repoDir, { recursive: true, useTrash: false });
					}
					await this.ensureRepository(marketplace, {
						marketplaceType,
						progressTitle: localize('recloningMarketplace', "Recloning plugin marketplace '{0}'...", marketplace.displayLabel),
						failureLabel: label,
					});
				}
			);

			this._notificationService.info(localize('purgeMarketplaceSuccess', "Recloned plugin marketplace '{0}'. Try updating plugins again.", marketplace.displayLabel));
		} catch (err) {
			this._notificationService.notify({
				severity: Severity.Error,
				message: localize('purgeMarketplaceFailed', "Failed to purge plugin marketplace '{0}': {1}", marketplace.displayLabel, err?.message ?? String(err)),
				actions: {
					primary: [new Action('showGitOutput', localize('showGitOutput', "Show Git Output"), undefined, true, () => {
						return this._commandService.executeCommand('git.showOutput');
					})],
				},
			});
		}
	}

	private _getCaseSensitiveGitCacheDir(reference: IMarketplaceReference): URI | undefined {
		if (reference.kind !== MarketplaceReferenceKind.GitUri || reference.githubRepo) {
			return undefined;
		}
		// Lowercase hex keeps case-sensitive identities separate even on case-insensitive filesystems.
		const hash = new StringSHA1();
		hash.update(reference.canonicalId);
		return getPluginCacheUri(this._cacheRoot, [MARKETPLACE_VARIANT_CACHE_SEGMENT, 'git', hash.digest()]);
	}

	private _getRepoCacheDirForReference(reference: IMarketplaceReference): URI {
		const caseSensitiveCacheDir = this._getCaseSensitiveGitCacheDir(reference);
		if (caseSensitiveCacheDir) {
			return caseSensitiveCacheDir;
		}
		if (reference.ref) {
			const refSegment = reference.cacheSegments[reference.cacheSegments.length - 1];
			if (!refSegment) {
				throw new Error(`Marketplace reference '${reference.displayLabel}' has no cache segment for its ref`);
			}
			return this._getMarketplaceVariantCacheDir(reference, refSegment);
		}
		return getPluginCacheUri(this._cacheRoot, reference.cacheSegments);
	}

	private _getMarketplaceVariantCacheDir(reference: IMarketplaceReference, variant: string): URI {
		const baseSegments = reference.ref ? reference.cacheSegments.slice(0, -1) : reference.cacheSegments;
		return getPluginCacheUri(this._cacheRoot, [MARKETPLACE_VARIANT_CACHE_SEGMENT, ...baseSegments, variant]);
	}

	private _loadMarketplaceIndex(): Map<string, IMarketplaceIndexEntry> {
		const result = new Map<string, IMarketplaceIndexEntry>();
		const stored = this._storageService.getObject<IStoredMarketplaceIndex>(MARKETPLACE_INDEX_STORAGE_KEY, StorageScope.APPLICATION);
		if (!stored) {
			return result;
		}

		const revived = revive<IStoredMarketplaceIndex>(stored);
		for (const [canonicalId, entry] of Object.entries(revived)) {
			if (!entry || !entry.repositoryUri) {
				continue;
			}

			result.set(canonicalId, {
				repositoryUri: entry.repositoryUri,
				marketplaceType: entry.marketplaceType,
				lastRefreshedAt: entry.lastRefreshedAt,
			});
		}

		return result;
	}

	private _updateMarketplaceIndex(marketplace: IMarketplaceReference, repositoryUri: URI, marketplaceType?: MarketplaceType, lastRefreshedAt?: number): void {
		if (marketplace.kind === MarketplaceReferenceKind.LocalFileUri) {
			return;
		}

		const previous = this._marketplaceIndex.value.get(marketplace.canonicalId);
		const updatedLastRefreshedAt = lastRefreshedAt ?? previous?.lastRefreshedAt;
		if (previous && previous.repositoryUri.toString() === repositoryUri.toString() && previous.marketplaceType === marketplaceType && previous.lastRefreshedAt === updatedLastRefreshedAt) {
			return;
		}

		this._marketplaceIndex.value.set(marketplace.canonicalId, { repositoryUri, marketplaceType, lastRefreshedAt: updatedLastRefreshedAt });
		this._saveMarketplaceIndex();
	}

	private _removeMarketplaceIndex(marketplace: IMarketplaceReference): void {
		if (this._marketplaceIndex.value.delete(marketplace.canonicalId)) {
			this._saveMarketplaceIndex();
		}
	}

	private _saveMarketplaceIndex(): void {
		const serialized: IStoredMarketplaceIndex = {};
		for (const [canonicalId, entry] of this._marketplaceIndex.value) {
			serialized[canonicalId] = JSON.parse(JSON.stringify({
				repositoryUri: entry.repositoryUri,
				marketplaceType: entry.marketplaceType,
				lastRefreshedAt: entry.lastRefreshedAt,
			}));
		}

		if (Object.keys(serialized).length === 0) {
			this._storageService.remove(MARKETPLACE_INDEX_STORAGE_KEY, StorageScope.APPLICATION);
			return;
		}

		this._storageService.store(MARKETPLACE_INDEX_STORAGE_KEY, JSON.stringify(serialized), StorageScope.APPLICATION, StorageTarget.MACHINE);
	}

	private async _cloneRepository(repoDir: URI, cloneUrl: string, progressTitle: string, failureLabel: string, ref?: string, token?: CancellationToken): Promise<void> {
		const cts = new CancellationTokenSource();
		// Cancelling the caller (e.g. the marketplace refresh progress) must
		// also abort a first-time clone, not just an incremental refresh.
		const tokenListener = token?.onCancellationRequested(() => cts.cancel());
		try {
			await this._progressService.withProgress(
				{
					location: ProgressLocation.Notification,
					telemetry: NotificationTelemetryId.PluginRepositoryClone,
					title: progressTitle,
					cancellable: true,
				},
				async () => {
					await this._fileService.createFolder(dirname(repoDir));
					await this._pluginGit.cloneRepository(cloneUrl, repoDir, ref, cts.token);
				},
				() => cts.dispose(true),
			);
		} catch (err) {
			this._logService.error(`[AgentPluginRepositoryService] Failed to clone ${cloneUrl}:`, err);
			if (!isCancellationError(err)) {
				this._notificationService.notify({
					severity: Severity.Error,
					message: localize('cloneFailed', "Failed to install plugin '{0}': {1}", failureLabel, err?.message ?? String(err)),
					actions: {
						primary: [new Action('showGitOutput', localize('showGitOutput', "Show Git Output"), undefined, true, () => {
							this._commandService.executeCommand('git.showOutput');
						})],
					},
				});
			}
			throw err;
		} finally {
			tokenListener?.dispose();
			cts.dispose();
		}
	}

	getPluginSourceInstallUri(sourceDescriptor: IPluginSourceDescriptor): URI {
		return this.getPluginSource(sourceDescriptor.kind).getInstallUri(this._cacheRoot, sourceDescriptor);
	}

	async ensurePluginSource(plugin: IMarketplacePlugin, options?: IEnsureRepositoryOptions): Promise<URI> {
		await this._migrationDone;
		const repo = this.getPluginSource(plugin.sourceDescriptor.kind);
		if (plugin.sourceDescriptor.kind === PluginSourceKind.RelativePath) {
			return this.ensureRepository(plugin.marketplaceReference, options);
		}
		const repoDir = repo.getCleanupTarget(this._cacheRoot, plugin.sourceDescriptor) ?? repo.getInstallUri(this._cacheRoot, plugin.sourceDescriptor);
		return this._cloneSequencer.queue(repoDir.fsPath, () => repo.ensure(this._cacheRoot, plugin, options));
	}

	async updatePluginSource(plugin: IMarketplacePlugin, options?: IPullRepositoryOptions): Promise<boolean> {
		const repo = this.getPluginSource(plugin.sourceDescriptor.kind);
		if (plugin.sourceDescriptor.kind === PluginSourceKind.RelativePath) {
			return this.pullRepository(plugin.marketplaceReference, options);
		}
		const repoDir = repo.getCleanupTarget(this._cacheRoot, plugin.sourceDescriptor) ?? repo.getInstallUri(this._cacheRoot, plugin.sourceDescriptor);
		return this._cloneSequencer.queue(repoDir.fsPath, () => repo.update(this._cacheRoot, plugin, options));
	}

	async fetchRepository(marketplace: IMarketplaceReference, token: CancellationToken): Promise<boolean> {
		const operationKey = this._getRepositoryOperationKey(marketplace, this.getRepositoryUri(marketplace));
		return this._cloneSequencer.queue(operationKey, async () => {
			CancellationToken.throwIfCanceled(token);
			const repoDir = this.getRepositoryUri(marketplace);
			const repoExists = await this._fileService.exists(repoDir);
			CancellationToken.throwIfCanceled(token);
			if (!repoExists) {
				return false;
			}

			try {
				await this._pluginGit.fetchRepository(repoDir, token);
				CancellationToken.throwIfCanceled(token);
				const behindCount = await this._pluginGit.revListCount(repoDir, 'HEAD', '@{u}');
				return behindCount > 0;
			} catch (err) {
				if (isCancellationError(err)) {
					throw err;
				}
				this._logService.debug(`[AgentPluginRepositoryService] Silent fetch failed for ${marketplace.displayLabel}:`, err);
				return false;
			}
		});
	}

	async cleanupPluginSource(plugin: IMarketplacePlugin, otherInstalledDescriptors?: readonly IPluginSourceDescriptor[]): Promise<void> {
		const repo = this.getPluginSource(plugin.sourceDescriptor.kind);
		const cleanupDir = repo.getCleanupTarget(this._cacheRoot, plugin.sourceDescriptor);
		if (!cleanupDir) {
			return;
		}

		// Skip deletion when another installed plugin shares the same
		// cleanup target (e.g. same cloned repository with different sub-paths).
		if (otherInstalledDescriptors) {
			const shared = otherInstalledDescriptors.some(other => {
				const otherRepo = this.getPluginSource(other.kind);
				const otherTarget = otherRepo.getCleanupTarget(this._cacheRoot, other);
				return otherTarget && isEqual(otherTarget, cleanupDir);
			});
			if (shared) {
				this._logService.info(`[${plugin.sourceDescriptor.kind}] Skipping cleanup of shared cache: ${cleanupDir.toString()}`);
				return;
			}
		}

		try {
			const exists = await this._fileService.exists(cleanupDir);
			if (exists) {
				await this._fileService.del(cleanupDir, { recursive: true });
				this._logService.info(`[${plugin.sourceDescriptor.kind}] Removed plugin cache: ${cleanupDir.toString()}`);
			}
		} catch (err) {
			this._logService.warn(`[${plugin.sourceDescriptor.kind}] Failed to remove plugin cache '${cleanupDir.toString()}':`, err);
		}

		try {
			// Prune empty parent directories up to (but not including) the cache root
			// so we don't leave dangling owner/authority folders behind.
			await this._pruneEmptyParents(cleanupDir);
		} catch (err) {
			this._logService.warn(`[${plugin.sourceDescriptor.kind}] Failed to cleanup plugin source:`, err);
		}
	}

	/**
	 * Walk from {@link child}'s parent toward {@link _cacheRoot}, removing
	 * each directory that is empty. Stops as soon as a non-empty directory
	 * is found or the cache root is reached. Only operates on descendants
	 * of the cache root — returns immediately for paths outside it.
	 */
	private async _pruneEmptyParents(child: URI): Promise<void> {
		if (!isEqualOrParent(child, this._cacheRoot)) {
			return;
		}
		let current = dirname(child);
		while (isEqualOrParent(current, this._cacheRoot) && !isEqual(current, this._cacheRoot)) {
			try {
				const stat = await this._fileService.resolve(current);
				if (stat.children && stat.children.length > 0) {
					break;
				}
				await this._fileService.del(current);
			} catch {
				break;
			}
			current = dirname(current);
		}
	}

	/**
	 * One-time migration of plugin files from the old internal cache
	 * directory (`{cacheHome}/agentPlugins/`) to the new well-known
	 * location (`~/{dataFolderName}/agent-plugins/`).
	 */
	private async _migrateDirectory(oldCacheRoot: URI): Promise<void> {
		try {
			const oldExists = await this._fileService.exists(oldCacheRoot);
			if (!oldExists) {
				return;
			}

			const newExists = await this._fileService.exists(this.agentPluginsHome);
			if (newExists) {
				this._logService.info('[AgentPluginRepositoryService] Both old and new agent-plugins directories exist; skipping directory migration');
				return;
			}

			this._logService.info(`[AgentPluginRepositoryService] Migrating agent plugins from ${oldCacheRoot.toString()} to ${this.agentPluginsHome.toString()}`);
			await this._fileService.move(oldCacheRoot, this.agentPluginsHome, false);

			// Clear the marketplace index — it caches repository URIs that
			// pointed to the old location and would cause path mismatches.
			this._storageService.remove(MARKETPLACE_INDEX_STORAGE_KEY, StorageScope.APPLICATION);
			this._marketplaceIndex.value.clear();
		} catch (error) {
			this._logService.error('[AgentPluginRepositoryService] Directory migration failed', error);
		}
	}

}
