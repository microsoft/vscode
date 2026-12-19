/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../base/common/uri.js';
import { isEqual } from '../../../../base/common/extpath.js';
import { posix } from '../../../../base/common/path.js';
import { getOrSet, ResourceMap, ResourceSet } from '../../../../base/common/map.js';
import { Schemas } from '../../../../base/common/network.js';
import { IFileStat, IFileService, FileOperationError, FileOperationResult, FileSystemProviderCapabilities } from '../../../../platform/files/common/files.js';
import { rtrim, startsWithIgnoreCase, equalsIgnoreCase } from '../../../../base/common/strings.js';
import { coalesce } from '../../../../base/common/arrays.js';
import { IWorkspaceContextService, IWorkspaceFolderData } from '../../../../platform/workspace/common/workspace.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { memoize } from '../../../../base/common/decorators.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { joinPath, isEqualOrParent, basenameOrAuthority } from '../../../../base/common/resources.js';
import { IFilesConfiguration, SortOrder, WorkspaceFolderLayout } from './files.js';
import { IUriIdentityService } from '../../../../platform/uriIdentity/common/uriIdentity.js';
import { ExplorerFileNestingTrie } from './explorerFileNestingTrie.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { assertReturnsDefined } from '../../../../base/common/types.js';
import { IFilesConfigurationService } from '../../../services/filesConfiguration/common/filesConfigurationService.js';
import { IMarkdownString } from '../../../../base/common/htmlContent.js';
import { localize } from '../../../../nls.js';

interface IExplorerFolder extends IWorkspaceFolderData {
	readonly directory: URI;
	readonly root: ExplorerItem;
	readonly subfolders: string[];
}

/** Registered folders displayed by a root, plus paths to show or omit in its tree. */
interface IExplorerRootLayout {
	readonly folders: ResourceMap<IExplorerFolder>;
	readonly children?: ResourceMap<ResourceSet>;
	readonly hidden?: ResourceSet;
}

export class ExplorerModel extends Disposable {

	private registrations = new ResourceMap<IExplorerFolder>();
	private folders!: ResourceMap<IExplorerFolder>;
	private _roots: ExplorerItem[] = [];
	private readonly _onDidChangeRoots = this._register(new Emitter<void>());

	constructor(
		private readonly contextService: IWorkspaceContextService,
		private readonly uriIdentityService: IUriIdentityService,
		private readonly fileService: IFileService,
		private readonly configService: IConfigurationService,
		private readonly filesConfigService: IFilesConfigurationService,
	) {
		super();
		this.setRoots();

		this._register(Event.any(
			this.contextService.onDidChangeWorkspaceFolders,
			Event.filter(configService.onDidChangeConfiguration, e => e.affectsConfiguration('explorer.workspaceFolderLayout'))
		)(() => {
			this.setRoots();
			this._onDidChangeRoots.fire();
		}));
		this._register(Event.any<{ scheme: string }>(fileService.onDidChangeFileSystemProviderRegistrations, fileService.onDidChangeFileSystemProviderCapabilities)(e => {
			if (this.roots.some(root => root.resource.scheme === e.scheme)) {
				this.setRoots(e.scheme);
				this._onDidChangeRoots.fire();
			}
		}));
	}

