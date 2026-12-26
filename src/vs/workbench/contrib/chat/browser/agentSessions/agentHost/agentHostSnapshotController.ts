/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Promises, Sequencer } from '../../../../../../base/common/async.js';
import { VSBuffer } from '../../../../../../base/common/buffer.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { Disposable, MutableDisposable } from '../../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../../base/common/network.js';
import { autorun, constObservable, derived, derivedOpts, disposableObservableValue, IObservable, IReader, observableSignal, observableValue, transaction } from '../../../../../../base/common/observable.js';
import { basename } from '../../../../../../base/common/resources.js';
import { URI } from '../../../../../../base/common/uri.js';
import { localize } from '../../../../../../nls.js';
import { ITextModel } from '../../../../../../editor/common/model.js';
import { toAgentHostContentUri } from '../../../../../../platform/agentHost/common/agentHostUri.js';
import { IAgentConnection } from '../../../../../../platform/agentHost/common/agentService.js';
import { normalizeFileEdit } from '../../../../../../platform/agentHost/common/fileEditDiff.js';
import { FileEditKind, ToolCallStatus, type ISessionFileDiff, type ToolCallState } from '../../../../../../platform/agentHost/common/state/sessionState.js';
import { FileOperationError, FileOperationResult, IFileService } from '../../../../../../platform/files/common/files.js';
import { ILogService } from '../../../../../../platform/log/common/log.js';
import { IWorkingCopyService } from '../../../../../services/workingCopy/common/workingCopyService.js';
import { IChatProgress, IChatWorkspaceEdit } from '../../../common/chatService/chatService.js';
import { ChatEditingSessionState, IChatEditingSession, IEditSessionDiffStats, IEditSessionEntryDiff, IModifiedFileEntry, IStreamingEdits } from '../../../common/editing/chatEditingService.js';
import { IChatRequestDisablement, IChatResponseModel } from '../../../common/model/chatModel.js';
import { ChatEditingSnapshotTextModelContentProvider } from '../../chatEditing/chatEditingTextModelContentProviders.js';
import { AgentHostEditReview } from './agentHostEditReview.js';
import { AgentHostCheckpointReview } from './agentHostCheckpointReview.js';
import { fileEditsToExternalEdits, type IToolCallFileEdit } from './stateToProgressAdapter.js';

const NO_ENTRIES: readonly IModifiedFileEntry[] = [];

/**
 * One checkpoint per request. Accumulates the before/after content URIs of
 * completed tool calls or a provider's turn changeset so the request's edits can be
 * undone/redone on disk during {@link AgentHostSnapshotController.restoreSnapshot}.
 */
interface IAgentHostCheckpoint {
	readonly requestId: string;
	readonly edits: IToolCallFileEdit[];
	turnEditsResolved: boolean;
	/** Tool-call IDs whose edits have already been folded into `edits`. */
	readonly seenToolCallIds: Set<string>;
}

/**
 * A thin {@link IChatEditingSession} for agent host sessions. The agent host
 * has its own diff / changeset machinery and renders file edits via the
 * dedicated {@link IChatExternalEdit} progress part — so this session only
 * needs to support the chat-level "restore to checkpoint" UX.
 *
 * Concretely it implements:
 * - {@link restoreSnapshot} (writes before/after content to disk)
 * - {@link requestDisablement} (so disabled-request UI works after restore)
 * - {@link getSnapshotUri} / {@link getSnapshotContents} (so checkpoint diff
 *   viewers can resolve historical content)
 *
 * Everything else is a no-op / empty observable / `undefined`. In particular:
 * - `entries` is empty unless an {@link AgentHostEditReview} is attached
 *   (`chat.editor.workingSet.enabled`); then they are the files of the
 *   session's Working Set, which the editor's keep/undo UI shows
 * - no streaming-edits APIs: the agent host writes files itself
 *
 * Undo/redo granularity is per-request: every request occupies one checkpoint
 * regardless of how many tool calls it ran. The `stopId` parameters on
 * {@link restoreSnapshot}, {@link getSnapshotUri}, and {@link getSnapshotContents}
 * are accepted for interface compatibility but ignored.
 * The forward branch remains available for redo until the next prompt commits
 * the truncation of the host's conversation history.
 *
 * Hydrated by the session handler as turns and tool calls arrive, with
 * optional turn changesets resolved when checkpoint content is needed.
 */
