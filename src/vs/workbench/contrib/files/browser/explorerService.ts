/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../base/common/event.js';
import { localize } from '../../../../nls.js';
import { IWorkspaceContextService, IWorkspaceFolderData } from '../../../../platform/workspace/common/workspace.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { IFilesConfiguration, ISortOrderConfiguration, SortOrder, LexicographicOptions, SESSIONS_FILES_VIEW_ID, VIEW_ID } from '../common/files.js';
import { ExplorerItem, ExplorerModel } from '../common/explorerModel.js';
import { URI } from '../../../../base/common/uri.js';
import { FileOperationEvent, FileOperation, IFileService, FileChangesEvent, FileChangeType, IResolveFileOptions, FileSystemProviderCapabilities } from '../../../../platform/files/common/files.js';
import { dirname, basename } from '../../../../base/common/resources.js';
import { IConfigurationService, IConfigurationChangeEvent } from '../../../../platform/configuration/common/configuration.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IEditableData } from '../../../common/views.js';
import { IUriIdentityService } from '../../../../platform/uriIdentity/common/uriIdentity.js';
import { IBulkEditService, ResourceFileEdit } from '../../../../editor/browser/services/bulkEditService.js';
import { UndoRedoSource } from '../../../../platform/undoRedo/common/undoRedo.js';
import { IExplorerView, IExplorerService } from './files.js';
import { IProgressService, ProgressLocation, IProgressCompositeOptions, IProgressOptions } from '../../../../platform/progress/common/progress.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { Promises, RunOnceScheduler, Sequencer } from '../../../../base/common/async.js';
import { onUnexpectedError } from '../../../../base/common/errors.js';
import { ResourceMap } from '../../../../base/common/map.js';
import { equals } from '../../../../base/common/arrays.js';
import { IHostService } from '../../../services/host/browser/host.js';
import { IWorkbenchEnvironmentService } from '../../../services/environment/common/environmentService.js';
import { IExpression } from '../../../../base/common/glob.js';
import { ResourceGlobMatcher } from '../../../common/resources.js';
import { IFilesConfigurationService } from '../../../services/filesConfiguration/common/filesConfigurationService.js';
import { IDecorationsService } from '../../../services/decorations/common/decorations.js';
import { ExplorerDecorationsProvider } from './views/explorerDecorationsProvider.js';
import { IWorkingCopyFileService } from '../../../services/workingCopy/common/workingCopyFileService.js';

export const UNDO_REDO_SOURCE = new UndoRedoSource();

interface IExplorerMoveBatch {
	readonly targets: ResourceMap<URI>;
	readonly operations: Promise<void>[];
	readonly refreshes: Map<ExplorerItem, boolean>;
	readonly sourceParents: Set<ExplorerItem>;
	readonly targetParents: Set<ExplorerItem>;
	readonly movedItems: Set<ExplorerItem>;
}

export class ExplorerService implements IExplorerService {
	declare readonly _serviceBrand: undefined;

	private static readonly EXPLORER_FILE_CHANGES_REACT_DELAY = 500; // delay in ms to react to file changes to give our internal events a chance to react first

	private readonly disposables = new DisposableStore();
	private editable: { stat: ExplorerItem; data: IEditableData } | undefined;
	private isReplacingEditable = false;
	private shouldRefreshAfterEditing = false;
	private config: IFilesConfiguration['explorer'];
	private cutResources: URI[] | undefined;
	private readonly clipboardQueue = new Sequencer();
	private view: IExplorerView | undefined;
	private decorationsProviderRegistered = false;
	private model: ExplorerModel;
	private onFileChangesScheduler: RunOnceScheduler;
	private fileChangeEvents: FileChangesEvent[] = [];
	private revealExcludeMatcher: ResourceGlobMatcher;
	private readonly moveBatches = new Map<number, IExplorerMoveBatch>();
	private readonly pendingMoveSourceBatches = new Set<IExplorerMoveBatch>();