	private setRoots(changedScheme?: string): void {
		const { extUri } = this.uriIdentityService;
		// URI dirname can return /C: for children of a remote /C:/ drive root.
		const key = (uri: URI) => extUri.getComparisonKey(uri.path.length > 1 && uri.path.endsWith('/') ? uri.with({ path: uri.path.slice(0, -1) }) : uri);
		const workspaceFolders = this.contextService.getWorkspace().folders;
		const layout = workspaceFolders.length > 1 ? this.configService.getValue<WorkspaceFolderLayout>('explorer.workspaceFolderLayout') : 'default';
		const deduplicate = layout === 'nested' || layout === 'topLevel';
		const folders = workspaceFolders.map((folder, position) => ({
			folder, position, directory: extUri.removeTrailingPathSeparator(extUri.normalizePath(folder.uri))
		}));
		const hidden = layout === 'topLevel' ? new ResourceSet(folders.map(f => f.directory), key) : undefined;
		const children = layout === 'nested' ? new ResourceMap<ResourceSet>(key) : undefined;
		const previousFolders = this.registrations;
		this.registrations = new ResourceMap<IExplorerFolder>();
		this.folders = new ResourceMap<IExplorerFolder>(key);

		// Process parents first, but retain workspace order for the displayed roots.
		const roots: ExplorerItem[] = [];
		if (deduplicate) {
			folders.sort((a, b) => a.directory.path.length - b.directory.path.length || a.folder.uri.path.length - b.folder.uri.path.length);
		}
		for (const { position, folder, directory } of folders) {
			const { uri, name } = folder;
			// Project aliases such as /repo and /repo/ share one row, even at the top level.
			const existing = deduplicate && this.folders.get(directory);
			if (existing) {
				this.registrations.set(uri, { ...existing, uri, name, index: folder.index });
				continue;
			}
			const previous = changedScheme && uri.scheme !== changedScheme ? previousFolders.get(uri) : undefined;
			if (previous) {
				this.registrations.set(uri, previous);
				this.folders.set(directory, previous);
				if (!deduplicate || extUri.isEqual(previous.root.resource, directory)) {
					roots[position] = previous.root;
				}
				continue;
			}
			const parent = deduplicate ? this.getWorkspaceFolder(extUri.dirname(directory)) : undefined;
			let root: ExplorerItem | undefined;
			if (parent && extUri.isEqualOrParent(directory, parent.directory)) {
				const path = directory.path.slice(parent.directory.path.length).replace(/^\/+/, '');
				parent.subfolders.push(path);
				if (children) {
					root = parent.root;
					// Preserve the path to each project through incomplete directory listings.
					let ancestor = parent.directory;
					for (const segment of path.split('/')) {
						const next = joinPath(ancestor, segment);
						getOrSet(children, ancestor, new ResourceSet(key)).add(next);
						ancestor = next;
					}
				}
			}
			if (!root) {
				const projection = deduplicate ? { folders: new ResourceMap<IExplorerFolder>(key), children, hidden } : undefined;
				root = new ExplorerItem(deduplicate ? directory : uri, this.fileService, this.configService, this.filesConfigService, undefined, true, false, false, false, name, undefined, false, projection);
				roots[position] = root;
			}
			const entry: IExplorerFolder = { uri, directory, name, index: folder.index, root, subfolders: [] };
			root.layout?.folders.set(directory, entry);
			this.registrations.set(uri, entry);
			this.folders.set(directory, entry);
		}
		this._roots = coalesce(roots);
	}

	get roots(): ExplorerItem[] {
		return this._roots;
	}

	get onDidChangeRoots(): Event<void> {
		return this._onDidChangeRoots.event;
	}

	/** Only the default layout exposes more than one copy of a resource to file operations. */
	findAll(resource: URI): ExplorerItem[] {
		if (!this.roots[0]?.layout) {
			return coalesce(this.roots.map(root => root.find(resource)));
		}
		const item = this.getRootForResource(resource, this.getWorkspaceFolder(resource))?.find(resource);
		return item ? [item] : [];
	}

	/**
	 * Returns a FileStat that matches the passed resource.
	 * In case multiple FileStat are matching the resource (same folder opened multiple times) returns the FileStat that has the closest root.
	 * Will return undefined in case the FileStat does not exist.
	 */
	findClosest(resource: URI): ExplorerItem | null {
		return this.findClosestRoot(resource)?.find(resource) ?? null;
	}

	findClosestRoot(resource: URI): ExplorerItem | null {
		return this.getRootForResource(resource, this.getFolderForReveal(resource));
	}