export class AgentHostSnapshotController extends Disposable implements IChatEditingSession {

	readonly checkpointReview: AgentHostCheckpointReview;
	private readonly _review = this._register(disposableObservableValue<AgentHostEditReview | undefined>(this, undefined));
	private readonly _reviewBinding = this._register(new MutableDisposable());

	/** True when the edits of this chat can be kept or undone. */
	readonly supportsKeepUndo = this._review.map(review => review !== undefined);

	/** A reviewing session participates in the editor's keep/undo overlay, like local chat. */
	readonly isGlobalEditingSession = this.supportsKeepUndo;

	readonly state: IObservable<ChatEditingSessionState> = constObservable(ChatEditingSessionState.Idle);
	readonly entries: IObservable<readonly IModifiedFileEntry[]> = derived(this, reader => this._review.read(reader)?.entries.read(reader) ?? NO_ENTRIES);
	readonly additionalReviewFiles = derived(this, reader => this._review.read(reader)?.fileChanges.read(reader) ?? []);

	readonly requestDisablement: IObservable<IChatRequestDisablement[]> = derivedOpts(
		{ equalsFn: (a, b) => a.length === b.length && a.every((v, i) => v.requestId === b[i].requestId) },
		reader => {
			this._checkpointOrderChanged.read(reader);
			const currentIdx = this._currentCheckpointIndex.read(reader);
			const disabled: IChatRequestDisablement[] = [];
			for (let i = currentIdx + 1; i < this._checkpoints.length; i++) {
				disabled.push({ requestId: this._checkpoints[i].requestId });
			}
			return disabled;
		},
	);

	readonly canUndo: IObservable<boolean> = derived(this, r => this._currentCheckpointIndex.read(r) >= 0);
	readonly canRedo: IObservable<boolean> = derived(this, r => {
		this._checkpointOrderChanged.read(r);
		return this._currentCheckpointIndex.read(r) < this._checkpoints.length - 1;
	});

	private readonly _onDidDispose = this._register(new Emitter<void>());
	readonly onDidDispose: Event<void> = this._onDidDispose.event;

	private _checkpoints: IAgentHostCheckpoint[] = [];
	private _historyIds = new Set<string>();
	private readonly _checkpointOrderChanged = observableSignal(this);
	private readonly _currentCheckpointIndex = observableValue<number>(this, -1);
	private readonly _undoRedoSequencer = new Sequencer();

	/**
	 * @param _connection The session's connection, whose `resourceUris` map checkpoint files into this window's
	 * URI space, so a restore writes the files the workbench opens.
	 * @param _connectionAuthority The authority through which recorded contents are read from the host.
	 */
	constructor(
		readonly chatSessionResource: URI,
		private readonly _connection: Pick<IAgentConnection, 'resourceUris'>,
		private readonly _connectionAuthority: string,
		private readonly _turnEdits: {
			readonly getChanges: (requestId: string) => IObservable<readonly IEditSessionEntryDiff[]> | undefined;
			readonly resolve: (requestId: string) => Promise<readonly ISessionFileDiff[] | undefined>;
		} | undefined,
		@ILogService private readonly _logService: ILogService,
		@IFileService private readonly _fileService: IFileService,
		@IWorkingCopyService private readonly _workingCopyService: IWorkingCopyService,
	) {
		super();
		this.checkpointReview = this._register(new AgentHostCheckpointReview(_fileService, _logService));
	}