	constructor(
		@IFileService private fileService: IFileService,
		@IConfigurationService private configurationService: IConfigurationService,
		@IWorkspaceContextService private contextService: IWorkspaceContextService,
		@IClipboardService private clipboardService: IClipboardService,
		@IEditorService private editorService: IEditorService,
		@IUriIdentityService private readonly uriIdentityService: IUriIdentityService,
		@IBulkEditService private readonly bulkEditService: IBulkEditService,
		@IProgressService private readonly progressService: IProgressService,
		@IHostService hostService: IHostService,
		@IFilesConfigurationService private readonly filesConfigurationService: IFilesConfigurationService,
		@IDecorationsService private readonly decorationsService: IDecorationsService,
		@IWorkbenchEnvironmentService private readonly environmentService: IWorkbenchEnvironmentService,
		@IWorkingCopyFileService workingCopyFileService: IWorkingCopyFileService,
	) {
		this.config = this.configurationService.getValue('explorer');

		this.model = new ExplorerModel(this.contextService, this.uriIdentityService, this.fileService, this.configurationService, this.filesConfigurationService);
		this.disposables.add(this.model);
		this.disposables.add(workingCopyFileService.onWillRunWorkingCopyFileOperation(e => {
			if (e.operation === FileOperation.MOVE && e.files.length > 1) {
				const targets = new ResourceMap<URI>(resource => this.uriIdentityService.extUri.getComparisonKey(resource));
				for (const { source, target } of e.files) {
					if (source) {
						targets.set(source, target);
					}
				}
				const batch: IExplorerMoveBatch = { targets, operations: [], refreshes: new Map(), sourceParents: new Set(), targetParents: new Set(), movedItems: new Set() };
				this.moveBatches.set(e.correlationId, batch);
				this.pendingMoveSourceBatches.add(batch);
			}
		}));
		this.disposables.add(Event.any(workingCopyFileService.onDidRunWorkingCopyFileOperation, workingCopyFileService.onDidFailWorkingCopyFileOperation)(e => {
			this.finishMoveBatch(e.correlationId).catch(onUnexpectedError);
		}));
		this.disposables.add(this.fileService.onDidRunOperation(e => {
			const batches: IExplorerMoveBatch[] = [];
			if (e.isOperation(FileOperation.MOVE)) {
				for (const batch of this.moveBatches.values()) {
					if (this.uriIdentityService.extUri.isEqual(batch.targets.get(e.resource), e.target.resource)) {
						batches.push(batch);
					}
				}
			}
			const operation = this.onDidRunOperation(e, batches).catch(onUnexpectedError);
			for (const batch of batches) {
				batch.operations.push(operation);
			}
		}));

		this.onFileChangesScheduler = this.disposables.add(new RunOnceScheduler(async () => {
			const events = this.fileChangeEvents;
			this.fileChangeEvents = [];

			// Filter to the ones we care
			const types = [FileChangeType.DELETED];
			if (this.config.sortOrder === SortOrder.Modified) {
				types.push(FileChangeType.UPDATED);
			}

			let shouldRefresh = false;
			// For DELETED and UPDATED events go through the explorer model and check if any of the items got affected
			this.roots.forEach(r => {
				if (this.view && !shouldRefresh) {
					shouldRefresh = events.some(e => e.contains(r.resource, FileChangeType.DELETED)) || doesFileEventAffect(r, this.view, events, types);
				}
			});
			// For ADDED events we need to go through all the events and check if the explorer is already aware of some of them
			// Or if they affect not yet resolved parts of the explorer. If that is the case we will not refresh.
			events.forEach(e => {
				if (!shouldRefresh) {
					for (const resource of e.rawAdded) {
						// A restored workspace folder may already have an unresolved row in the tree.
						if (this.model.getWorkspaceFolder(resource, 'exact')) {
							shouldRefresh = true;
							break;
						}

						// Unlike file commands, native events can affect multiple roots sharing a path.
						const parentResource = dirname(resource);
						if (this.roots.some(root => {
							const parent = root.find(parentResource);
							if (!parent || (root.layout && this.model.getWorkspaceFolder(parent.resource)?.root !== root)) {
								return false;
							}
							const child = parent.getChild(basename(resource));
							return !child || child.isWorkspaceFolderLink;
						})) {
							shouldRefresh = true;
							break;
						}
					}
				}
			});

			if (shouldRefresh) {
				await this.refresh(false);
			}

		}, ExplorerService.EXPLORER_FILE_CHANGES_REACT_DELAY));

		this.disposables.add(this.fileService.onDidFilesChange(e => {
			this.fileChangeEvents.push(e);
			// Don't mess with the file tree while in the process of editing. #112293
			if (this.editable) {
				return;
			}
			if (!this.onFileChangesScheduler.isScheduled()) {
				this.onFileChangesScheduler.schedule();
			}
		}));
		this.disposables.add(this.configurationService.onDidChangeConfiguration(e => this.onConfigurationUpdated(e)));
		this.disposables.add(this.model.onDidChangeRoots(async () => {
			const edit = this.editable;
			if (edit && !this.roots.includes(edit.stat.root)) {
				await edit.data.onFinish(edit.stat.name, false);
			}
			await this.view?.setTreeInput();
		}));

		// Refresh explorer when window gets focus to compensate for missing file events #126817
		this.disposables.add(hostService.onDidChangeFocus(hasFocus => {
			if (hasFocus) {
				if (this.editable) {
					this.shouldRefreshAfterEditing = true;
				} else {
					this.refresh(false);
				}
			}
		}));
		this.revealExcludeMatcher = new ResourceGlobMatcher(
			(uri) => getRevealExcludes(configurationService.getValue<IFilesConfiguration>({ resource: uri })),
			(event) => event.affectsConfiguration('explorer.autoRevealExclude'),
			contextService, configurationService);
		this.disposables.add(this.revealExcludeMatcher);
	}