	private getFolderForReveal(resource: URI): IExplorerFolder | undefined {
		if (!this.roots[0]?.layout) {
			// Default rows retain the registered path, so prefer the workspace's original lookup.
			const workspaceFolder = this.contextService.getWorkspaceFolder(resource);
			if (workspaceFolder && (resource.scheme === Schemas.file || (workspaceFolder.uri.query === resource.query && workspaceFolder.uri.fragment === resource.fragment))) {
				return this.registrations.get(workspaceFolder.uri);
			}
		}
		const folder = this.getWorkspaceFolder(resource);
		if (folder) {
			return folder;
		}
		// Editor locations may add a fragment. Virtual providers can use the query as identity.
		const unfragmented = resource.fragment ? this.getWorkspaceFolder(resource.with({ fragment: '' })) : undefined;
		return unfragmented ?? (resource.query && resource.scheme === Schemas.file ? this.getWorkspaceFolder(resource.with({ query: '', fragment: '' })) : undefined);
	}

	private getRootForResource(resource: URI, folder: IExplorerFolder | undefined): ExplorerItem | null {
		const root = folder?.root;
		if (root?.layout?.hidden?.has(resource)) {
			// A regular file can occupy the path of a missing promoted directory.
			const parent = this.getWorkspaceFolder(this.uriIdentityService.extUri.dirname(resource))?.root;
			const child = parent?.find(resource);
			if (parent && (child ? !child.isDirectory : root.error instanceof FileOperationError && root.error.fileOperationResult === FileOperationResult.FILE_NOT_DIRECTORY)) {
				return parent;
			}
		}
		return root ?? null;
	}

	/** Keep the query and fragment when walking ancestors: virtual roots can share a path. */
	getWorkspaceFolder(resource: URI, match: 'closest' | 'exact' = 'closest'): IExplorerFolder | undefined {
		while (true) {
			const folder = this.registrations.get(resource) ?? this.folders.get(resource);
			if (folder || match === 'exact') {
				return folder;
			}
			const parent = this.uriIdentityService.extUri.dirname(resource);
			if (parent.path === resource.path) {
				return undefined;
			}
			resource = parent;
		}
	}

	/** Reveal from the registered folder, even if an ancestor's listing is unavailable or capped. */
	resolveWorkspaceFolder(resource: URI): ExplorerItem | null {
		if (!this.roots[0]?.layout?.children) {
			return this.findClosestRoot(resource);
		}
		const entry = this.getFolderForReveal(resource);
		if (!entry) {
			return null;
		}
		let item = entry.root;
		for (const name of entry.directory.path.slice(item.resource.path.length).split('/').filter(Boolean)) {
			if (!item.getChild(name)) {
				item.ensureWorkspaceFolderChildren();
			}
			const child = item.getChild(name);
			if (!child?.isDirectory) {
				return null;
			}
			item = child;
		}
		return item;
	}
}

export class ExplorerItem {
	static readonly MAX_CHILDREN = 50_000;

	_isDirectoryResolved: boolean; // used in tests
	private childLimit: 'exceeded' | 'override' | undefined;
	public error: Error | undefined = undefined;
	private _isExcluded = false;
	isWorkspaceFolderLink = false;

	public nestedParent: ExplorerItem | undefined;
	public nestedChildren: ExplorerItem[] | undefined;

	private _id: string | undefined;
	private _idResource: URI | undefined;
	private _idRootResource: URI | undefined;
	private _idMarkedAsFiltered = false;

	constructor(
		public resource: URI,
		private readonly fileService: IFileService,
		private readonly configService: IConfigurationService,
		private readonly filesConfigService: IFilesConfigurationService,
		private _parent: ExplorerItem | undefined,
		private _isDirectory?: boolean,
		private _isSymbolicLink?: boolean,
		private _readonly?: boolean,
		private _locked?: boolean,
		private _name: string = basenameOrAuthority(resource),
		private _mtime?: number,
		private _unknown = false,
		readonly layout?: IExplorerRootLayout
	) {
		this._isDirectoryResolved = false;
	}

	get isExcluded(): boolean {
		if (this._isExcluded) {
			return true;
		}
		if (!this._parent) {
			return false;
		}

		return this._parent.isExcluded;
	}