	// ---- Keep / Undo review -------------------------------------------------

	/** Owns editor review while enabled, releasing it immediately when the preference changes. */
	attachReview(enabled: IObservable<boolean>, createReview: () => AgentHostEditReview): void {
		this._reviewBinding.value = autorun(reader => {
			const review = enabled.read(reader) ? createReview() : undefined;
			review?.setCheckpointReview(this.checkpointReview);
			this._review.set(review, undefined);
		});
	}

	get review(): AgentHostEditReview | undefined {
		return this._review.get();
	}

	// ---- Hydration from protocol state --------------------------------------

	/**
	 * Ensures a checkpoint exists for the given request. Called at the start
	 * of every turn (and during history hydration) so {@link requestDisablement}
	 * and {@link restoreSnapshot} can reference every request, even ones that
	 * produce no file edits.
	 *
	 * Splices away stale checkpoints past the current index (undo branch
	 * semantics) when a new request arrives after a checkpoint restore.
	 */
	ensureRequestCheckpoint(requestId: string): void {
		// Idempotent on existing requests.
		if (this._checkpoints.some(cp => cp.requestId === requestId)) {
			return;
		}

		// Splice the forward branch when starting a brand-new request after
		// the user restored a checkpoint.
		const currentIdx = this._currentCheckpointIndex.get();
		if (currentIdx < this._checkpoints.length - 1) {
			this._checkpoints.splice(currentIdx + 1);
		}

		this._checkpoints.push({ requestId, edits: [], turnEditsResolved: false, seenToolCallIds: new Set() });

		// Advance the cursor to the new checkpoint. Otherwise the just-added
		// request would appear in requestDisablement (it would sit forward of
		// the cursor) and the chat UI would render it as a disabled turn.
		transaction(tx => {
			this._currentCheckpointIndex.set(this._checkpoints.length - 1, tx);
		});
	}

	/** Reconciles completed turns in transcript order, retaining local checkpoints and the reader's restore boundary. */
	reconcileHistoryCheckpoints(ids: readonly string[]): ReadonlySet<string> {
		const previous = this._checkpoints;
		const existing = new Map(previous.map(cp => [cp.requestId, cp]));
		const history = new Set(ids);
		const localsBefore = new Map<string, IAgentHostCheckpoint[]>();
		let localTail: IAgentHostCheckpoint[] = [];
		for (const cp of previous) {
			// A steering turn can reach history before the local request it followed.
			if (history.has(cp.requestId)) {
				if (localTail.length) {
					localsBefore.set(cp.requestId, localTail);
					localTail = [];
				}
			} else if (!this._historyIds.has(cp.requestId)) {
				localTail.push(cp);
			}
		}
		const toHydrate = new Set<string>();
		const ordered: IAgentHostCheckpoint[] = [];
		for (const requestId of history) {
			const cp = existing.get(requestId);
			if (!cp || !this._historyIds.has(requestId)) {
				toHydrate.add(requestId);
			}
			ordered.push(...(localsBefore.get(requestId) ?? []));
			ordered.push(cp ?? { requestId, edits: [], turnEditsResolved: false, seenToolCallIds: new Set<string>() });
		}
		ordered.push(...localTail);
		this._historyIds = history;
		const index = this._currentCheckpointIndex.get();
		let nextIndex = ordered.length - 1;
		if (index < previous.length - 1) {
			const retained = new Set(ordered);
			const firstDisabled = previous.slice(index + 1).find(cp => retained.has(cp));
			const lastEnabled = previous.slice(0, index + 1).findLast(cp => retained.has(cp));
			nextIndex = firstDisabled ? ordered.indexOf(firstDisabled) - 1 : lastEnabled ? ordered.indexOf(lastEnabled) : nextIndex;
		}
		this._checkpoints = ordered;
		transaction(tx => {
			this._currentCheckpointIndex.set(nextIndex, tx);
			this._checkpointOrderChanged.trigger(tx);
		});
		return toHydrate;
	}