	get roots(): ExplorerItem[] {
		return this.model.roots;
	}

	get sortOrderConfiguration(): ISortOrderConfiguration {
		return {
			sortOrder: this.config.sortOrder,
			lexicographicOptions: this.config.sortOrderLexicographicOptions,
			reverse: this.config.sortOrderReverse,
		};
	}

	registerView(contextProvider: IExplorerView): void {
		this.view = contextProvider;

		// The explorer decorations are computed from this (window wide) model and
		// are therefore shared by all explorer views. Register the provider only
		// once, otherwise each view contributes its own badge and decorations
		// render multiple times per resource.
		if (!this.decorationsProviderRegistered) {
			this.decorationsProviderRegistered = true;
			const provider = this.disposables.add(new ExplorerDecorationsProvider(this.model));
			this.disposables.add(this.decorationsService.registerDecorationsProvider(provider));
		}
	}

	getViewId(): string {
		return this.environmentService.isSessionsWindow ? SESSIONS_FILES_VIEW_ID : VIEW_ID;
	}

	getContext(respectMultiSelection: boolean, ignoreNestedChildren: boolean = false): ExplorerItem[] {
		if (!this.view) {
			return [];
		}

		const items = new Set<ExplorerItem>(this.view.getContext(respectMultiSelection));
		items.forEach(item => {
			try {
				if (respectMultiSelection && !ignoreNestedChildren && this.view?.isItemCollapsed(item) && item.nestedChildren) {
					for (const child of item.nestedChildren) {
						items.add(child);
					}
				}
			} catch {
				// We will error out trying to resolve collapsed nodes that have not yet been resolved.
				// So we catch and ignore them in the multiSelect context
				return;
			}
		});

		return [...items].filter(item => !item.isPlaceholder);
	}

	/** Only use the first root when there is no focus, never when a placeholder has focus. */
	getFileOperationTarget(): ExplorerItem {
		const target = this.view?.getContext(false)[0] ?? this.roots[0];
		if (!target || target.isPlaceholder || target.isWorkspaceFolderLink) {
			throw new Error(localize('unavailableFolder', "The selected folder is unavailable."));
		}
		return target;
	}