	set isExcluded(value: boolean) {
		this._isExcluded = value;
	}

	hasChildren(filter: (stat: ExplorerItem) => boolean): boolean {
		if (this.hasNests) {
			return this.nestedChildren?.some(c => filter(c)) ?? false;
		} else {
			return this.isDirectory;
		}
	}

	get hasNests() {
		return !!(this.nestedChildren?.length);
	}

	get isDirectoryResolved(): boolean {
		return this._isDirectoryResolved;
	}

	get childrenLimitExceeded(): boolean {
		return this.childLimit === 'exceeded';
	}

	get isSymbolicLink(): boolean {
		return !!this._isSymbolicLink;
	}

	get isDirectory(): boolean {
		return !!this._isDirectory;
	}

	get isReadonly(): boolean | IMarkdownString {
		return this.isWorkspaceFolderLink || this.filesConfigService.isReadonly(this.resource, { resource: this.resource, name: this.name, readonly: this._readonly, locked: this._locked });
	}

	get mtime(): number | undefined {
		return this._mtime;
	}

	get name(): string {
		return this._name;
	}

	get isUnknown(): boolean {
		return this._unknown;
	}

	get parent(): ExplorerItem | undefined {
		return this._parent;
	}

	get root(): ExplorerItem {
		let item: ExplorerItem = this;
		while (item._parent) {
			item = item._parent;
		}

		return item;
	}

	/** The folder that owns settings for this item, which may be below the displayed root. */
	get workspaceFolder(): ExplorerItem {
		const root = this.root;
		if (!root.layout || root.layout.folders.size === 1) {
			return root;
		}

		let item: ExplorerItem = (!this.isDirectory || this instanceof NewExplorerItem) && this.parent ? this.parent : this;
		while (item._parent && !root.layout.folders.has(item.resource)) {
			item = item._parent;
		}
		return item;
	}

	get searchFolders(): Iterable<Pick<IExplorerFolder, 'uri' | 'directory' | 'subfolders'>> {
		return this.layout?.folders.values() ?? [{ uri: this.resource, directory: this.resource, subfolders: [] }];
	}

	get workspaceFolderInfo(): IWorkspaceFolderData | undefined {
		return !this.isDirectory || this instanceof NewExplorerItem || this instanceof LargeFolderExplorerItem ? undefined : this.root.layout?.folders.get(this.resource);
	}

	get workspaceFolderUri(): URI {
		return this.workspaceFolderInfo?.uri ?? this.resource;
	}

	get isWorkspaceFolder(): boolean {
		return this.isRoot || !!this.workspaceFolderInfo;
	}

	/** Placeholders support tree navigation but must never be targets of file commands. */
	get isPlaceholder(): boolean {
		return this instanceof NewExplorerItem || this instanceof LargeFolderExplorerItem || (this.isWorkspaceFolderLink && !this.isWorkspaceFolder);
	}

	get isHiddenWorkspaceFolder(): boolean {
		return this.isDirectory && !this.isRoot && !!this.root.layout?.hidden?.has(this.resource);
	}

	get containsWorkspaceFolder(): boolean {
		return !!this.root.layout?.children?.has(this.resource);
	}

	isWorkspaceFolderPath(resource: URI): boolean {
		return !!this.layout?.children && (this.layout.children.has(resource) || this.layout.folders.has(resource));
	}

	/** Keep registered projects reachable even when the provider cannot enumerate their ancestors. */
	ensureWorkspaceFolderChildren(): ExplorerItem[] {
		const paths = this.root.layout?.children?.get(this.resource);
		if (!paths || !this.isDirectory) {
			return [];
		}
		return Array.from(paths, path => {
			const name = basenameOrAuthority(path);
			let child = this.getChild(name);
			if (!child) {
				// An unlisted path is only a link to the project until the provider resolves it.
				child = new ExplorerItem(joinPath(this.resource, name), this.fileService, this.configService, this.filesConfigService, this, true);
				child.isWorkspaceFolderLink = true;
				this.doAddChild(child, false);
			}
			return child;
		});
	}