	/**
	 * Folds a completed tool call's file edits into the checkpoint for the
	 * given request. Idempotent on `toolCallId`.
	 */
	addToolCallEdits(requestId: string, tc: ToolCallState): void {
		if (tc.status !== ToolCallStatus.Completed) {
			return;
		}

		this.ensureRequestCheckpoint(requestId);

		const cp = this._checkpoints.find(c => c.requestId === requestId);
		if (!cp || cp.seenToolCallIds.has(tc.toolCallId)) {
			return;
		}
		cp.seenToolCallIds.add(tc.toolCallId);

		const fileEdits = fileEditsToExternalEdits(tc);
		if (fileEdits.length === 0) {
			return;
		}
		this._addCheckpointEdits(cp, fileEdits);
	}

	private _addCheckpointEdits(cp: IAgentHostCheckpoint, fileEdits: readonly IToolCallFileEdit[], replace = false): void {
		const authority = this._connectionAuthority;
		const resourceUris = this._connection.resourceUris;
		for (const edit of fileEdits) {
			const resource = resourceUris.fromAgentHost(edit.resource);
			const entry: IToolCallFileEdit = {
				kind: edit.kind,
				resource,
				originalResource: edit.originalResource ? resourceUris.fromAgentHost(edit.originalResource) : undefined,
				beforeContentUri: edit.beforeContentUri ? toAgentHostContentUri(edit.beforeContentUri, authority, edit.originalResource ?? edit.resource) : undefined,
				afterContentUri: edit.afterContentUri ? toAgentHostContentUri(edit.afterContentUri, authority, edit.resource) : undefined,
				undoStopId: edit.undoStopId,
				diff: edit.diff,
			};

			// Multiple tool calls in one request may touch the same file
			// (e.g. create→edit, edit→delete). Fold each new edit into the
			// prior one for the same resource so the checkpoint stores a
			// single net before/after pair per file. Otherwise
			// _writeCheckpointContent would apply duplicate writes in
			// parallel and race to leave the file in an undefined state.
			const existingIdx = cp.edits.findIndex(e => e.resource.toString() === resource.toString());
			if (existingIdx < 0) {
				cp.edits.push(entry);
			} else {
				cp.edits[existingIdx] = replace ? entry : mergeFileEdit(cp.edits[existingIdx], entry);
			}
		}
	}

	// ---- Snapshots ----------------------------------------------------------

	private _findCheckpointIndex(requestId: string): number {
		return this._checkpoints.findIndex(cp => cp.requestId === requestId);
	}

	async restoreSnapshot(requestId: string, _stopId: string | undefined): Promise<void> {
		return this._undoRedoSequencer.queue(async () => {
			const cpIdx = this._findCheckpointIndex(requestId);
			if (cpIdx < 0) {
				this._logService.warn(`[AgentHostSnapshotController] No checkpoint found for requestId=${requestId}`);
				return;
			}

			// Restore to before this request: target one slot before it.
			await this._navigateToCheckpointIndex(cpIdx - 1);
		});
	}

	/**
	 * Steps a single checkpoint backwards, undoing the edits of the current
	 * checkpoint. The "Undo" UI invokes this once per click.
	 */
	async undoInteraction(): Promise<void> {
		return this._undoRedoSequencer.queue(async () => {
			const currentIdx = this._currentCheckpointIndex.get();
			if (currentIdx < 0) {
				return;
			}
			await this._navigateToCheckpointIndex(currentIdx - 1);
		});
	}

	/**
	 * Steps a single checkpoint forwards, redoing the edits of the next
	 * checkpoint.
	 *
	 * Implementing this is essential: the "Redo" action repeatedly calls this
	 * while {@link canRedo} is `true`, so a no-op implementation would spin
	 * forever and hang the window.
	 */
	async redoInteraction(): Promise<void> {
		return this._undoRedoSequencer.queue(async () => {
			const currentIdx = this._currentCheckpointIndex.get();
			if (currentIdx >= this._checkpoints.length - 1) {
				return;
			}
			await this._navigateToCheckpointIndex(currentIdx + 1);
		});
	}