	async applyBulkEdit(edit: ResourceFileEdit[], options: { undoLabel: string; progressLabel: string; confirmBeforeUndo?: boolean; progressLocation?: ProgressLocation.Explorer | ProgressLocation.Window; token?: CancellationToken }): Promise<void> {
		const cancellationTokenSource = new CancellationTokenSource(options.token);
		const location = options.progressLocation ?? ProgressLocation.Window;
		const cancellable = !options.token && this.canCancelBulkEdit(edit);
		let progressOptions;
		if (location === ProgressLocation.Window) {
			progressOptions = {
				location: location,
				title: options.progressLabel,
				cancellable,
			} satisfies IProgressOptions;
		} else {
			progressOptions = {
				location: location,
				title: options.progressLabel,
				cancellable,
				delay: 500,
			} satisfies IProgressCompositeOptions;
		}
		try {
			const promise = this.progressService.withProgress(progressOptions, async progress => {
				await this.bulkEditService.apply(edit, {
					undoRedoSource: UNDO_REDO_SOURCE,
					label: options.undoLabel,
					code: 'undoredo.explorerOperation',
					progress,
					token: cancellationTokenSource.token,
					confirmBeforeUndo: options.confirmBeforeUndo
				});
			}, () => cancellationTokenSource.cancel());
			await this.progressService.withProgress({ location: ProgressLocation.Explorer, delay: 500 }, () => promise);
		} finally {
			cancellationTokenSource.dispose();
		}
	}

	/**
	 * Cancelling can stop file edits between moves or copies, and while the contents
	 * of a file are copied. Copies that a file system provider performs natively
	 * and renames within a provider cannot be stopped once started.
	 */
	private canCancelBulkEdit(edits: ResourceFileEdit[]): boolean {
		let transfers = 0;
		let canStopTransfer = false;
		for (const { oldResource, newResource, options } of edits) {
			if (oldResource && newResource) {
				transfers++;
				canStopTransfer ||= oldResource.scheme !== newResource.scheme || (!!options?.copy && !this.fileService.hasCapability(oldResource, FileSystemProviderCapabilities.FileFolderCopy));
			}
		}

		return transfers > 1 || canStopTransfer;
	}

	hasViewFocus(): boolean {
		return !!this.view && this.view.hasFocus();
	}

	// IExplorerService methods

	findClosest(resource: URI): ExplorerItem | null {
		return this.model.findClosest(resource);
	}

	findClosestRoot(resource: URI): ExplorerItem | null {
		return this.model.findClosestRoot(resource);
	}

	getWorkspaceFolder(resource: URI, match?: 'closest' | 'exact'): IWorkspaceFolderData | undefined {
		return this.model.getWorkspaceFolder(resource, match);
	}

	async setEditable(stat: ExplorerItem, data: IEditableData | null): Promise<void> {
		if (!this.view) {
			return;
		}

		if (!data) {
			if (this.editable && this.editable.stat !== stat) {
				return; // a newer edit session has replaced the one of this item
			}
			this.editable = undefined;
		} else {
			const previous = this.editable;
			if (previous && previous.stat !== stat) {
				// Cancel the replaced edit session so that it can clean up, for example remove the
				// placeholder item of a new file which would otherwise resolve to its parent folder.
				// Keep a deferred refresh until this session finishes: it would discard its item.
				this.isReplacingEditable = true;
				try {
					await previous.data.onFinish(previous.stat.name, false);
				} finally {
					this.isReplacingEditable = false;
				}
			}
			this.editable = { stat, data };
			this.onFileChangesScheduler.cancel();
		}
		const isEditing = this.isEditable(stat);
		try {
			await this.view.setEditable(stat, isEditing);
		} catch {
			// The view could not show the input box, for example because the parent of the item is no longer in the tree.
			// Cancel the edit session, otherwise the explorer keeps ignoring opened files and file changes until a reload.
			const editableData = isEditing ? this.getEditableData(stat) : undefined;
			if (editableData) {
				await editableData.onFinish(stat.name, false);
			}
			return;
		}


		if (!this.editable && !this.isReplacingEditable) {
			if (this.shouldRefreshAfterEditing) {
				this.shouldRefreshAfterEditing = false;
				await this.refresh(false);
			}
			if (this.fileChangeEvents.length && !this.onFileChangesScheduler.isScheduled()) {
				this.onFileChangesScheduler.schedule();
			}
		}
	}