	@memoize get children(): Map<string, ExplorerItem> {
		return new Map<string, ExplorerItem>();
	}

	private updateName(value: string): void {
		// Re-add to parent since the parent has a name map to children and the name might have changed.
		// Callers update the resource themselves.
		this._parent?.removeChild(this);
		this._name = value;
		this._parent?.doAddChild(this, false);
	}

	getId(): string {
		// The tree asks for ids many times per item and render, so reuse the id while its
		// inputs are unchanged. URIs are immutable, so it is enough to compare them by reference.
		const rootResource = this.root.resource;
		const markedAsFiltered = this.isMarkedAsFiltered();
		if (this._id === undefined || this._idResource !== this.resource || this._idRootResource !== rootResource || this._idMarkedAsFiltered !== markedAsFiltered) {
			let id = rootResource.toString() + '::' + this.resource.toString();

			if (markedAsFiltered) {
				id += '::findFilterResult';
			}

			this._id = id;
			this._idResource = this.resource;
			this._idRootResource = rootResource;
			this._idMarkedAsFiltered = markedAsFiltered;
		}

		return this._id;
	}

	toString(): string {
		return `ExplorerItem: ${this.name}`;
	}

	get isRoot(): boolean {
		return !this._parent;
	}

	static create(fileService: IFileService, configService: IConfigurationService, filesConfigService: IFilesConfigurationService, raw: IFileStat, parent: ExplorerItem | undefined, resolveTo?: readonly URI[]): ExplorerItem {
		const stat = new ExplorerItem(raw.resource, fileService, configService, filesConfigService, parent, raw.isDirectory, raw.isSymbolicLink, raw.readonly, raw.locked, raw.name, raw.mtime, !raw.isFile && !raw.isDirectory);

		// Recursively add children if present
		if (stat.isDirectory) {
			if (raw.childrenLimitExceeded) {
				stat.childLimit = 'exceeded';
				return stat;
			}

			// isDirectoryResolved is a very important indicator in the stat model that tells if the folder was fully resolved
			// the folder is fully resolved if either it has a list of children or the client requested this by using the resolveTo
			// array of resource path to resolve.
			stat._isDirectoryResolved = !!raw.children || (!!resolveTo && resolveTo.some((r) => {
				return isEqualOrParent(r, stat.resource);
			}));

			// Recurse into children
			if (raw.children) {
				for (let i = 0, len = raw.children.length; i < len; i++) {
					const child = ExplorerItem.create(fileService, configService, filesConfigService, raw.children[i], stat, resolveTo);
					// The file service already resolves child resources from the folder resource
					stat.doAddChild(child, false);
				}
			}
		}

		return stat;
	}