	/**
	 * Moves the on-disk file state and the checkpoint cursor to `targetIdx`,
	 * writing each crossed checkpoint's before/after content. Must run inside
	 * the {@link _undoRedoSequencer} to avoid racing writes.
	 */
	private async _navigateToCheckpointIndex(targetIdx: number): Promise<void> {
		const currentIdx = this._currentCheckpointIndex.get();
		// Older pages can arrive while the file operations are pending.
		const boundary = this._checkpoints[Math.max(0, targetIdx)];
		const crossed = this._checkpoints.slice(Math.min(currentIdx, targetIdx) + 1, Math.max(currentIdx, targetIdx) + 1);
		const undo = targetIdx < currentIdx;
		const reviewCheckpoints = undo ? this._checkpoints.slice(targetIdx + 1) : crossed;
		let order = this._checkpoints;
		const verifyRestoreRange = () => {
			if (order === this._checkpoints) {
				return;
			}
			const boundaryIndex = this._checkpoints.indexOf(boundary);
			const target = targetIdx < 0 ? boundaryIndex - 1 : boundaryIndex;
			const current = this._currentCheckpointIndex.get();
			const start = Math.min(current, target) + 1;
			if (boundaryIndex < 0 || current - target !== currentIdx - targetIdx || !crossed.every((cp, i) => this._checkpoints[start + i] === cp)) {
				throw new Error(localize('agentHostSnapshot.historyChanged', "The chat history changed while restoring the checkpoint."));
			}
			order = this._checkpoints;
		};
		// A failed fetch must leave every file and the checkpoint cursor at the original boundary.
		await Promise.all(crossed.map(checkpoint => this._resolveCheckpointEdits(checkpoint)));
		const affectedResources = crossed.flatMap(checkpoint => checkpoint.edits.flatMap(edit => edit.originalResource ? [edit.resource, edit.originalResource] : [edit.resource]));
		const updateReview = await this.checkpointReview.prepareRestore(
			reviewCheckpoints,
			undo,
			affectedResources,
		);
		const getDirtyError = () => {
			const resource = affectedResources.find(resource => this._workingCopyService.isDirty(resource));
			return resource ? new Error(localize('agentHostSnapshot.dirtyFile', "Save or revert unsaved changes to '{0}' before restoring a checkpoint.", basename(resource))) : undefined;
		};
		const beforeRestoreError = getDirtyError();
		if (beforeRestoreError) {
			throw beforeRestoreError;
		}
		const failures: Error[] = [];
		for (const checkpoint of undo ? [...crossed].reverse() : crossed) {
			verifyRestoreRange();
			try {
				await this._writeCheckpointContent(checkpoint, undo ? 'before' : 'after');
			} catch (error) {
				failures.push(error instanceof Error ? error : new Error(String(error)));
			}
		}
		const afterRestoreError = getDirtyError();
		if (afterRestoreError) {
			failures.push(afterRestoreError);
		}

		verifyRestoreRange();
		transaction(tx => {
			const boundaryIndex = this._checkpoints.indexOf(boundary);
			this._currentCheckpointIndex.set(targetIdx < 0 ? Math.max(-1, boundaryIndex - 1) : boundaryIndex, tx);
			if (!undo || failures.length === 0) {
				updateReview(tx);
			}
		});
		if (failures.length > 0) {
			throw new Error(localize('agentHostSnapshot.restoreFailed', "Could not restore every file. Use Undo or Redo to recover the checkpoint. {0}", failures.map(error => error.message).join(' ')));
		}
	}