	setToCopy(items: ExplorerItem[], cut: boolean): Promise<void> {
		const resources = items.map(item => item.resource);
		return this.clipboardQueue.queue(async () => {
			await this.clipboardService.writeResources(resources);
			this.updateCutState(items, cut && resources.length ? resources : undefined);
		});
	}

	private updateCutState(items: ExplorerItem[], resources: URI[] | undefined): void {
		const previousCut = this.cutResources;
		this.cutResources = resources;
		// The original rows may have been replaced by a layout change.
		this.view?.itemsCopied(items, !!resources, previousCut?.flatMap(uri => this.model.findAll(uri)));
	}

	clearCut(): Promise<void> {
		return this.clipboardQueue.queue(async () => {
			if (this.cutResources) {
				this.updateCutState([], undefined);
			}
		});
	}

	getClipboardResourcesForPaste(): Promise<{ resources: URI[]; move: boolean }> {
		return this.clipboardQueue.queue(async () => {
			const resources = await this.clipboardService.readResources();
			if (!this.cutResources) {
				return { resources, move: false };
			}
			// Another clipboard producer can replace an Explorer cut without calling setToCopy.
			const move = equals(this.cutResources, resources, (a, b) => this.uriIdentityService.extUri.isEqual(a, b));
			this.updateCutState([], undefined);
			if (move) {
				await this.clipboardService.writeResources([]);
			}
			return { resources, move };
		});
	}

	isCut(resource: URI): boolean {
		return this.cutResources?.some(uri => this.uriIdentityService.extUri.isEqual(uri, resource)) ?? false;
	}

	getEditable(): { stat: ExplorerItem; data: IEditableData } | undefined {
		return this.editable;
	}

	getEditableData(stat: ExplorerItem): IEditableData | undefined {
		return this.editable && this.editable.stat === stat ? this.editable.data : undefined;
	}

	isEditable(stat: ExplorerItem | undefined): boolean {
		return !!this.editable && (this.editable.stat === stat || !stat);
	}

	async select(resource: URI, reveal?: boolean | string): Promise<void> {
		if (!this.view) {
			return;
		}

		// If file or parent matches exclude patterns, do not reveal unless reveal argument is 'force'
		const ignoreRevealExcludes = reveal === 'force';

		const fileStat = this.findClosest(resource);
		if (fileStat) {
			if (!this.shouldAutoRevealItem(fileStat, ignoreRevealExcludes)) {
				return;
			}
			await this.view.selectResource(fileStat.resource, reveal);
			return Promise.resolve(undefined);
		}

		const root = this.model.resolveWorkspaceFolder(resource);
		if (!root) {
			return undefined;
		}

		// Don't reapply the limit to already expanded ancestors on the way to the target.
		resource = resource.with({ query: root.resource.query, fragment: root.resource.fragment });
		let parent = root;
		for (const name of this.uriIdentityService.extUri.relativePath(root.resource, resource)?.split('/') ?? []) {
			const child = parent.getChild(name);
			if (!child?.isDirectory) {
				break;
			}
			parent = child;
		}

		const options: IResolveFileOptions = { resolveTo: [resource], resolveMetadata: this.config.sortOrder === SortOrder.Modified, maxChildren: ExplorerItem.MAX_CHILDREN };
		try {
			const stat = await this.fileService.resolve(parent.resource, options);

			// Convert to model
			const modelStat = ExplorerItem.create(this.fileService, this.configurationService, this.filesConfigurationService, stat, parent.parent, options.resolveTo);
			// Update Input with disk Stat
			ExplorerItem.mergeLocalWithDisk(modelStat, parent);
			const item = parent.find(resource);
			await this.view.refresh(true, parent);

			// Once item is resolved, check again if folder should be expanded
			if (item && !this.shouldAutoRevealItem(item, ignoreRevealExcludes)) {
				return;
			}
			await this.view.selectResource(item ? item.resource : undefined, reveal);
		} catch (error) {
			parent.error = error;
			await this.view.refresh(false, parent);
		}
	}

