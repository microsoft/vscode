/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../../base/common/uri.js';
import { Emitter } from '../../../../../base/common/event.js';
import { basename, isEqual } from '../../../../../base/common/resources.js';
import { IRange, Range } from '../../../../../editor/common/core/range.js';
import { isLocation } from '../../../../../editor/common/languages.js';
import { combinedDisposable, Disposable, DisposableMap, IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { IChatRequestFileEntry, IChatRequestVariableEntry, isPromptFileVariableEntry } from '../../common/attachments/chatVariableEntries.js';
import { FileChangeType, FileOperation, IFileService } from '../../../../../platform/files/common/files.js';
import { ISharedWebContentExtractorService } from '../../../../../platform/webContentExtractor/common/webContentExtractor.js';
import { Schemas } from '../../../../../base/common/network.js';
import { IChatAttachmentResolveService } from './chatAttachmentResolveService.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { equals } from '../../../../../base/common/objects.js';
import { groupByMap } from '../../../../../base/common/collections.js';
import { Iterable } from '../../../../../base/common/iterator.js';
import { onUnexpectedError } from '../../../../../base/common/errors.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { IWorkingCopyFileService } from '../../../../services/workingCopy/common/workingCopyFileService.js';
import { getMovedResource, moveFileVariableEntry, MovedResourceMapper, ReservedIdPredicate } from '../../common/attachments/chatAttachmentMove.js';

export interface IChatAttachmentChangeEvent {
	readonly deleted: readonly string[];
	readonly added: readonly IChatRequestVariableEntry[];
	readonly updated: readonly IChatRequestVariableEntry[];
}

/** A file or folder was moved, as when it is renamed in the Explorer. */
export interface IChatAttachmentMoveEvent {
	/** Where the move took a resource, or `undefined` when it left the resource where it is. */
	readonly getMovedResource: MovedResourceMapper;
	/**
	 * The attachments that follow what was moved, from the id that they had to
	 * the id that they have now, which is the one of an attachment that was
	 * already there when the moved resource was attached twice.
	 */
	readonly renamed: ReadonlyMap<string, string>;
	/** The ids that what follows the move does not take, see {@link ReservedIdPredicate}. */
	readonly isReservedId: ReservedIdPredicate;
}

/** A move that is under way, during which the file watchers report what is moved or replaced as deleted. */
interface IPendingMove {
	readonly files: readonly IMovedFile[];
	/** The files by the comparison key of their source, as moving many files reports each of them. */
	readonly filesBySource: ReadonlyMap<string, readonly IMovedFile[]>;
	/** The files that the file service reported as moved so far. */
	readonly completed: Set<IMovedFile>;
	/**
	 * The files that the file service reported as copied so far, as it does for
	 * a move to another file system, which deletes the source afterwards, with
	 * whether what was copied is a folder.
	 */
	readonly copied: Map<IMovedFile, boolean>;
	/** The attachments that were reported as deleted, by id, with the resource that the report is about. */
	readonly deleted: Map<string, URI>;
}

interface IMovedFile {
	readonly source: URI;
	readonly target: URI;
}

export class ChatAttachmentModel extends Disposable {

	private readonly _attachments = new Map<string, IChatRequestVariableEntry>();
	private readonly _fileWatchers = this._register(new DisposableMap<IChatRequestFileEntry['id'], IDisposable>());
	private readonly _pendingMoves = new Map<number, IPendingMove>();
	private readonly _reservedIdProviders = new Set<() => Iterable<string>>();

	private _onDidChange = this._register(new Emitter<IChatAttachmentChangeEvent>());
	readonly onDidChange = this._onDidChange.event;

	private readonly _onDidMoveResource = this._register(new Emitter<IChatAttachmentMoveEvent>());
	/**
	 * Fires when a file or folder was moved, once the attachments follow it and
	 * before {@link onDidChange} reports them, so that whatever else refers to
	 * the moved resource in the input follows along.
	 */
	readonly onDidMoveResource = this._onDidMoveResource.event;

	constructor(
		@IFileService private readonly fileService: IFileService,
		@ISharedWebContentExtractorService private readonly webContentExtractorService: ISharedWebContentExtractorService,
		@IChatAttachmentResolveService private readonly chatAttachmentResolveService: IChatAttachmentResolveService,
		@IWorkingCopyFileService workingCopyFileService: IWorkingCopyFileService,
		@IUriIdentityService private readonly uriIdentityService: IUriIdentityService,
	) {
		super();

		// Only a move that succeeded reports where it took the resource.
		this._register(this.fileService.onDidRunOperation(e => {
			if (e.isOperation(FileOperation.MOVE)) {
				this._moveResource(e.resource, e.target.resource, e.target.isDirectory);
			} else if (e.isOperation(FileOperation.COPY)) {
				for (const { move, file } of this._getPendingFiles(e.resource, e.target.resource)) {
					move.copied.set(file, e.target.isDirectory);
				}
			}
		}));
		// The file watchers can report the source of a move as deleted before the move reports its target.
		this._register(workingCopyFileService.onWillRunWorkingCopyFileOperation(e => {
			if (e.operation === FileOperation.MOVE) {
				const files = e.files.flatMap(({ source, target }) => source ? [{ source, target }] : []);
				const filesBySource = groupByMap(files, file => this.uriIdentityService.extUri.getComparisonKey(file.source));
				this._pendingMoves.set(e.correlationId, { files, filesBySource, completed: new Set(), copied: new Map(), deleted: new Map() });
			}
		}));
		this._register(workingCopyFileService.onDidRunWorkingCopyFileOperation(e => this._endPendingMove(e.correlationId, true).then(undefined, onUnexpectedError)));
		this._register(workingCopyFileService.onDidFailWorkingCopyFileOperation(e => this._endPendingMove(e.correlationId, false).then(undefined, onUnexpectedError)));
	}

	/** The files of the moves under way that move `source` to `target`. */
	private _getPendingFiles(source: URI, target: URI): { readonly move: IPendingMove; readonly file: IMovedFile }[] {
		const extUri = this.uriIdentityService.extUri;
		const sourceKey = extUri.getComparisonKey(source);
		const result: { readonly move: IPendingMove; readonly file: IMovedFile }[] = [];
		for (const move of this._pendingMoves.values()) {
			for (const file of move.filesBySource.get(sourceKey) ?? []) {
				if (extUri.isEqual(file.target, target)) {
					result.push({ move, file });
				}
			}
		}
		return result;
	}

	/**
	 * Holds back the report that an attachment was deleted while a move that
	 * takes it elsewhere, or that puts another file in its place, is under way.
	 */
	private _deferDeletion(attachment: IChatRequestVariableEntry, uri: URI): boolean {
		const extUri = this.uriIdentityService.extUri;
		for (const move of this._pendingMoves.values()) {
			if (move.files.some(file => extUri.isEqualOrParent(uri, file.source) || extUri.isEqualOrParent(uri, file.target))) {
				move.deleted.set(attachment.id, uri);
				return true;
			}
		}
		return false;
	}

	private async _endPendingMove(correlationId: number, succeeded: boolean): Promise<void> {
		const move = this._pendingMoves.get(correlationId);
		if (!move) {
			return;
		}
		try {
			// A move to another file system is reported as a copy, which only the operation tells from one:
			// it moved the file when it succeeded, or when it failed after the copy took the place of its source.
			for (const file of move.files) {
				if (move.completed.has(file) || !(succeeded || (move.copied.has(file) && !await this.fileService.exists(file.source)))) {
					continue;
				}
				if (this._store.isDisposed) {
					return;
				}
				this._moveResource(file.source, file.target, move.copied.get(file));
			}
		} finally {
			// Deletions are held back until every file of the move is where it ended up.
			this._pendingMoves.delete(correlationId);
		}
		await this._removeDeleted(move.deleted);
	}

	/**
	 * Removes the attachments that were reported as deleted during a move and
	 * are gone: those that did not follow the move, and that the move did not
	 * put a file or folder of their kind in the place of.
	 */
	private async _removeDeleted(deleted: ReadonlyMap<string, URI>): Promise<void> {
		const getAttached = (id: string, uri: URI) => {
			const attachment = this._attachments.get(id);
			const current = attachment && IChatRequestVariableEntry.toUri(attachment);
			return current && this.uriIdentityService.extUri.isEqual(current, uri) ? attachment : undefined;
		};
		for (const [id, uri] of deleted) {
			if (!getAttached(id, uri)) {
				continue;
			}
			const isDirectory = await this.fileService.stat(uri).then(stat => stat.isDirectory, () => undefined);
			const attachment = this._store.isDisposed ? undefined : getAttached(id, uri);
			if (attachment && (isDirectory === undefined || ((attachment.kind === 'file' || attachment.kind === 'directory') && (attachment.kind === 'directory') !== isDirectory))) {
				this.updateContext([id], Iterable.empty());
			}
		}
	}

	/**
	 * Registers ids that what follows a move does not take, besides those of
	 * the attachments that are not files or folders: those of such attachments
	 * that can come back, as when undo restores the snapshot of an image. The
	 * ids are asked for when a file or folder is moved, rather than kept.
	 */
	registerReservedIdProvider(provider: () => Iterable<string>): IDisposable {
		this._reservedIdProviders.add(provider);
		return toDisposable(() => this._reservedIdProviders.delete(provider));
	}

	get attachments(): ReadonlyArray<IChatRequestVariableEntry> {
		return Array.from(this._attachments.values());
	}

	get size(): number {
		return this._attachments.size;
	}

	getAttachmentIDs() {
		return new Set(this._attachments.keys());
	}

	async addFile(uri: URI, range?: IRange) {
		if (/\.(png|jpe?g|gif|bmp|webp)$/i.test(uri.path)) {
			const context = await this.asImageVariableEntry(uri);
			if (context) {
				this.addContext(context);
			}
			return;
		} else if (uri.scheme === Schemas.vscodeBrowser) {
			const entry = await this.chatAttachmentResolveService.resolveEditorAttachContext({ resource: uri });
			if (entry) {
				this.addContext(entry);
			}
			return;
		} else {
			this.addContext(this.asFileVariableEntry(uri, range));
		}
	}

	addFolder(uri: URI) {
		const entry: IChatRequestVariableEntry = {
			kind: 'directory',
			value: uri,
			id: uri.toString(),
			name: basename(uri),
		};
		this.addContext(entry);
	}

	clear(clearStickyAttachments: boolean = false): void {
		if (clearStickyAttachments) {
			const deleted = Array.from(this._attachments.keys());
			this._attachments.clear();
			this._fileWatchers.clearAndDisposeAll();
			this._onDidChange.fire({ deleted, added: [], updated: [] });
		} else {
			const deleted: string[] = [];
			const allIds = Array.from(this._attachments.keys());
			for (const id of allIds) {
				const entry = this._attachments.get(id);
				if (entry && !isPromptFileVariableEntry(entry)) {
					this._attachments.delete(id);
					this._fileWatchers.deleteAndDispose(id);
					deleted.push(id);
				}
			}
			this._onDidChange.fire({ deleted, added: [], updated: [] });
		}
	}

	addContext(...attachments: IChatRequestVariableEntry[]) {
		attachments = attachments.filter(attachment => !this._attachments.has(attachment.id));
		this.updateContext(Iterable.empty(), attachments);
	}

	clearAndSetContext(...attachments: IChatRequestVariableEntry[]) {
		this.updateContext(Array.from(this._attachments.keys()), attachments);
	}

	delete(...variableEntryIds: string[]) {
		this.updateContext(variableEntryIds, Iterable.empty());
	}

	updateContext(toDelete: Iterable<string>, upsert: Iterable<IChatRequestVariableEntry>) {
		const deleted: string[] = [];
		const added: IChatRequestVariableEntry[] = [];
		const updated: IChatRequestVariableEntry[] = [];

		for (const id of toDelete) {
			const item = this._attachments.get(id);
			if (item) {
				this._attachments.delete(id);
				deleted.push(id);
				this._fileWatchers.deleteAndDispose(id);
			}
		}

		for (const item of upsert) {
			const oldItem = this._attachments.get(item.id);
			if (!oldItem) {
				this._attachments.set(item.id, item);
				added.push(item);
				this._watchAttachment(item);
				this._maybeResolveDirectoryImageCount(item);
			} else if (!equals(oldItem, item)) {
				this._fileWatchers.deleteAndDispose(item.id);
				this._attachments.set(item.id, item);
				updated.push(item);
				this._watchAttachment(item);
				this._maybeResolveDirectoryImageCount(item);
			}
		}

		if (deleted.length > 0 || added.length > 0 || updated.length > 0) {
			this._onDidChange.fire({ deleted, added, updated });
		}
	}

	private _maybeResolveDirectoryImageCount(attachment: IChatRequestVariableEntry): void {
		// Resolve the folder's image count asynchronously so the UI can warn when
		// it exceeds the model's per-request image limit. Skip if already resolved.
		if (attachment.kind !== 'directory' || typeof attachment.imageCount === 'number' || !URI.isUri(attachment.value)) {
			return;
		}
		const uri = attachment.value;
		this.chatAttachmentResolveService.countDirectoryImages(uri).then(imageCount => {
			const current = this._attachments.get(attachment.id);
			if (current && current.kind === 'directory' && typeof current.imageCount !== 'number' && URI.isUri(current.value) && isEqual(current.value, uri)) {
				this.updateContext(Iterable.empty(), [{ ...current, imageCount }]);
			}
		}, onUnexpectedError);
	}

	private _watchAttachment(attachment: IChatRequestVariableEntry): void {
		const uri = IChatRequestVariableEntry.toUri(attachment);
		if (!uri || uri.scheme !== Schemas.file) {
			return;
		}

		const watcher = this.fileService.createWatcher(uri, { recursive: false, excludes: [] });
		const onDidChangeListener = watcher.onDidChange(e => {
			if (e.contains(uri, FileChangeType.DELETED)) {
				if (!this._deferDeletion(attachment, uri)) {
					this.updateContext([attachment.id], Iterable.empty());
				}
			}
		});

		this._fileWatchers.set(attachment.id, combinedDisposable(onDidChangeListener, watcher));
	}

	/**
	 * Makes the files and folders that were attached follow a move, each in
	 * its place among the attachments, including those that the prompt refers
	 * to, whose references follow the move as well.
	 */
	private _moveResource(source: URI, target: URI, targetIsDirectory?: boolean): void {
		if (source.toString() === target.toString()) {
			return;
		}
		const extUri = this.uriIdentityService.extUri;
		for (const { move, file } of this._getPendingFiles(source, target)) {
			move.completed.add(file);
		}
		// What follows the move does not take the id of another kind of attachment, such as the snapshot of an image.
		const reserved = new Set(Iterable.map(Iterable.filter(this._attachments.values(), attachment => attachment.kind !== 'file' && attachment.kind !== 'directory'), attachment => attachment.id));
		for (const provider of this._reservedIdProviders) {
			for (const id of provider()) {
				reserved.add(id);
			}
		}
		const isReservedId: ReservedIdPredicate = id => reserved.has(id);
		const mapper: MovedResourceMapper = resource => getMovedResource(resource, source, target, extUri);

		const moved = new Map<string, IChatRequestVariableEntry>();
		for (const [id, attachment] of this._attachments) {
			const movedAttachment = moveFileVariableEntry(attachment, mapper, isReservedId);
			if (movedAttachment) {
				moved.set(id, movedAttachment);
			}
		}

		const renamed = new Map<string, string>();
		const deleted: string[] = [];
		const added: IChatRequestVariableEntry[] = [];
		const updated: IChatRequestVariableEntry[] = [];
		if (moved.size) {
			const attachments = [...this._attachments];
			const attached = new Map(attachments.filter(([id]) => !moved.has(id)));
			// The attachments that a moved attachment takes the place of.
			const replaced = new Set<string>();
			this._attachments.clear();
			for (const [id, attachment] of attachments) {
				const movedAttachment = moved.get(id);
				if (!movedAttachment) {
					if (!replaced.has(id)) {
						this._attachments.set(id, attachment);
					}
					continue;
				}
				const owner = movedAttachment.id === id ? undefined : attached.get(movedAttachment.id);
				// The watcher of the source reports the move as a deletion.
				this._fileWatchers.deleteAndDispose(id);
				if (movedAttachment.id === id) {
					this._attachments.set(id, movedAttachment);
					updated.push(movedAttachment);
					continue;
				}
				deleted.push(id);
				renamed.set(id, movedAttachment.id);
				// A resource that was moved onto one that is attached is attached already, as is
				// one that the prompt refers to when it is moved onto one that was attached.
				if (owner && (this._isSameAttachment(owner, movedAttachment) || (owner.kind === movedAttachment.kind && !owner.range && movedAttachment.range))) {
					continue;
				}
				// An attachment of the same resource that is spelled otherwise takes the spelling of the move.
				const same = owner ? undefined : Iterable.find(attached.values(), candidate => this._isSameAttachment(candidate, movedAttachment));
				if (same) {
					this._attachments.delete(same.id);
					this._fileWatchers.deleteAndDispose(same.id);
					attached.delete(same.id);
					replaced.add(same.id);
					deleted.push(same.id);
					renamed.set(same.id, movedAttachment.id);
				}
				if (owner) {
					// A file that is moved onto a folder takes its place, or the other way around.
					replaced.add(owner.id);
					updated.push(movedAttachment);
				} else {
					added.push(movedAttachment);
				}
				this._attachments.set(movedAttachment.id, movedAttachment);
				attached.set(movedAttachment.id, movedAttachment);
			}
			for (const attachment of [...added, ...updated]) {
				this._watchAttachment(attachment);
				this._maybeResolveDirectoryImageCount(attachment);
			}
		}
		// The move replaced what was at its target, whose watcher reports the replacement as a deletion.
		for (const attachment of [...this._attachments.values()]) {
			const uri = IChatRequestVariableEntry.toUri(attachment);
			if (!uri || added.includes(attachment) || updated.includes(attachment) || !extUri.isEqual(uri, target)) {
				continue;
			}
			if (targetIsDirectory !== undefined && (attachment.kind === 'file' || attachment.kind === 'directory') && (attachment.kind === 'directory') !== targetIsDirectory) {
				// A folder took the place of an attached file, or the other way around.
				this._attachments.delete(attachment.id);
				this._fileWatchers.deleteAndDispose(attachment.id);
				deleted.push(attachment.id);
			} else if (this._fileWatchers.has(attachment.id)) {
				this._watchAttachment(attachment);
			}
		}

		this._onDidMoveResource.fire({ getMovedResource: mapper, renamed, isReservedId });
		if (deleted.length || added.length || updated.length) {
			this._onDidChange.fire({ deleted, added, updated });
		}
	}

	/** Whether two attachments are the same file, folder, or selection, however their resource is spelled. */
	private _isSameAttachment(a: IChatRequestVariableEntry, b: IChatRequestVariableEntry): boolean {
		const extUri = this.uriIdentityService.extUri;
		if (a.kind !== b.kind || !a.range !== !b.range) {
			return false;
		}
		if (URI.isUri(a.value) && URI.isUri(b.value)) {
			return extUri.isEqual(a.value, b.value);
		}
		return isLocation(a.value) && isLocation(b.value) && extUri.isEqual(a.value.uri, b.value.uri) && Range.equalsRange(a.value.range, b.value.range);
	}

	// ---- create utils

	asFileVariableEntry(uri: URI, range?: IRange): IChatRequestFileEntry {
		return {
			kind: 'file',
			value: range ? { uri, range } : uri,
			id: uri.toString() + (range?.toString() ?? ''),
			name: basename(uri),
		};
	}

	// Gets an image variable for a given URI, which may be a file or a web URL
	async asImageVariableEntry(uri: URI): Promise<IChatRequestVariableEntry | undefined> {
		if (uri.scheme === Schemas.file && await this.fileService.canHandleResource(uri)) {
			return await this.chatAttachmentResolveService.resolveImageEditorAttachContext(uri);
		} else if (uri.scheme === Schemas.http || uri.scheme === Schemas.https) {
			const extractedImages = await this.webContentExtractorService.readImage(uri, CancellationToken.None);
			if (extractedImages) {
				return await this.chatAttachmentResolveService.resolveImageEditorAttachContext(uri, extractedImages);
			}
		}

		return undefined;
	}

}