	getSnapshotUri(requestId: string, uri: URI, _stopId: string | undefined): URI | undefined {
		const cp = this._checkpoints.find(c => c.requestId === requestId);
		const hasFile = cp?.edits.some(e => e.resource.toString() === uri.toString())
			|| this._turnEdits?.getChanges(requestId)?.get().some(edit => edit.modifiedURI.toString() === uri.toString());
		if (!cp || !hasFile) {
			return undefined;
		}
		return ChatEditingSnapshotTextModelContentProvider.getSnapshotFileURI(this.chatSessionResource, requestId, '', uri.path, uri.scheme, uri.authority);
	}

	async getSnapshotContents(requestId: string, uri: URI, _stopId: string | undefined): Promise<VSBuffer | undefined> {
		const cp = this._checkpoints.find(c => c.requestId === requestId);
		if (!cp) {
			return undefined;
		}
		await this._resolveCheckpointEdits(cp);
		const uriStr = uri.toString();
		// Use the last edit for this file in the request — that's the
		// "after-content" the diff viewer wants to display.
		let edit: IToolCallFileEdit | undefined;
		for (let i = cp.edits.length - 1; i >= 0; i--) {
			if (cp.edits[i].resource.toString() === uriStr) {
				edit = cp.edits[i];
				break;
			}
		}
		if (!edit) {
			return undefined;
		}
		try {
			if (!edit.afterContentUri) {
				return VSBuffer.fromByteArray([]);
			}
			const content = await this._fileService.readFile(edit.afterContentUri);
			return content.value;
		} catch (err) {
			this._logService.warn(`[AgentHostSnapshotController] Failed to fetch snapshot content`, err);
			return undefined;
		}
	}

	async getSnapshotModel(_requestId: string, _undoStop: string | undefined, _snapshotUri: URI): Promise<ITextModel | null> {
		return null;
	}

	hasEditsInRequest(requestId: string, reader?: IReader): boolean {
		const cp = this._checkpoints.find(c => c.requestId === requestId);
		return !!cp && (cp.edits.length > 0 || (this._turnEdits?.getChanges(requestId)?.read(reader).length ?? 0) > 0);
	}

	// ---- Keep / Undo, delegated to the review when attached -----------------

	async show(previousChanges?: boolean): Promise<void> {
		await this._review.get()?.show(this, previousChanges);
	}
	getEntry(uri: URI): IModifiedFileEntry | undefined {
		return this._review.get()?.getEntry(uri);
	}
	async resolveEntry(uri: URI): Promise<IModifiedFileEntry | undefined> {
		return this._review.get()?.resolveEntry(uri);
	}
	readEntry(uri: URI, reader: IReader): IModifiedFileEntry | undefined {
		return this._review.read(reader)?.readEntry(uri, reader);
	}
	async accept(...uris: URI[]): Promise<void> {
		await this._review.get()?.accept(...uris);
	}
	async reject(...uris: URI[]): Promise<void> {
		await this._review.get()?.reject(...uris);
	}

	// ---- Unsupported / no-op (agent host owns edits server-side) ------------

	getEntryDiffBetweenStops(_uri: URI, _requestId: string | undefined, _stopId: string | undefined): IObservable<IEditSessionEntryDiff | undefined> | undefined { return undefined; }
	getEntryDiffBetweenRequests(_uri: URI, _startRequestId: string, _stopRequestId: string): IObservable<IEditSessionEntryDiff | undefined> { return constObservable(undefined); }
	getDiffsForFilesInSession(): IObservable<readonly IEditSessionEntryDiff[]> { return constObservable([]); }
	getDiffsForFilesInRequest(_requestId: string): IObservable<readonly IEditSessionEntryDiff[]> { return constObservable([]); }
	getDiffForSession(): IObservable<IEditSessionDiffStats> { return constObservable({ added: 0, removed: 0 }); }

	async triggerExplanationGeneration(): Promise<void> { /* no-op */ }
	clearExplanations(): void { /* no-op */ }
	hasExplanations(): boolean { return false; }