	async refresh(reveal = true): Promise<void> {
		// Do not refresh the tree when it is showing temporary nodes (phantom elements)
		if (this.view?.hasPhantomElements()) {
			return;
		}

		this.model.roots.forEach(r => r.forgetChildren());
		if (this.view) {
			await this.view.refresh(true);
			const resource = this.editorService.activeEditor?.resource;
			const autoReveal = this.configurationService.getValue<IFilesConfiguration>().explorer.autoReveal;

			if (reveal && resource && autoReveal) {
				// We did a top level refresh, reveal the active file #67118
				this.select(resource, autoReveal);
			}
		}
	}

	// File events

	private async finishMoveBatch(correlationId: number): Promise<void> {
		const batch = this.moveBatches.get(correlationId);
		if (!batch) {
			return;
		}
		this.moveBatches.delete(correlationId);
		try {
			// File service events are synchronous, but their model/view handlers can still be running.
			await Promises.settled(batch.operations);
			// Reconcile every source before destinations, including parents that serve both roles.
			const sources = this.refreshMoveSources(batch).finally(() => this.pendingMoveSourceBatches.delete(batch));
			const refreshTargets = async () => {
				await Promises.settled(Array.from(batch.refreshes).filter(([item]) => batch.targetParents.has(item)).map(([item, recursive]) => this.refreshMoveParent(item, recursive)));
			};
			await Promises.settled([sources, sources.then(refreshTargets, refreshTargets)]);
		} finally {
			this.pendingMoveSourceBatches.delete(batch);
			this.clearMoveBatch(batch);
		}
	}

	private async refreshMoveParent(item: ExplorerItem, recursive: boolean): Promise<void> {
		if (!this.disposables.isDisposed) {
			await this.view?.refresh(recursive, item);
		}
	}

	private async refreshMoveSources(batch: IExplorerMoveBatch): Promise<void> {
		const sources = Array.from(batch.refreshes).filter(([item]) => batch.sourceParents.has(item) || !batch.targetParents.has(item));
		for (const [item] of sources) {
			batch.sourceParents.delete(item);
			if (!batch.targetParents.has(item)) {
				batch.refreshes.delete(item);
			}
		}
		await Promises.settled(sources.map(([item, recursive]) => this.refreshMoveParent(item, recursive)));
	}

	private refreshInterleavedMoveSources(items: readonly ExplorerItem[], batches: readonly IExplorerMoveBatch[]): Promise<void> | undefined {
		const affected = Array.from(this.pendingMoveSourceBatches).filter(batch => !batches.includes(batch) && Array.from(batch.movedItems).some(moved => items.some(item => isEqualOrAncestorItem(item, moved))));
		if (!affected.length) {
			return undefined;
		}
		// A moved item may now be owned by another parent. Remove its stale source rows before that parent is refreshed.
		return Promises.settled(affected.map(batch => this.refreshMoveSources(batch))).then(() => undefined, onUnexpectedError);
	}

	private clearMoveBatch(batch: IExplorerMoveBatch): void {
		batch.targets.clear();
		batch.operations.length = 0;
		batch.refreshes.clear();
		batch.sourceParents.clear();
		batch.targetParents.clear();
		batch.movedItems.clear();
	}

	private async refreshMove(recursive: boolean, item: ExplorerItem | undefined, batches: readonly IExplorerMoveBatch[], role?: 'source' | 'target'): Promise<void> {
		if (this.disposables.isDisposed) {
			return;
		}
		if (item && batches.length) {
			for (const batch of batches) {
				batch.refreshes.set(item, recursive || batch.refreshes.get(item) === true);
				if (role === 'source') {
					batch.sourceParents.add(item);
				} else if (role === 'target') {
					batch.targetParents.add(item);
				}
			}
		} else {
			await this.view?.refresh(recursive, item);
		}
	}