	/**
	 * Merges the stat which was resolved from the disk with the local stat by copying over properties
	 * and children. The merge will only consider resolved stat elements to avoid overwriting data which
	 * exists locally.
	 */
	static mergeLocalWithDisk(disk: ExplorerItem, local: ExplorerItem): void {
		if (disk.resource.toString() !== local.resource.toString()) {
			return; // Merging only supported for stats with the same resource
		}

		if (local.layout && !disk.isDirectory) {
			throw new FileOperationError(localize('workspaceFolderNotDirectory', "The workspace folder is not a directory."), FileOperationResult.FILE_NOT_DIRECTORY);
		}

		// Stop merging when a folder is not resolved to avoid loosing local data
		const mergingDirectories = disk.isDirectory || local.isDirectory;
		if (mergingDirectories && !disk._isDirectoryResolved && (local._isDirectoryResolved || local.childrenLimitExceeded)) {
			return;
		}

		// Properties
		local.resource = disk.resource;
		if (!local.isRoot) {
			local.updateName(disk.name);
		}
		local._isDirectory = disk.isDirectory;
		local.isWorkspaceFolderLink = false;
		local._readonly = disk._readonly;
		local._locked = disk._locked;
		local._mtime = disk.mtime;
		local._isDirectoryResolved = disk._isDirectoryResolved;
		local.childLimit = disk.childLimit;
		local._isSymbolicLink = disk.isSymbolicLink;
		local.error = disk.error;

		// Merge Children if resolved
		if (mergingDirectories && disk._isDirectoryResolved) {

			// Map resource => stat
			const oldLocalChildren = new ResourceMap<ExplorerItem>();
			local.children.forEach(child => {
				oldLocalChildren.set(child.resource, child);
			});

			// Clear current children
			local.children.clear();

			// Merge received children. Their resources are already resolved from the disk resource, which local now uses.
			disk.children.forEach(diskChild => {
				const formerLocalChild = oldLocalChildren.get(diskChild.resource);
				// Existing child: merge
				if (formerLocalChild) {
					ExplorerItem.mergeLocalWithDisk(diskChild, formerLocalChild);
					local.doAddChild(formerLocalChild, formerLocalChild.resource !== diskChild.resource);
					oldLocalChildren.delete(diskChild.resource);
				}

				// New child: add
				else {
					local.doAddChild(diskChild, false);
				}
			});

			oldLocalChildren.forEach(oldChild => {
				if (oldChild instanceof NewExplorerItem) {
					local.addChild(oldChild);
				}
			});
		}
	}

	/**
	 * Adds a child element to this folder.
	 */
	addChild(child: ExplorerItem): void {
		this.doAddChild(child, true);
	}

	/**
	 * Adds a child element to this folder.
	 * @param updateResource Whether to derive the resource of the child from this folder. Resolving a
	 * resource is expensive for large folders, so only skip it when the resource is known to be up to date.
	 */
	private doAddChild(child: ExplorerItem, updateResource: boolean): void {
		// Inherit some parent properties to child
		child._parent = this;
		if (updateResource) {
			child.updateResource(false);
		}
		this.children.set(this.getPlatformAwareName(child.name), child);
	}

	getChild(name: string): ExplorerItem | undefined {
		return this.children.get(this.getPlatformAwareName(name));
	}

	hasSibling(name: string): boolean {
		const sibling = this.parent?.getChild(name);
		return !!sibling && !sibling.isWorkspaceFolderLink;
	}

	allowLargeFolder(): boolean {
		if (!this.childrenLimitExceeded) {
			return false;
		}
		this.childLimit = 'override';
		return true;
	}

	fetchChildren(sortOrder: SortOrder): ExplorerItem[] | Promise<ExplorerItem[]> {
		const workspaceFolder = this.workspaceFolder;
		const nestingConfig = this.configService.getValue<IFilesConfiguration>({ resource: workspaceFolder.workspaceFolderUri }).explorer.fileNesting;

		// fast path when the children can be resolved sync
		if (nestingConfig.enabled && this.nestedChildren) {
			return this.nestedChildren;
		}

		return (async () => {
			if (!this._isDirectoryResolved && !this.childrenLimitExceeded) {
				// Resolve metadata only when the mtime is needed since this can be expensive
				// Mtime is only used when the sort order is 'modified'
				const resolveMetadata = sortOrder === SortOrder.Modified;
				this.error = undefined;
				try {
					// An explicit override applies to this folder only, never to its descendants.
					const override = this.childLimit === 'override';
					const stat = await this.fileService.resolve(this.resource, {
						resolveSingleChildDescendants: !override,
						resolveMetadata,
						maxChildren: override ? undefined : ExplorerItem.MAX_CHILDREN
					});
					const resolved = ExplorerItem.create(this.fileService, this.configService, this.filesConfigService, stat, this);
					ExplorerItem.mergeLocalWithDisk(resolved, this);
				} catch (e) {
					this.childLimit = undefined;
					this.error = e;
					throw e;
				}
			}

			const workspaceChildren = this.ensureWorkspaceFolderChildren();
			if (this.childrenLimitExceeded) {
				const placeholder = new LargeFolderExplorerItem(this.fileService, this.configService, this.filesConfigService, this);
				return [placeholder, ...workspaceChildren, ...Array.from(this.children.values()).filter(child => child instanceof NewExplorerItem)];
			}

			const items: ExplorerItem[] = [];
			if (nestingConfig.enabled) {
				const fileChildren: [string, ExplorerItem][] = [];
				const dirChildren: [string, ExplorerItem][] = [];
				for (const child of this.children.entries()) {
					child[1].nestedParent = undefined;
					if (child[1].isDirectory) {
						dirChildren.push(child);
					} else {
						fileChildren.push(child);
					}
				}

				const nested = workspaceFolder.fileNester.nest(
					fileChildren.map(([name]) => name),
					this.getPlatformAwareName(this.name));

				for (const [fileEntryName, fileEntryItem] of fileChildren) {
					const nestedItems = nested.get(fileEntryName);
					if (nestedItems !== undefined) {
						fileEntryItem.nestedChildren = [];
						for (const name of nestedItems.keys()) {
							const child = assertReturnsDefined(this.children.get(name));
							fileEntryItem.nestedChildren.push(child);
							child.nestedParent = fileEntryItem;
						}
						items.push(fileEntryItem);
					} else {
						fileEntryItem.nestedChildren = undefined;
					}
				}

				for (const [_, dirEntryItem] of dirChildren.values()) {
					items.push(dirEntryItem);
				}
			} else {
				this.children.forEach(child => {
					items.push(child);
				});
			}
			return items;
		})();
	}