	startStreamingEdits(_resource: URI, _responseModel: IChatResponseModel, _inUndoStop: string | undefined): IStreamingEdits {
		throw new Error('Not supported for agent host sessions');
	}
	applyWorkspaceEdit(_edit: IChatWorkspaceEdit, _responseModel: IChatResponseModel, _undoStopId: string): void {
		throw new Error('Not supported for agent host sessions');
	}
	async startExternalEdits(_responseModel: IChatResponseModel, _operationId: number, _resources: URI[], _undoStopId: string, _contentFor?: URI[]): Promise<IChatProgress[]> {
		throw new Error('Not supported for agent host sessions');
	}
	async stopExternalEdits(_responseModel: IChatResponseModel, _operationId: number, _contentFor?: URI[]): Promise<IChatProgress[]> {
		throw new Error('Not supported for agent host sessions');
	}

	// ---- Stop / Dispose -----------------------------------------------------

	async stop(_clearState?: boolean): Promise<void> {
		this.dispose();
	}

	override dispose(): void {
		this._review.set(undefined, undefined);
		this._onDidDispose.fire();
		super.dispose();
	}

	// ---- Private helpers ----------------------------------------------------

	/** Loads authoritative turn snapshots for providers that do not report edits on tool calls. */
	private async _resolveCheckpointEdits(checkpoint: IAgentHostCheckpoint): Promise<void> {
		if (checkpoint.turnEditsResolved) {
			return;
		}
		const edits = await this._turnEdits?.resolve(checkpoint.requestId);
		if (!edits) {
			return;
		}
		const fileEdits: IToolCallFileEdit[] = [];
		for (const edit of edits) {
			const normalized = normalizeFileEdit(edit);
			if (normalized) {
				fileEdits.push({
					...normalized,
					originalResource: normalized.kind === FileEditKind.Rename ? normalized.beforeUri : undefined,
					undoStopId: checkpoint.requestId,
					diff: edit.diff,
				});
			}
		}
		this._addCheckpointEdits(checkpoint, fileEdits, true);
		checkpoint.turnEditsResolved = true;
	}

	private async _writeCheckpointContent(checkpoint: IAgentHostCheckpoint, direction: 'before' | 'after'): Promise<void> {
		const ops = checkpoint.edits.map(async edit => {
			try {
				if (direction === 'before') {
					// Undoing this edit
					switch (edit.kind) {
						case FileEditKind.Create:
							await this._deleteCheckpointFile(edit.resource);
							break;
						case FileEditKind.Delete:
							if (edit.beforeContentUri) {
								await this._writeCheckpointFile(edit.resource, edit.beforeContentUri);
							}
							break;
						case FileEditKind.Rename:
							if (edit.originalResource) {
								await this._moveCheckpointFile(edit.resource, edit.originalResource, edit.beforeContentUri);
							}
							if (edit.beforeContentUri && edit.originalResource) {
								await this._writeCheckpointFile(edit.originalResource, edit.beforeContentUri);
							}
							break;
						case FileEditKind.Edit:
							if (edit.beforeContentUri) {
								await this._writeCheckpointFile(edit.resource, edit.beforeContentUri);
							}
							break;
					}
				} else {
					// Redoing this edit
					switch (edit.kind) {
						case FileEditKind.Create:
							if (edit.afterContentUri) {
								await this._writeCheckpointFile(edit.resource, edit.afterContentUri);
							}
							break;
						case FileEditKind.Delete:
							await this._deleteCheckpointFile(edit.resource);
							break;
						case FileEditKind.Rename:
							if (edit.originalResource) {
								await this._moveCheckpointFile(edit.originalResource, edit.resource, edit.afterContentUri);
							}
							if (edit.afterContentUri) {
								await this._writeCheckpointFile(edit.resource, edit.afterContentUri);
							}
							break;
						case FileEditKind.Edit:
							if (edit.afterContentUri) {
								await this._writeCheckpointFile(edit.resource, edit.afterContentUri);
							}
							break;
					}
				}
			} catch (err) {
				this._logService.warn(`[AgentHostSnapshotController] Failed to ${direction === 'before' ? 'undo' : 'redo'} ${edit.kind} for ${edit.resource.toString()}`, err);
				throw err;
			}
		});
		await Promises.settled(ops);
	}