	private async onDidRunOperation(e: FileOperationEvent, batches: readonly IExplorerMoveBatch[]): Promise<void> {
		// When nesting, changes to one file in a folder may impact the rendered structure
		// of all the folder's immediate children, thus a recursive refresh is needed.
		// Ideally the tree would be able to recusively refresh just one level but that does not yet exist.
		const shouldDeepRefresh = this.config.fileNesting.enabled || (this.config.workspaceFolderLayout === 'nested' && e.isOperation(FileOperation.MOVE) && e.target.isDirectory);

		// Add
		if (e.isOperation(FileOperation.CREATE) || e.isOperation(FileOperation.COPY)) {
			const addedElement = e.target;
			const parentResource = dirname(addedElement.resource);
			const parents = this.model.findAll(parentResource);

			if (parents.length) {

				// Add the new file to its parent (Model)
				await Promise.all(parents.map(async p => {
					// We have to check if the parent is resolved #29177
					const resolveMetadata = this.config.sortOrder === `modified`;
					if (!p.isDirectoryResolved && !p.childrenLimitExceeded) {
						const stat = await this.fileService.resolve(p.resource, { resolveMetadata, maxChildren: ExplorerItem.MAX_CHILDREN });
						if (stat) {
							const modelStat = ExplorerItem.create(this.fileService, this.configurationService, this.filesConfigurationService, stat, p.parent);
							ExplorerItem.mergeLocalWithDisk(modelStat, p);
						}
					}

					if (p.childrenLimitExceeded) {
						return;
					}

					const childElement = ExplorerItem.create(this.fileService, this.configurationService, this.filesConfigurationService, addedElement, p.parent);
					// Make sure to remove any previous version of the file if any
					p.removeChild(childElement);
					p.addChild(childElement);
					// Refresh the Parent (View)
					await this.view?.refresh(shouldDeepRefresh, p);
				}));
			}
		}

		// Move (including Rename)
		else if (e.isOperation(FileOperation.MOVE)) {
			const oldResource = e.resource;
			const newElement = e.target;
			const oldParentResource = dirname(oldResource);
			const newParentResource = dirname(newElement.resource);
			const modelElements = this.model.findAll(oldResource).filter(item => !item.isRoot);
			const sameParentMove = modelElements.every(e => !e.nestedParent) && this.uriIdentityService.extUri.isEqual(oldParentResource, newParentResource);
			const interleavedSources = this.refreshInterleavedMoveSources(modelElements, batches);
			const trackMovedItems = () => {
				for (const batch of batches) {
					for (const modelElement of modelElements) {
						batch.movedItems.add(modelElement);
					}
				}
			};

			// Handle Rename
			if (sameParentMove) {
				modelElements.forEach(modelElement => modelElement.rename(newElement));
				trackMovedItems();
				if (interleavedSources) {
					await interleavedSources;
				}
				await Promise.all(modelElements.map(modelElement => this.refreshMove(shouldDeepRefresh, modelElement.parent, batches)));
			}

			// Handle Move
			else {
				const newParents = this.model.findAll(newParentResource);
				if (newParents.length && modelElements.length) {
					// Move in Model
					const moves = modelElements.map((modelElement, index) => {
						const oldParent = modelElement.parent;
						const oldNestedParent = modelElement.nestedParent;
						modelElement.move(newParents[index]);
						return { oldParent, oldNestedParent, newParent: newParents[index] };
					});
					trackMovedItems();
					if (interleavedSources) {
						await interleavedSources;
					}
					await Promise.all(moves.map(async ({ oldParent, oldNestedParent, newParent }) => {
						if (oldNestedParent) {
							await this.refreshMove(false, oldNestedParent, batches, 'source');
						}
						await this.refreshMove(false, oldParent, batches, 'source');
						await this.refreshMove(shouldDeepRefresh, newParent, batches, 'target');
					}));
				} else if (interleavedSources) {
					await interleavedSources;
				}
			}
		}

		// Delete
		else if (e.isOperation(FileOperation.DELETE)) {
			const modelElements = this.model.findAll(e.resource);
			await Promise.all(modelElements.map(async modelElement => {
				if (modelElement.parent) {
					// Remove Element from Parent (Model)
					const parent = modelElement.parent;
					parent.removeChild(modelElement);
					this.view?.focusNext();

					const oldNestedParent = modelElement.nestedParent;
					if (oldNestedParent) {
						oldNestedParent.removeChild(modelElement);
						await this.view?.refresh(false, oldNestedParent);
					}
					// Refresh Parent (View)
					await this.view?.refresh(shouldDeepRefresh, parent);

					if (this.view?.getFocus().length === 0) {
						this.view?.focusLast();
					}
				}
			}));
		}
	}