	private _fileNester: ExplorerFileNestingTrie | undefined;
	private get fileNester(): ExplorerFileNestingTrie {
		if (!this._fileNester) {
			const nestingConfig = this.configService.getValue<IFilesConfiguration>({ resource: this.workspaceFolderUri }).explorer.fileNesting;
			const patterns = Object.entries(nestingConfig.patterns)
				.filter(entry =>
					typeof (entry[0]) === 'string' && typeof (entry[1]) === 'string' && entry[0] && entry[1])
				.map(([parentPattern, childrenPatterns]) =>
					[
						this.getPlatformAwareName(parentPattern.trim()),
						childrenPatterns.split(',').map(p => this.getPlatformAwareName(p.trim().replace(/\u200b/g, '').trim()))
							.filter(p => p !== '')
					] as [string, string[]]);

			this._fileNester = new ExplorerFileNestingTrie(patterns);
		}
		return this._fileNester;
	}

	/**
	 * Removes a child element from this folder.
	 */
	removeChild(child: ExplorerItem): void {
		this.nestedChildren = undefined;
		this.children.delete(this.getPlatformAwareName(child.name));
	}

	forgetChildren(): void {
		this.children.clear();
		this.nestedChildren = undefined;
		this._isDirectoryResolved = false;
		this.childLimit = undefined;
		this._fileNester = undefined;
	}

	private getPlatformAwareName(name: string): string {
		return this.fileService.hasCapability(this.resource, FileSystemProviderCapabilities.PathCaseSensitive) ? name : name.toLowerCase();
	}

	/**
	 * Moves this element under a new parent element.
	 */
	move(newParent: ExplorerItem): void {
		const changeOwner = this.workspaceFolder !== newParent.workspaceFolder;
		this.nestedParent?.removeChild(this);
		this.nestedParent = undefined;
		// Nesting relates siblings in the source folder, not files that move with this item.
		for (const child of this.nestedChildren ?? []) {
			child.nestedParent = undefined;
		}
		this.nestedChildren = undefined;
		this._parent?.removeChild(this);
		newParent.removeChild(this); // make sure to remove any previous version of the file if any
		newParent.addChild(this);
		this.updateResource(true, changeOwner);
	}

