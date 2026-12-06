/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter } from '../../../../base/common/event.js';
import { onUnexpectedError } from '../../../../base/common/errors.js';
import { Disposable, IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { LinkedList } from '../../../../base/common/linkedList.js';
import { matchesSomeScheme, Schemas } from '../../../../base/common/network.js';
import { URI } from '../../../../base/common/uri.js';
import { IPath } from '../../../../platform/window/common/window.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IRemoteAuthorityResolverService, ResolverResult } from '../../../../platform/remote/common/remoteAuthorityResolver.js';
import { getRemoteAuthority } from '../../../../platform/remote/common/remoteHosts.js';
import { isVirtualResource } from '../../../../platform/workspace/common/virtualWorkspace.js';
import { AGENT_HOST_SCHEME, isAgentHostFileUri } from '../../../../platform/agentHost/common/agentHostUri.js';
import { canonicalizeSSHRemoteAuthority, getAlternateSSHRemoteAuthority } from '../../../../platform/agentHost/common/remoteAgentHostAuthority.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { ISingleFolderWorkspaceIdentifier, isSavedWorkspace, isSingleFolderWorkspaceIdentifier, isTemporaryWorkspace, IWorkspace, IWorkspaceContextService, IWorkspaceFolder, toWorkspaceIdentifier, WorkbenchState } from '../../../../platform/workspace/common/workspace.js';
import { WorkspaceTrustRequestOptions, IWorkspaceTrustAuthorityMapping, IWorkspaceTrustManagementService, IWorkspaceTrustInfo, IWorkspaceTrustUriInfo, IWorkspaceTrustRequestService, IWorkspaceTrustTransitionParticipant, WorkspaceTrustUriResponse, IWorkspaceTrustEnablementService, ResourceTrustRequestOptions } from '../../../../platform/workspace/common/workspaceTrust.js';
import { Memento } from '../../../common/memento.js';
import { IWorkbenchEnvironmentService } from '../../environment/common/environmentService.js';
import { IUriIdentityService } from '../../../../platform/uriIdentity/common/uriIdentity.js';
import { isEqualAuthority } from '../../../../base/common/resources.js';
import { isWeb } from '../../../../base/common/platform.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { promiseWithResolvers, raceTimeout, Sequencer } from '../../../../base/common/async.js';
import { ResourceMap, ResourceSet } from '../../../../base/common/map.js';
import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { ICanonicalUriService } from '../../../../platform/workspace/common/canonicalUri.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { localize } from '../../../../nls.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';

export const WORKSPACE_TRUST_ENABLED = 'security.workspace.trust.enabled';
export const WORKSPACE_TRUST_STARTUP_PROMPT = 'security.workspace.trust.startupPrompt';
export const WORKSPACE_TRUST_BANNER = 'security.workspace.trust.banner';
export const WORKSPACE_TRUST_UNTRUSTED_FILES = 'security.workspace.trust.untrustedFiles';
export const WORKSPACE_TRUST_EMPTY_WINDOW = 'security.workspace.trust.emptyWindow';
export const WORKSPACE_TRUST_EXTENSION_SUPPORT = 'extensions.supportUntrustedWorkspaces';
export const WORKSPACE_TRUST_STORAGE_KEY = 'content.trust.model.key';

export class CanonicalWorkspace implements IWorkspace {
	constructor(
		private readonly originalWorkspace: IWorkspace,
		private readonly canonicalFolderUris: URI[],
		private readonly canonicalConfiguration: URI | null | undefined
	) { }


	get folders(): IWorkspaceFolder[] {
		return this.originalWorkspace.folders.map((folder, index) => {
			return {
				index: folder.index,
				name: folder.name,
				toResource: folder.toResource,
				uri: this.canonicalFolderUris[index]
			};
		});
	}

	get transient(): boolean | undefined {
		return this.originalWorkspace.transient;
	}

	get configuration(): URI | null | undefined {
		return this.canonicalConfiguration ?? this.originalWorkspace.configuration;
	}

	get id(): string {
		return this.originalWorkspace.id;
	}

	get uri(): URI | undefined {
		// Trust applies to the resource the window is on, so while at an alternate location this is not the primary
		if (this.configuration) {
			return this.configuration;
		}
		return this.canonicalFolderUris.length === 1 ? this.canonicalFolderUris[0] : undefined;
	}
}

export class WorkspaceTrustEnablementService extends Disposable implements IWorkspaceTrustEnablementService {

	_serviceBrand: undefined;

	constructor(
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IWorkbenchEnvironmentService private readonly environmentService: IWorkbenchEnvironmentService
	) {
		super();
	}

	isWorkspaceTrustEnabled(): boolean {
		if (this.environmentService.disableWorkspaceTrust) {
			return false;
		}

		const enabled = this.configurationService.getValue(WORKSPACE_TRUST_ENABLED);
		return typeof enabled === 'boolean' ? enabled : true;
	}
}

export class WorkspaceTrustManagementService extends Disposable implements IWorkspaceTrustManagementService {

	_serviceBrand: undefined;

	private readonly storageKey = WORKSPACE_TRUST_STORAGE_KEY;

	private readonly _workspaceResolvedPromise: Promise<void>;
	private readonly _workspaceResolvedPromiseResolve: () => void;
	private readonly _workspaceTrustInitializedPromise: Promise<void>;
	private readonly _workspaceTrustInitializedPromiseResolve: () => void;

	private readonly _onDidChangeTrust = this._register(new Emitter<boolean>());
	readonly onDidChangeTrust = this._onDidChangeTrust.event;

	private readonly _onDidChangeTrustedFolders = this._register(new Emitter<void>());
	readonly onDidChangeTrustedFolders = this._onDidChangeTrustedFolders.event;

	private _canonicalStartupFiles: URI[] = [];
	private _canonicalWorkspace: IWorkspace;
	private _canonicalUrisResolved: boolean;

	private _isTrusted: boolean;
	private _trustStateInfo: IWorkspaceTrustInfo;
	private _remoteAuthority: ResolverResult | undefined;
	private readonly _trustedAuthorities = new Set<{ readonly scheme: string; readonly authority: string }>();
	private readonly _authorityMappings = new Set<IWorkspaceTrustAuthorityMapping>();
	private readonly _resolvedVirtualUris = new ResourceMap<URI>();
	private readonly _unresolvedVirtualUris = new ResourceSet();
	private _canonicalUriProviderVersion = 0;
	private readonly _workspaceTrustUpdateSequencer = new Sequencer();

	private readonly _storedTrustState: WorkspaceTrustMemento;
	private readonly _trustTransitionManager: WorkspaceTrustTransitionManager;

	constructor(
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IRemoteAuthorityResolverService private readonly remoteAuthorityResolverService: IRemoteAuthorityResolverService,
		@IStorageService private readonly storageService: IStorageService,
		@IUriIdentityService private readonly uriIdentityService: IUriIdentityService,
		@IWorkbenchEnvironmentService private readonly environmentService: IWorkbenchEnvironmentService,
		@IWorkspaceContextService private readonly workspaceService: IWorkspaceContextService,
		@IWorkspaceTrustEnablementService private readonly workspaceTrustEnablementService: IWorkspaceTrustEnablementService,
		@IFileService private readonly fileService: IFileService,
		@ICanonicalUriService private readonly canonicalUriService: ICanonicalUriService,
		@ILogService private readonly logService: ILogService,
	) {
		super();

		this._canonicalUrisResolved = false;
		this._canonicalWorkspace = this.workspaceService.getWorkspace();

		({ promise: this._workspaceResolvedPromise, resolve: this._workspaceResolvedPromiseResolve } = promiseWithResolvers());
		({ promise: this._workspaceTrustInitializedPromise, resolve: this._workspaceTrustInitializedPromiseResolve } = promiseWithResolvers());

		this._storedTrustState = new WorkspaceTrustMemento(isWeb && this.isEmptyWorkspace() ? undefined : this.storageService);
		this._trustTransitionManager = this._register(new WorkspaceTrustTransitionManager());
		this._register(toDisposable(() => {
			this._trustedAuthorities.clear();
			this._authorityMappings.clear();
		}));

		this._trustStateInfo = this.loadTrustInfo();
		this._isTrusted = this.calculateWorkspaceTrust();

		this.initializeWorkspaceTrust();
		this.registerListeners();
	}

	//#region initialize

	private initializeWorkspaceTrust(): void {
		// Resolve canonical Uris
		this.updateWorkspaceTrust()
			.finally(() => {
				this._workspaceResolvedPromiseResolve();

				if (!this.environmentService.remoteAuthority) {
					this._workspaceTrustInitializedPromiseResolve();
				}
			});

		// Remote - resolve remote authority
		if (this.environmentService.remoteAuthority) {
			this.remoteAuthorityResolverService.resolveAuthority(this.environmentService.remoteAuthority)
				.then(async result => {
					this._remoteAuthority = result;
					await this.fileService.activateProvider(Schemas.vscodeRemote);
					await this.updateWorkspaceTrust();
				})
				.finally(() => {
					this._workspaceTrustInitializedPromiseResolve();
				});
		}

		// Empty workspace - save initial state to memento
		if (this.isEmptyWorkspace()) {
			this._workspaceTrustInitializedPromise.then(() => {
				if (this._storedTrustState.isEmptyWorkspaceTrusted === undefined) {
					this._storedTrustState.isEmptyWorkspaceTrusted = this.isWorkspaceTrusted();
				}
			});
		}
	}

	//#endregion

	//#region private interface

	private registerListeners(): void {
		this._register(this.canonicalUriService.onDidRegisterCanonicalUriProvider(scheme => {
			if (scheme === 'vscode-vfs') {
				this._canonicalUriProviderVersion++;
				for (const resource of this._resolvedVirtualUris.keys()) {
					this._unresolvedVirtualUris.add(resource);
				}
				this._resolvedVirtualUris.clear();
				this.resolveWorkspaceTrust().catch(onUnexpectedError);
			}
		}));
		this._register(this.workspaceService.onDidChangeWorkspaceFolders(async () => await this.updateWorkspaceTrust()));
		this._register(this.workspaceService.onDidChangeWorkbenchState(async () => await this.updateWorkspaceTrust()));
		// A window can show another workspace file with the same folders, which changes only the workspace's name
		this._register(this.workspaceService.onDidChangeWorkspaceName(async () => await this.updateWorkspaceTrust()));
		this._register(this.storageService.onDidChangeValue(StorageScope.APPLICATION_SHARED, this.storageKey, this._store)(async () => {
			/* This will only execute if storage was changed by a user action in a separate window */
			if (JSON.stringify(this._trustStateInfo) !== JSON.stringify(this.loadTrustInfo())) {
				this._trustStateInfo = this.loadTrustInfo();
				this._onDidChangeTrustedFolders.fire();

				await this.updateWorkspaceTrust();
			}
		}));
	}

	private normalizeTrustUri(uri: URI): URI {
		// Match the drive-letter casing used by serialized remote resource URIs.
		return uri.scheme === AGENT_HOST_SCHEME || uri.scheme === Schemas.vscodeRemote ? URI.parse(uri.toString()) : uri;
	}

	private async getCanonicalUri(uri: URI): Promise<URI> {
		let canonicalUri = uri;
		if (this.environmentService.remoteAuthority && uri.scheme === Schemas.vscodeRemote) {
			canonicalUri = await this.remoteAuthorityResolverService.getCanonicalURI(uri);
		} else if (uri.scheme === 'vscode-vfs' && uri.authority.includes('+')) {
			const resource = uri.with({ query: null, fragment: null });
			const resolved = this._resolvedVirtualUris.get(resource);
			if (resolved) {
				return resolved;
			}

			// A ref can contain another repository's files. Resolve its source before inheriting trust.
			this._unresolvedVirtualUris.add(resource);
			const cancellation = new CancellationTokenSource();
			try {
				const providerVersion = this._canonicalUriProviderVersion;
				const source = await raceTimeout(this.canonicalUriService.provideCanonicalUri(resource, resource.scheme, cancellation.token), 30_000, () => {
					cancellation.cancel();
					this.logService.warn('Timed out resolving the source of a virtual workspace for trust', resource.toString());
				});
				if (source && providerVersion === this._canonicalUriProviderVersion) {
					if (source.scheme !== resource.scheme) {
						throw new Error(`Unexpected workspace trust URI scheme: ${source.scheme}`);
					}
					canonicalUri = source.with({ query: null, fragment: null });
					this._resolvedVirtualUris.set(resource, canonicalUri);
					this._unresolvedVirtualUris.delete(resource);
					if (canonicalUri.authority.includes('+')) {
						// A verified source is terminal, even when it retains enterprise host metadata.
						this._resolvedVirtualUris.set(canonicalUri, canonicalUri);
						this._unresolvedVirtualUris.delete(canonicalUri);
					}
				}
			} catch (error) {
				this.logService.error('Unable to resolve the source of a virtual workspace for trust', resource.toString(), error);
			} finally {
				cancellation.dispose();
			}

			const currentSource = this._resolvedVirtualUris.get(resource);
			if (currentSource) {
				return currentSource;
			}
			this._unresolvedVirtualUris.add(resource);
		}

		const authorityMapping = this.findAuthorityMapping(canonicalUri);
		if (authorityMapping && (canonicalUri.scheme !== AGENT_HOST_SCHEME || isAgentHostFileUri(canonicalUri))) {
			canonicalUri = canonicalUri.with({ scheme: authorityMapping.targetScheme, authority: authorityMapping.targetAuthority });
		}
		if (canonicalUri.scheme === Schemas.vscodeRemote) {
			const canonicalSSH = canonicalizeSSHRemoteAuthority(canonicalUri.authority);
			if (canonicalSSH) {
				canonicalUri = canonicalUri.with({ authority: canonicalSSH });
			}
		}

		// Ignore query and fragment sections of URIs.
		return this.normalizeTrustUri(canonicalUri).with({ query: null, fragment: null });
	}

	private findAuthorityMapping(uri: URI): IWorkspaceTrustAuthorityMapping | undefined {
		let matched: IWorkspaceTrustAuthorityMapping | undefined;
		for (const mapping of this._authorityMappings) {
			if (mapping.scheme === uri.scheme && isEqualAuthority(mapping.authority, uri.authority)) {
				matched = mapping;
			}
		}
		return matched;
	}

	private getEquivalentTrustUris(uri: URI): URI[] {
		const candidates: URI[] = [uri];
		const addCandidate = (candidate: URI) => {
			const normalized = this.normalizeTrustUri(candidate).with({ query: null, fragment: null });
			if (!candidates.some(existing => this.uriIdentityService.extUri.isEqual(existing, normalized))) {
				candidates.push(normalized);
			}
		};

		if (uri.scheme === Schemas.vscodeRemote) {
			const canonicalSSH = canonicalizeSSHRemoteAuthority(uri.authority);
			if (canonicalSSH) {
				addCandidate(uri.with({ authority: canonicalSSH }));
			}
			const alternateSSH = getAlternateSSHRemoteAuthority(uri.authority);
			if (alternateSSH) {
				addCandidate(uri.with({ authority: alternateSSH }));
			}
		}

		for (const mapping of this._authorityMappings) {
			const matchesTarget = uri.scheme === mapping.targetScheme && (
				isEqualAuthority(uri.authority, mapping.targetAuthority)
				|| mapping.alternateTargetAuthorities?.some(alt => isEqualAuthority(uri.authority, alt)) === true
			);
			if (!matchesTarget) {
				continue;
			}
			addCandidate(uri.with({ scheme: mapping.targetScheme, authority: mapping.targetAuthority }));
			if (mapping.alternateTargetAuthorities) {
				for (const alt of mapping.alternateTargetAuthorities) {
					addCandidate(uri.with({ scheme: mapping.targetScheme, authority: alt }));
				}
			}
			// Honor legacy trust entries persisted under the source scheme/authority and clear them on revocation.
			addCandidate(uri.with({ scheme: mapping.scheme, authority: mapping.authority }));
		}

		return candidates;
	}

	private isCanonicalUriResolutionCurrent(providerVersion: number, uri: URI): boolean {
		return providerVersion === this._canonicalUriProviderVersion || uri.scheme !== 'vscode-vfs' || !uri.authority.includes('+');
	}

	private getStoredTrustUri(uri: URI): URI | undefined {
		const cleanUri = this.normalizeTrustUri(uri).with({ query: null, fragment: null });
		const exactMatch = this._trustStateInfo.uriTrustInfo.find(info => this.uriIdentityService.extUri.isEqual(info.uri, cleanUri));
		if (exactMatch) {
			return exactMatch.uri;
		}

		const withoutTrailingSeparator = this.uriIdentityService.extUri.removeTrailingPathSeparator(cleanUri);
		return this._trustStateInfo.uriTrustInfo.find(info => this.uriIdentityService.extUri.isEqual(info.uri, withoutTrailingSeparator))?.uri;
	}

	private async resolveCanonicalUris(): Promise<void> {
		// Open editors
		const filesToOpen: IPath[] = [];
		if (this.environmentService.filesToOpenOrCreate) {
			filesToOpen.push(...this.environmentService.filesToOpenOrCreate);
		}

		if (this.environmentService.filesToDiff) {
			filesToOpen.push(...this.environmentService.filesToDiff);
		}

		if (this.environmentService.filesToMerge) {
			filesToOpen.push(...this.environmentService.filesToMerge);
		}

		if (filesToOpen.length) {
			const filesToOpenOrCreateUris = filesToOpen.filter(f => !!f.fileUri).map(f => f.fileUri!);
			const canonicalFilesToOpen = await Promise.all(filesToOpenOrCreateUris.map(uri => this.getCanonicalUri(uri)));

			this._canonicalStartupFiles = canonicalFilesToOpen.filter((uri, index) =>
				canonicalFilesToOpen.findIndex(other => this.uriIdentityService.extUri.isEqual(uri, other)) === index);
		}

		// Workspace
		const workspaceUris = this.workspaceService.getWorkspace().folders.map(f => f.uri);
		const canonicalWorkspaceFolders = await Promise.all(workspaceUris.map(uri => this.getCanonicalUri(uri)));

		let canonicalWorkspaceConfiguration = this.workspaceService.getWorkspace().configuration;
		if (canonicalWorkspaceConfiguration && isSavedWorkspace(canonicalWorkspaceConfiguration, this.environmentService)) {
			canonicalWorkspaceConfiguration = await this.getCanonicalUri(canonicalWorkspaceConfiguration);
		}

		this._canonicalWorkspace = new CanonicalWorkspace(this.workspaceService.getWorkspace(), canonicalWorkspaceFolders, canonicalWorkspaceConfiguration);
	}

	private loadTrustInfo(): IWorkspaceTrustInfo {
		const infoAsString = this.storageService.get(this.storageKey, StorageScope.APPLICATION_SHARED);

		let result: IWorkspaceTrustInfo | undefined;
		try {
			if (infoAsString) {
				result = JSON.parse(infoAsString);
			}
		} catch { }

		if (!result) {
			result = {
				uriTrustInfo: []
			};
		}

		if (!result.uriTrustInfo) {
			result.uriTrustInfo = [];
		}

		result.uriTrustInfo = result.uriTrustInfo.map(info => ({ uri: this.normalizeTrustUri(URI.revive(info.uri)), trusted: info.trusted }));
		result.uriTrustInfo = result.uriTrustInfo.filter(info => info.trusted);

		return result;
	}

	private async saveTrustInfo(): Promise<void> {
		this.storageService.store(this.storageKey, JSON.stringify(this._trustStateInfo), StorageScope.APPLICATION_SHARED, StorageTarget.MACHINE);
		this._onDidChangeTrustedFolders.fire();

		await this.updateWorkspaceTrust();
	}

	private getWorkspaceUris(workspace = this._canonicalWorkspace): URI[] {
		const workspaceUris = workspace.folders.map(f => f.uri);
		const workspaceConfiguration = workspace.configuration;
		if (workspaceConfiguration && isSavedWorkspace(workspaceConfiguration, this.environmentService)) {
			workspaceUris.push(workspaceConfiguration);
		}

		return workspaceUris;
	}

	private calculateWorkspaceTrust(): boolean {
		// Feature is disabled
		if (!this.workspaceTrustEnablementService.isWorkspaceTrustEnabled()) {
			return true;
		}

		// Canonical Uris not yet resolved
		if (!this._canonicalUrisResolved) {
			return false;
		}

		// Remote - resolver explicitly sets workspace trust to TRUE
		if (this.environmentService.remoteAuthority && this._remoteAuthority?.options?.isTrusted) {
			return this._remoteAuthority.options.isTrusted;
		}

		// Empty workspace - use memento, open ediors, or user setting
		if (this.isEmptyWorkspace()) {
			return this.calculateEmptyWorkspaceTrust();
		}

		return this.getUrisTrust(this.getWorkspaceUris());
	}

	private calculateEmptyWorkspaceTrust(): boolean {
		// Use memento if present
		if (this._storedTrustState.isEmptyWorkspaceTrusted !== undefined) {
			return this._storedTrustState.isEmptyWorkspaceTrusted;
		}

		// Startup files
		if (this._canonicalStartupFiles.length) {
			return this.getUrisTrust(this._canonicalStartupFiles);
		}

		// User setting
		return !!this.configurationService.getValue(WORKSPACE_TRUST_EMPTY_WINDOW);
	}

	private updateWorkspaceTrust(trusted?: boolean): Promise<void> {
		return this._workspaceTrustUpdateSequencer.queue(async () => {
			if (!this.workspaceTrustEnablementService.isWorkspaceTrustEnabled()) {
				return;
			}

			if (trusted === undefined) {
				for (let attempt = 0; attempt < 2; attempt++) {
					const providerVersion = this._canonicalUriProviderVersion;
					await this.resolveCanonicalUris();
					this._canonicalUrisResolved = providerVersion === this._canonicalUriProviderVersion;
					if (this._canonicalUrisResolved) {
						break;
					}
				}
				if (!this._canonicalUrisResolved) {
					this.logService.warn('Unable to verify workspace trust sources because their provider changed');
				}
				trusted = this.calculateWorkspaceTrust();
			}

			if (this.isWorkspaceTrusted() === trusted) { return; }

			// Update workspace trust
			this.isTrusted = trusted;

			// Run workspace trust transition participants
			await this._trustTransitionManager.participate(trusted);

			// Fire workspace trust change event
			this._onDidChangeTrust.fire(trusted);
		});
	}

	private getUrisTrust(uris: URI[]): boolean {
		let state = true;
		for (const uri of uris) {
			const { trusted } = this.doGetUriTrustInfo(uri);

			if (!trusted) {
				state = trusted;
				return state;
			}
		}

		return state;
	}

	private doGetUriTrustInfo(uri: URI): IWorkspaceTrustUriInfo {
		// Return trusted when workspace trust is disabled
		if (!this.workspaceTrustEnablementService.isWorkspaceTrustEnabled()) {
			return { trusted: true, uri };
		}

		if (this._unresolvedVirtualUris.has(uri)) {
			return { trusted: false, uri };
		}

		// Agent sessions workspace file is always trusted
		if (this.uriIdentityService.extUri.isEqual(uri, this.environmentService.agentSessionsWorkspace)) {
			return { trusted: true, uri };
		}

		if (this.isTrustedVirtualResource(uri)) {
			return { trusted: true, uri };
		}

		const equivalentUris = this.getEquivalentTrustUris(uri);
		for (const candidate of equivalentUris) {
			if (this.isTrustedByRemote(candidate)) {
				return { trusted: true, uri: candidate };
			}
		}

		let resultState = false;
		let maxLength = -1;

		let resultUri = uri;

		for (const candidate of equivalentUris) {
			for (const trustInfo of this._trustStateInfo.uriTrustInfo) {
				if (this.uriIdentityService.extUri.isEqualOrParent(candidate, trustInfo.uri)) {
					const fsPath = trustInfo.uri.fsPath;
					if (fsPath.length > maxLength) {
						maxLength = fsPath.length;
						resultState = trustInfo.trusted;
						resultUri = trustInfo.uri;
					}
				}
			}
		}

		return { trusted: resultState, uri: resultUri };
	}

	private async doSetUrisTrust(uris: URI[], trusted: boolean): Promise<void> {
		let changed = false;

		for (const uri of uris) {
			if (trusted) {
				if (this.isTrustedVirtualResource(uri)) {
					continue;
				}

				if (this.isTrustedByRemote(uri)) {
					continue;
				}

				const foundItem = this._trustStateInfo.uriTrustInfo.find(trustInfo => this.uriIdentityService.extUri.isEqual(trustInfo.uri, uri));
				if (!foundItem) {
					this._trustStateInfo.uriTrustInfo.push({ uri, trusted: true });
					changed = true;
				}
			} else {
				const equivalentUris = this.getEquivalentTrustUris(uri);
				const previousLength = this._trustStateInfo.uriTrustInfo.length;
				this._trustStateInfo.uriTrustInfo = this._trustStateInfo.uriTrustInfo.filter(
					trustInfo => !equivalentUris.some(candidate => this.uriIdentityService.extUri.isEqual(trustInfo.uri, candidate))
				);
				if (previousLength !== this._trustStateInfo.uriTrustInfo.length) {
					changed = true;
				}
			}
		}

		if (changed) {
			await this.saveTrustInfo();
		}
	}

	private isEmptyWorkspace(): boolean {
		if (this.workspaceService.getWorkbenchState() === WorkbenchState.EMPTY) {
			return true;
		}

		const workspace = this.workspaceService.getWorkspace();
		if (workspace) {
			// A workspace without folders is trusted like an empty window when it has no workspace file of its own
			return (isTemporaryWorkspace(workspace) || !workspace.configuration) && workspace.folders.length === 0;
		}

		return false;
	}

	private isTrustedVirtualResource(uri: URI): boolean {
		// Network, repository, and agent host resources can carry executable workspace configuration.
		return isVirtualResource(uri) && !matchesSomeScheme(uri, Schemas.http, Schemas.https, 'vscode-vfs', AGENT_HOST_SCHEME);
	}

	private isTrustedByRemote(uri: URI): boolean {
		for (const trustedAuthority of this._trustedAuthorities) {
			if (uri.scheme === trustedAuthority.scheme && isEqualAuthority(uri.authority, trustedAuthority.authority)) {
				return true;
			}
		}

		if (!this.environmentService.remoteAuthority) {
			return false;
		}

		if (!this._remoteAuthority) {
			return false;
		}

		return (isEqualAuthority(getRemoteAuthority(uri), this._remoteAuthority.authority.authority)) && !!this._remoteAuthority.options?.isTrusted;
	}

	private set isTrusted(value: boolean) {
		this._isTrusted = value;

		// Reset acceptsOutOfWorkspaceFiles
		if (!value) {
			this._storedTrustState.acceptsOutOfWorkspaceFiles = false;
		}

		// Empty workspace - save memento
		if (this.isEmptyWorkspace()) {
			this._storedTrustState.isEmptyWorkspaceTrusted = value;
		}
	}

	//#endregion

	//#region public interface

	get workspaceResolved(): Promise<void> {
		return this._workspaceResolvedPromise;
	}

	get workspaceTrustInitialized(): Promise<void> {
		return this._workspaceTrustInitializedPromise;
	}

	get acceptsOutOfWorkspaceFiles(): boolean {
		return this._storedTrustState.acceptsOutOfWorkspaceFiles;
	}

	set acceptsOutOfWorkspaceFiles(value: boolean) {
		this._storedTrustState.acceptsOutOfWorkspaceFiles = value;
	}

	/**
	 * Whether a window without folders is trusted, as this window is while it shows no folders: by the trust remembered
	 * for the window, else its startup files, else the setting for empty windows.
	 */
	isEmptyWorkspaceTrusted(): boolean {
		if (!this.workspaceTrustEnablementService.isWorkspaceTrustEnabled()) {
			return true;
		}
		return this.calculateEmptyWorkspaceTrust();
	}

	isWorkspaceTrusted(): boolean {
		return this._isTrusted;
	}

	isWorkspaceTrustForced(): boolean {
		// Remote - remote authority explicitly sets workspace trust
		if (this.environmentService.remoteAuthority && this._remoteAuthority?.options?.isTrusted !== undefined) {
			return true;
		}

		// All workspace uris are trusted automatically
		const workspaceUris = this.getWorkspaceUris().filter(uri => !this.isTrustedVirtualResource(uri) && !this.isTrustedByRemote(uri));
		if (workspaceUris.length === 0) {
			return true;
		}

		return false;
	}

	canSetParentFolderTrust(): boolean {
		const workspaceIdentifier = toWorkspaceIdentifier(this._canonicalWorkspace);

		if (!isSingleFolderWorkspaceIdentifier(workspaceIdentifier)) {
			return false;
		}

		if (workspaceIdentifier.uri.scheme !== Schemas.file && workspaceIdentifier.uri.scheme !== Schemas.vscodeRemote) {
			return false;
		}

		const parentFolder = this.uriIdentityService.extUri.dirname(workspaceIdentifier.uri);
		if (this.uriIdentityService.extUri.isEqual(workspaceIdentifier.uri, parentFolder)) {
			return false;
		}

		return true;
	}

	async setParentFolderTrust(trusted: boolean): Promise<void> {
		if (this.canSetParentFolderTrust()) {
			const workspaceUri = (toWorkspaceIdentifier(this._canonicalWorkspace) as ISingleFolderWorkspaceIdentifier).uri;
			const parentFolder = this.uriIdentityService.extUri.dirname(workspaceUri);

			await this.setUrisTrust([parentFolder], trusted);
		}
	}

	canSetWorkspaceTrust(): boolean {
		// Remote - remote authority not yet resolved, or remote authority explicitly sets workspace trust
		if (this.environmentService.remoteAuthority && (!this._remoteAuthority || this._remoteAuthority.options?.isTrusted !== undefined)) {
			return false;
		}

		if (!this.isWorkspaceTrustSourceResolved()) {
			return false;
		}

		// Empty workspace
		if (this.isEmptyWorkspace()) {
			return true;
		}

		// All workspace uris are trusted automatically
		const workspaceUris = this.getWorkspaceUris().filter(uri => !this.isTrustedVirtualResource(uri) && !this.isTrustedByRemote(uri));
		if (workspaceUris.length === 0) {
			return false;
		}

		// Untrusted workspace
		if (!this.isWorkspaceTrusted()) {
			return true;
		}

		// Trusted workspaces
		// Can only untrusted in the single folder scenario
		const workspaceIdentifier = toWorkspaceIdentifier(this._canonicalWorkspace);
		if (!isSingleFolderWorkspaceIdentifier(workspaceIdentifier)) {
			return false;
		}

		// Can only be untrusted in certain schemes
		if (workspaceIdentifier.uri.scheme !== Schemas.file && workspaceIdentifier.uri.scheme !== 'vscode-vfs') {
			return false;
		}

		// If the current folder isn't trusted directly, return false
		const trustInfo = this.doGetUriTrustInfo(workspaceIdentifier.uri);
		if (!trustInfo.trusted || !this.uriIdentityService.extUri.isEqual(workspaceIdentifier.uri, trustInfo.uri)) {
			return false;
		}

		// Check if the parent is also trusted
		if (this.canSetParentFolderTrust()) {
			const parentFolder = this.uriIdentityService.extUri.dirname(workspaceIdentifier.uri);
			const parentPathTrustInfo = this.doGetUriTrustInfo(parentFolder);
			if (parentPathTrustInfo.trusted) {
				return false;
			}
		}

		return true;
	}

	async setWorkspaceTrust(trusted: boolean): Promise<void> {
		if (trusted && !this.isWorkspaceTrustSourceResolved()) {
			await this.resolveWorkspaceTrust();
			if (!this.isWorkspaceTrustSourceResolved()) {
				throw new Error(localize('unresolvedWorkspaceTrustSource', "The source of this workspace could not be determined. Continue in Restricted Mode until its source can be verified."));
			}
		}

		// Empty workspace
		if (this.isEmptyWorkspace()) {
			await this.updateWorkspaceTrust(trusted);
			return;
		}

		const workspaceFolders = this.getWorkspaceUris();
		await this.setUrisTrust(workspaceFolders, trusted);
	}

	isWorkspaceTrustSourceResolved(): boolean {
		return !this.workspaceTrustEnablementService.isWorkspaceTrustEnabled() ||
			(this._canonicalUrisResolved && !this.getWorkspaceUris(this.workspaceService.getWorkspace())
				.some(uri => this._unresolvedVirtualUris.has(uri.with({ query: null, fragment: null }))));
	}

	async resolveWorkspaceTrust(): Promise<void> {
		await this.workspaceResolved;
		if (this._store.isDisposed) {
			return;
		}
		await this.updateWorkspaceTrust();
		this._onDidChangeTrustedFolders.fire();
	}

	async getUriTrustInfo(uri: URI): Promise<IWorkspaceTrustUriInfo> {
		// Return trusted when workspace trust is disabled
		if (!this.workspaceTrustEnablementService.isWorkspaceTrustEnabled()) {
			return { trusted: true, uri };
		}

		// Uri is trusted automatically by the remote
		if (this.isTrustedByRemote(uri)) {
			return { trusted: true, uri };
		}

		for (let attempt = 0; attempt < 2; attempt++) {
			const providerVersion = this._canonicalUriProviderVersion;
			const unresolvedWorkspace = this._canonicalUrisResolved && !this.isWorkspaceTrustSourceResolved();
			const canonicalUri = await this.getCanonicalUri(uri);
			if (unresolvedWorkspace && this._resolvedVirtualUris.has(uri.with({ query: null, fragment: null }))) {
				await this.resolveWorkspaceTrust();
			}
			if (this.isCanonicalUriResolutionCurrent(providerVersion, uri)) {
				return this.doGetUriTrustInfo(canonicalUri);
			}
		}
		this.logService.warn('Unable to verify resource trust because its provider changed', uri.toString());
		return { trusted: false, uri: this.normalizeTrustUri(uri).with({ query: null, fragment: null }) };
	}

	async setUrisTrust(uris: URI[], trusted: boolean): Promise<void> {
		const providerVersion = this._canonicalUriProviderVersion;
		const urisToResolve: URI[] = [];
		const canonicalUris = await Promise.all(uris.map(async uri => {
			const existing = uri.scheme === 'vscode-vfs' ? this.getStoredTrustUri(uri) : undefined;
			if (existing) {
				return existing;
			}

			urisToResolve.push(uri);
			const canonicalUri = await this.getCanonicalUri(uri);
			if (trusted && this._unresolvedVirtualUris.has(canonicalUri)) {
				throw new Error(localize('unresolvedWorkspaceTrustSource', "The source of this workspace could not be determined. Continue in Restricted Mode until its source can be verified."));
			}
			return canonicalUri;
		}));
		if (!urisToResolve.every(uri => this.isCanonicalUriResolutionCurrent(providerVersion, uri))) {
			throw new Error(localize('workspaceTrustSourceChanged', "The repository source must be verified again before updating trust. Try again."));
		}
		await this.doSetUrisTrust(canonicalUris, trusted);
	}

	registerTrustedAuthority(scheme: string, authority: string): IDisposable {
		const entry = { scheme, authority };
		this._trustedAuthorities.add(entry);
		const updateTrust = () => {
			this._onDidChangeTrustedFolders.fire();
			this.updateWorkspaceTrust().catch(onUnexpectedError);
		};
		updateTrust();
		return toDisposable(() => {
			if (this._trustedAuthorities.delete(entry)) {
				updateTrust();
			}
		});
	}

	registerTrustAuthorityMapping(mapping: IWorkspaceTrustAuthorityMapping): IDisposable {
		this._authorityMappings.add(mapping);
		const updateTrust = () => {
			this._onDidChangeTrustedFolders.fire();
			this.updateWorkspaceTrust().catch(onUnexpectedError);
		};
		updateTrust();
		return toDisposable(() => {
			if (this._authorityMappings.delete(mapping)) {
				updateTrust();
			}
		});
	}

	getTrustedUris(): URI[] {
		return this._trustStateInfo.uriTrustInfo.map(info => info.uri);
	}

	async setTrustedUris(uris: URI[]): Promise<void> {
		const providerVersion = this._canonicalUriProviderVersion;
		const urisToResolve: URI[] = [];
		const canonicalUris = await Promise.all(uris.map(async uri => {
			const existing = this.getStoredTrustUri(uri);
			if (existing) {
				// Unchanged approvals are already canonical and do not require a live repository provider.
				return existing;
			}

			urisToResolve.push(uri);
			const canonicalUri = await this.getCanonicalUri(uri);
			if (this._unresolvedVirtualUris.has(canonicalUri)) {
				throw new Error(localize('unresolvedWorkspaceTrustSource', "The source of this workspace could not be determined. Continue in Restricted Mode until its source can be verified."));
			}
			return canonicalUri;
		}));

		if (!urisToResolve.every(uri => this.isCanonicalUriResolutionCurrent(providerVersion, uri))) {
			throw new Error(localize('workspaceTrustSourceChanged', "The repository source must be verified again before updating trust. Try again."));
		}

		this._trustStateInfo.uriTrustInfo = [];
		for (const canonicalUri of canonicalUris) {
			const cleanUri = this.uriIdentityService.extUri.removeTrailingPathSeparator(canonicalUri);
			let added = false;
			for (const addedUri of this._trustStateInfo.uriTrustInfo) {
				if (this.uriIdentityService.extUri.isEqual(addedUri.uri, cleanUri)) {
					added = true;
					break;
				}
			}

			if (added) {
				continue;
			}

			this._trustStateInfo.uriTrustInfo.push({
				trusted: true,
				uri: cleanUri
			});
		}

		await this.saveTrustInfo();
	}

	addWorkspaceTrustTransitionParticipant(participant: IWorkspaceTrustTransitionParticipant): IDisposable {
		return this._trustTransitionManager.addWorkspaceTrustTransitionParticipant(participant);
	}

	//#endregion
}

export class WorkspaceTrustRequestService extends Disposable implements IWorkspaceTrustRequestService {
	_serviceBrand: undefined;

	private _openFilesTrustRequestPromise?: Promise<WorkspaceTrustUriResponse>;
	private _openFilesTrustRequestResolver?: (response: WorkspaceTrustUriResponse) => void;

	private readonly _resourcesTrustRequestPromises = new ResourceMap<Promise<boolean | undefined>>();
	private readonly _resourcesTrustRequestResolvers = new ResourceMap<(trusted: boolean | undefined) => void>();
	/** The resources a request trusts together, by the resource the request is for. */
	private readonly _resourcesTrustRequestUris = new ResourceMap<readonly URI[]>();

	private _workspaceTrustRequestPromise?: Promise<boolean | undefined>;
	private _workspaceTrustRequestResolver?: (trusted: boolean | undefined) => void;

	private readonly _onDidInitiateOpenFilesTrustRequest = this._register(new Emitter<void>());
	readonly onDidInitiateOpenFilesTrustRequest = this._onDidInitiateOpenFilesTrustRequest.event;

	private readonly _onDidInitiateResourcesTrustRequest = this._register(new Emitter<ResourceTrustRequestOptions>());
	readonly onDidInitiateResourcesTrustRequest = this._onDidInitiateResourcesTrustRequest.event;

	private readonly _onDidInitiateWorkspaceTrustRequest = this._register(new Emitter<WorkspaceTrustRequestOptions | undefined>());
	readonly onDidInitiateWorkspaceTrustRequest = this._onDidInitiateWorkspaceTrustRequest.event;

	private readonly _onDidInitiateWorkspaceTrustRequestOnStartup = this._register(new Emitter<void>());
	readonly onDidInitiateWorkspaceTrustRequestOnStartup = this._onDidInitiateWorkspaceTrustRequestOnStartup.event;

	constructor(
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IWorkspaceTrustManagementService private readonly workspaceTrustManagementService: IWorkspaceTrustManagementService,
		@INotificationService private readonly notificationService: INotificationService
	) {
		super();
	}

	//#region Open file(s) trust request

	private get untrustedFilesSetting(): 'prompt' | 'open' | 'newWindow' {
		return this.configurationService.getValue(WORKSPACE_TRUST_UNTRUSTED_FILES);
	}

	private set untrustedFilesSetting(value: 'prompt' | 'open' | 'newWindow') {
		this.configurationService.updateValue(WORKSPACE_TRUST_UNTRUSTED_FILES, value);
	}

	async completeOpenFilesTrustRequest(result: WorkspaceTrustUriResponse, saveResponse?: boolean): Promise<void> {
		if (!this._openFilesTrustRequestResolver) {
			return;
		}

		// Set acceptsOutOfWorkspaceFiles
		if (result === WorkspaceTrustUriResponse.Open) {
			this.workspaceTrustManagementService.acceptsOutOfWorkspaceFiles = true;
		}

		// Save response
		if (saveResponse) {
			if (result === WorkspaceTrustUriResponse.Open) {
				this.untrustedFilesSetting = 'open';
			}

			if (result === WorkspaceTrustUriResponse.OpenInNewWindow) {
				this.untrustedFilesSetting = 'newWindow';
			}
		}

		// Resolve promise
		this._openFilesTrustRequestResolver(result);

		this._openFilesTrustRequestResolver = undefined;
		this._openFilesTrustRequestPromise = undefined;
	}

	async requestOpenFilesTrust(uris: URI[]): Promise<WorkspaceTrustUriResponse> {
		// If workspace is untrusted, there is no conflict
		if (!this.workspaceTrustManagementService.isWorkspaceTrusted()) {
			return WorkspaceTrustUriResponse.Open;
		}

		const openFilesTrustInfo = await Promise.all(uris.map(uri => this.workspaceTrustManagementService.getUriTrustInfo(uri)));

		// If all uris are trusted, there is no conflict
		if (openFilesTrustInfo.map(info => info.trusted).every(trusted => trusted)) {
			return WorkspaceTrustUriResponse.Open;
		}

		// If user has setting, don't need to ask
		if (this.untrustedFilesSetting !== 'prompt') {
			if (this.untrustedFilesSetting === 'newWindow') {
				return WorkspaceTrustUriResponse.OpenInNewWindow;
			}

			if (this.untrustedFilesSetting === 'open') {
				return WorkspaceTrustUriResponse.Open;
			}
		}

		// If we already asked the user, don't need to ask again
		if (this.workspaceTrustManagementService.acceptsOutOfWorkspaceFiles) {
			return WorkspaceTrustUriResponse.Open;
		}

		// Create/return a promise
		if (!this._openFilesTrustRequestPromise) {
			this._openFilesTrustRequestPromise = new Promise<WorkspaceTrustUriResponse>(resolve => {
				this._openFilesTrustRequestResolver = resolve;
			});
		} else {
			return this._openFilesTrustRequestPromise;
		}

		this._onDidInitiateOpenFilesTrustRequest.fire();
		return this._openFilesTrustRequestPromise;
	}

	//#endregion

	//#region Resource(s) trust request

	async completeResourcesTrustRequest(uri: URI, result: WorkspaceTrustUriResponse): Promise<void> {
		const resolver = this._resourcesTrustRequestResolvers.get(uri);
		if (!resolver) {
			return;
		}

		const trusted = result === WorkspaceTrustUriResponse.Open;
		try {
			await this.workspaceTrustManagementService.setUrisTrust([...this._resourcesTrustRequestUris.get(uri) ?? [uri]], trusted);
			resolver(trusted);
		} catch (error) {
			resolver(undefined);
			this.notificationService.error(error);
		} finally {
			this._resourcesTrustRequestResolvers.delete(uri);
			this._resourcesTrustRequestPromises.delete(uri);
			this._resourcesTrustRequestUris.delete(uri);
		}
	}

	async requestResourcesTrust(options: ResourceTrustRequestOptions): Promise<boolean | undefined> {
		const uris = [...options.uris ?? [options.uri], ...options.workspaceFile ? [options.workspaceFile] : []];
		// Known by identity, not by its name: a folder can be named like a workspace file
		const isWorkspaceFile = (uri: URI) => uri === options.workspaceFile;
		for (; ;) {
			// The only answer that trusts: all the resources asked for are trusted, as checked now
			const resourcesTrustInfo = await Promise.all(uris.map(uri => this.workspaceTrustManagementService.getUriTrustInfo(uri)));
			const untrusted = uris.filter((_, index) => !resourcesTrustInfo[index].trusted);
			if (untrusted.length === 0) {
				return true;
			}

			// The dialog for exactly the untrusted resources: one already shown for them, or a new one when none of them
			// is asked for yet. Once it is answered yes, all the resources are checked again.
			const untrustedSet = new ResourceSet(untrusted);
			const overlapping = [...this._resourcesTrustRequestUris].filter(([, requested]) => requested.some(requestedUri => untrustedSet.has(requestedUri)));
			const same = overlapping.find(([, requested]) => requested.length === untrustedSet.size && requested.every(requestedUri => untrustedSet.has(requestedUri)));
			let dialog = same && this._resourcesTrustRequestPromises.get(same[0]);
			if (!overlapping.length) {
				const uri = untrusted[0];
				dialog = new Promise<boolean | undefined>(resolve => {
					this._resourcesTrustRequestResolvers.set(uri, resolve);
				});
				this._resourcesTrustRequestPromises.set(uri, dialog);
				this._resourcesTrustRequestUris.set(uri, untrusted);
				this._onDidInitiateResourcesTrustRequest.fire(options.uris || options.workspaceFile
					? { ...options, uri, uris: untrusted.filter(uri => !isWorkspaceFile(uri)), workspaceFile: untrusted.find(isWorkspaceFile) }
					: options);
			}
			if (dialog) {
				const answer = await dialog;
				if (answer !== true) {
					return answer;
				}
				continue;
			}

			// Dialogs for some of them: each answers for what it showed, and one the user refused answers for these too
			const answers = await Promise.all(overlapping.map(([pendingUri]) => this._resourcesTrustRequestPromises.get(pendingUri)));
			if (answers.includes(false)) {
				return false;
			}
		}
	}

	//#endregion

	//#region Workspace trust request

	private resolveWorkspaceTrustRequest(trusted?: boolean): void {
		if (this._workspaceTrustRequestResolver) {
			this._workspaceTrustRequestResolver(trusted ?? this.workspaceTrustManagementService.isWorkspaceTrusted());

			this._workspaceTrustRequestResolver = undefined;
			this._workspaceTrustRequestPromise = undefined;
		}
	}

	cancelWorkspaceTrustRequest(): void {
		if (this._workspaceTrustRequestResolver) {
			this._workspaceTrustRequestResolver(undefined);

			this._workspaceTrustRequestResolver = undefined;
			this._workspaceTrustRequestPromise = undefined;
		}
	}

	async completeWorkspaceTrustRequest(trusted?: boolean): Promise<void> {
		if (trusted === undefined || trusted === this.workspaceTrustManagementService.isWorkspaceTrusted()) {
			this.resolveWorkspaceTrustRequest(trusted);
			return;
		}

		try {
			await this.workspaceTrustManagementService.setWorkspaceTrust(trusted);
			this.resolveWorkspaceTrustRequest();
		} catch (error) {
			this.cancelWorkspaceTrustRequest();
			this.notificationService.error(error);
		}
	}

	async requestWorkspaceTrust(options?: WorkspaceTrustRequestOptions): Promise<boolean | undefined> {
		// Trusted workspace
		if (this.workspaceTrustManagementService.isWorkspaceTrusted()) {
			return this.workspaceTrustManagementService.isWorkspaceTrusted();
		}

		// Modal request
		if (!this._workspaceTrustRequestPromise) {
			// Create promise
			this._workspaceTrustRequestPromise = new Promise(resolve => {
				this._workspaceTrustRequestResolver = resolve;
			});
		} else {
			// Return existing promise
			return this._workspaceTrustRequestPromise;
		}

		this._onDidInitiateWorkspaceTrustRequest.fire(options);
		return this._workspaceTrustRequestPromise;
	}

	requestWorkspaceTrustOnStartup(): void {
		if (!this._workspaceTrustRequestPromise) {
			// Create promise
			this._workspaceTrustRequestPromise = new Promise(resolve => {
				this._workspaceTrustRequestResolver = resolve;
			});
		}

		this._onDidInitiateWorkspaceTrustRequestOnStartup.fire();
	}

	//#endregion
}

class WorkspaceTrustTransitionManager extends Disposable {

	private readonly participants = new LinkedList<IWorkspaceTrustTransitionParticipant>();

	addWorkspaceTrustTransitionParticipant(participant: IWorkspaceTrustTransitionParticipant): IDisposable {
		const remove = this.participants.push(participant);
		return toDisposable(() => remove());
	}

	async participate(trusted: boolean): Promise<void> {
		for (const participant of this.participants) {
			await participant.participate(trusted);
		}
	}

	override dispose(): void {
		this.participants.clear();
		super.dispose();
	}
}

interface WorkspaceTrustMementoData {
	acceptsOutOfWorkspaceFiles?: boolean;
	isEmptyWorkspaceTrusted?: boolean | undefined;
}

class WorkspaceTrustMemento {

	private readonly _memento?: Memento<WorkspaceTrustMementoData>;
	private readonly _mementoObject: WorkspaceTrustMementoData;

	private readonly _acceptsOutOfWorkspaceFilesKey = 'acceptsOutOfWorkspaceFiles';
	private readonly _isEmptyWorkspaceTrustedKey = 'isEmptyWorkspaceTrusted';

	constructor(storageService?: IStorageService) {
		if (storageService) {
			this._memento = new Memento('workspaceTrust', storageService);
			this._mementoObject = this._memento.getMemento(StorageScope.WORKSPACE, StorageTarget.MACHINE);
		} else {
			this._mementoObject = {};
		}
	}

	get acceptsOutOfWorkspaceFiles(): boolean {
		return this._mementoObject[this._acceptsOutOfWorkspaceFilesKey] ?? false;
	}

	set acceptsOutOfWorkspaceFiles(value: boolean) {
		this._mementoObject[this._acceptsOutOfWorkspaceFilesKey] = value;

		this._memento?.saveMemento();
	}

	get isEmptyWorkspaceTrusted(): boolean | undefined {
		return this._mementoObject[this._isEmptyWorkspaceTrustedKey];
	}

	set isEmptyWorkspaceTrusted(value: boolean | undefined) {
		this._mementoObject[this._isEmptyWorkspaceTrustedKey] = value;

		this._memento?.saveMemento();
	}
}

registerSingleton(IWorkspaceTrustRequestService, WorkspaceTrustRequestService, InstantiationType.Delayed);