	// Check if an item matches a explorer.autoRevealExclude pattern
	private shouldAutoRevealItem(item: ExplorerItem | undefined, ignore: boolean): boolean {
		if (item === undefined || ignore) {
			return true;
		}
		if (this.revealExcludeMatcher.matches(item.resource, name => item.hasSibling(name))) {
			return false;
		}
		const folder = item.workspaceFolder;
		for (let parent = item === folder ? undefined : item.parent; parent && parent !== folder; parent = parent.parent) {
			if (this.revealExcludeMatcher.matches(parent.resource)) {
				return false;
			}
		}
		return true;
	}

	private async onConfigurationUpdated(event: IConfigurationChangeEvent): Promise<void> {
		if (!event.affectsConfiguration('explorer')) {
			return;
		}

		let shouldRefresh = false;

		if (event.affectsConfiguration('explorer.fileNesting')) {
			shouldRefresh = true;
		}

		const configuration = this.configurationService.getValue<IFilesConfiguration>();

		const configSortOrder = configuration?.explorer?.sortOrder || SortOrder.Default;
		if (this.config.sortOrder !== configSortOrder) {
			shouldRefresh = this.config.sortOrder !== undefined;
		}

		const configLexicographicOptions = configuration?.explorer?.sortOrderLexicographicOptions || LexicographicOptions.Default;
		if (this.config.sortOrderLexicographicOptions !== configLexicographicOptions) {
			shouldRefresh = shouldRefresh || this.config.sortOrderLexicographicOptions !== undefined;
		}
		const sortOrderReverse = configuration?.explorer?.sortOrderReverse || false;

		if (this.config.sortOrderReverse !== sortOrderReverse) {
			shouldRefresh = shouldRefresh || this.config.sortOrderReverse !== undefined;
		}

		this.config = configuration.explorer;

		if (shouldRefresh) {
			await this.refresh();
		}
	}

	dispose(): void {
		this.disposables.dispose();
		for (const batch of this.moveBatches.values()) {
			this.clearMoveBatch(batch);
		}
		this.moveBatches.clear();
		this.pendingMoveSourceBatches.clear();
		this.view = undefined;
	}
}

function isEqualOrAncestorItem(item: ExplorerItem, candidate: ExplorerItem): boolean {
	for (let current: ExplorerItem | undefined = candidate; current; current = current.parent) {
		if (current === item) {
			return true;
		}
	}
	return false;
}

function doesFileEventAffect(item: ExplorerItem, view: IExplorerView, events: FileChangesEvent[], types: FileChangeType[]): boolean {
	for (const [_name, child] of item.children) {
		// Look up the events before checking visibility, which runs the expensive explorer filter for every child
		const isAffected = events.some(e => e.contains(child.resource, ...types));
		if (!isAffected && !(child.isDirectory && (child.isDirectoryResolved || child.containsWorkspaceFolder) && events.some(e => e.affects(withoutQueryAndFragment(child.resource), ...types)))) {
			continue;
		}

		if (view.isItemVisible(child) && (isAffected || doesFileEventAffect(child, view, events, types))) {
			return true;
		}
	}

	return false;
}

/**
 * File change events key a query and fragment after the path segments, so a folder only
 * matches the changes beneath it without them.
 */
function withoutQueryAndFragment(resource: URI): URI {
	return resource.query || resource.fragment ? resource.with({ query: '', fragment: '' }) : resource;
}

function getRevealExcludes(configuration: IFilesConfiguration): IExpression {
	const revealExcludes = configuration?.explorer?.autoRevealExclude;

	if (!revealExcludes) {
		return {};
	}

	return revealExcludes;
}