	private updateResource(recursive: boolean, resetNesting = false): void {
		if (this._parent) {
			this.resource = joinPath(this._parent.resource, this.name);
		}

		if (recursive && this.isDirectory) {
			// In-place project boundaries can appear or disappear anywhere in a renamed subtree.
			resetNesting ||= !!this.root.layout?.children;
			if (resetNesting) {
				this._fileNester = undefined;
			}
			this.children.forEach(child => {
				if (child.isWorkspaceFolderLink) {
					this.removeChild(child);
					return;
				}
				if (resetNesting) {
					child.nestedParent = undefined;
					child.nestedChildren = undefined;
				}
				child.updateResource(true, resetNesting);
			});
		}
	}

	/**
	 * Tells this stat that it was renamed. This requires changes to all children of this stat (if any)
	 * so that the path property can be updated properly.
	 */
	rename(renamedStat: { name: string; mtime?: number }): void {

		// Merge a subset of Properties that can change on rename
		this.updateName(renamedStat.name);
		this._mtime = renamedStat.mtime;

		// Update Paths including children
		this.updateResource(true);
	}

	/**
	 * Returns a child stat from this stat that matches with the provided path.
	 * Will return "null" in case the child does not exist.
	 */
	find(resource: URI): ExplorerItem | null {
		// Return if path found
		// For performance reasons try to do the comparison as fast as possible
		const ignoreCase = !this.fileService.hasCapability(resource, FileSystemProviderCapabilities.PathCaseSensitive);
		const path = rtrim(this.resource.path, posix.sep);
		if (resource && this.resource.scheme === resource.scheme && equalsIgnoreCase(this.resource.authority, resource.authority) &&
			(ignoreCase ? startsWithIgnoreCase(resource.path, path) : resource.path.startsWith(path))) {
			return this.findByPath(rtrim(resource.path, posix.sep), path.length, ignoreCase);
		}

		return null; //Unable to find
	}

	private findByPath(path: string, index: number, ignoreCase: boolean): ExplorerItem | null {
		if (isEqual(rtrim(this.resource.path, posix.sep), path, ignoreCase)) {
			return this;
		}

		if (this.isDirectory) {
			// Ignore separtor to more easily deduct the next name to search
			while (index < path.length && path[index] === posix.sep) {
				index++;
			}

			let indexOfNextSep = path.indexOf(posix.sep, index);
			if (indexOfNextSep === -1) {
				// If there is no separator take the remainder of the path
				indexOfNextSep = path.length;
			}
			// The name to search is between two separators
			const name = path.substring(index, indexOfNextSep);

			const child = this.children.get(this.getPlatformAwareName(name));

			if (child) {
				// We found a child with the given name, search inside it
				return child.findByPath(path, indexOfNextSep, ignoreCase);
			}
		}

		return null;
	}

	// Find
	private markedAsFindResult = false;
	isMarkedAsFiltered(): boolean {
		return this.markedAsFindResult;
	}

	markItemAndParentsAsFiltered(): void {
		this.markedAsFindResult = true;
		this.parent?.markItemAndParentsAsFiltered();
	}

	unmarkItemAndChildren(): void {
		this.markedAsFindResult = false;
		this.children.forEach(child => child.unmarkItemAndChildren());
	}
}

export class LargeFolderExplorerItem extends ExplorerItem {
	readonly warning = localize('largeFolderWarning', "This folder contains more than {0} entries. Expanding it may make the window unresponsive.", ExplorerItem.MAX_CHILDREN.toLocaleString());

	constructor(fileService: IFileService, configService: IConfigurationService, filesConfigService: IFilesConfigurationService, readonly folder: ExplorerItem) {
		super(folder.resource, fileService, configService, filesConfigService, folder, false, false, true, false,
			localize('expandLargeFolder', "Expand Anyway ({0}+ entries)", ExplorerItem.MAX_CHILDREN.toLocaleString()));
	}

	override getId(): string {
		return `largeFolder:${super.getId()}`;
	}
}

export class NewExplorerItem extends ExplorerItem {
	constructor(fileService: IFileService, configService: IConfigurationService, filesConfigService: IFilesConfigurationService, parent: ExplorerItem, isDirectory: boolean) {
		super(URI.file(''), fileService, configService, filesConfigService, parent, isDirectory);
		this._isDirectoryResolved = true;
	}
}