	private async _readCheckpointFile(resource: URI): Promise<VSBuffer | undefined> {
		try {
			return (await this._fileService.readFile(resource)).value;
		} catch (error) {
			if (error instanceof FileOperationError && error.fileOperationResult === FileOperationResult.FILE_NOT_FOUND) {
				return undefined;
			}
			throw error;
		}
	}

	private async _writeCheckpointFile(resource: URI, snapshot: URI): Promise<void> {
		const content = (await this._fileService.readFile(snapshot)).value;
		if (!(await this._readCheckpointFile(resource))?.equals(content)) {
			await this._fileService.writeFile(resource, content);
		}
	}

	private async _deleteCheckpointFile(resource: URI): Promise<void> {
		try {
			await this._fileService.del(resource);
		} catch (error) {
			if (!(error instanceof FileOperationError) || error.fileOperationResult !== FileOperationResult.FILE_NOT_FOUND) {
				throw error;
			}
			if (await this._checkpointFileExists(resource)) {
				throw new Error(localize('agentHostSnapshot.deleteFailed', "Could not delete '{0}'.", basename(resource)), { cause: error });
			}
		}
	}

	private async _checkpointFileExists(resource: URI): Promise<boolean> {
		try {
			await this._fileService.resolve(resource);
			return true;
		} catch (error) {
			if (error instanceof FileOperationError && error.fileOperationResult === FileOperationResult.FILE_NOT_FOUND) {
				return false;
			}
			throw error;
		}
	}

	private async _moveCheckpointFile(source: URI, target: URI, snapshot: URI | undefined): Promise<void> {
		if (snapshot && !await this._checkpointFileExists(source)) {
			const expected = (await this._fileService.readFile(snapshot)).value;
			if ((await this._readCheckpointFile(target))?.equals(expected)) {
				return;
			}
		}
		await this._fileService.move(source, target, true);
	}
}

/**
 * Combines two edits to the same file (in arrival order) into a single net
 * edit. The merged entry keeps the earlier `before` snapshot and the later
 * `after` snapshot, and derives a net `kind` based on whether the file
 * exists at the start and end of the combined operation.
 *
 * A create-then-delete collapses to a no-op edit (no before, no after) — we
 * still keep the entry so the file is restored to "absent" on undo, but
 * `_writeCheckpointContent` will skip the write since both URIs are absent.
 */
function mergeFileEdit(prev: IToolCallFileEdit, next: IToolCallFileEdit): IToolCallFileEdit {
	const startsAbsent = prev.kind === FileEditKind.Create;
	const endsAbsent = next.kind === FileEditKind.Delete;

	let kind: FileEditKind;
	if (startsAbsent && endsAbsent) {
		kind = FileEditKind.Edit; // create+delete collapses to no-op
	} else if (startsAbsent) {
		kind = FileEditKind.Create;
	} else if (endsAbsent) {
		kind = FileEditKind.Delete;
	} else {
		kind = FileEditKind.Edit;
	}

	return {
		kind,
		resource: next.resource,
		// Renames within a single request are uncommon; if the second edit
		// is itself a rename keep its originalResource, otherwise carry
		// forward the first one.
		originalResource: next.originalResource ?? prev.originalResource,
		beforeContentUri: prev.beforeContentUri,
		afterContentUri: next.afterContentUri,
		undoStopId: prev.undoStopId,
		diff: next.diff ?? prev.diff,
	};
}
