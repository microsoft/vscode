/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { decodeFileEditDiffTexts } from '../fileEditText.js';
import { isThenable, SequencerByKey } from '../../../../base/common/async.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { IArcTextEdit } from '../../../../base/common/editArcTracker.js';
import { CancellationError } from '../../../../base/common/errors.js';
import { Disposable, DisposableStore, IDisposable } from '../../../../base/common/lifecycle.js';
import { equals } from '../../../../base/common/objects.js';
import { Schemas } from '../../../../base/common/network.js';
import { URI } from '../../../../base/common/uri.js';
import { FileOperationResult, IFileService, toFileOperationResult } from '../../../files/common/files.js';
import { ILogService } from '../../../log/common/log.js';
import { IDiffComputeService, IOffsetEdit } from '../../common/diffComputeService.js';
import { AttributedToolResultFileEditContent, FILE_EDIT_ATTRIBUTION_PROPERTY, IAgentEditAttributionService, IFileEditAttributionMarker } from '../../common/fileEditAttribution.js';
import { ISessionDataService } from '../../common/sessionDataService.js';
import { buildSessionDbUri } from '../../common/sessionDbUri.js';
import { FileEditKind, ToolResultContentType, type ToolResultFileEditContent } from '../../common/state/sessionState.js';
import type { IAgentHostClientTelemetryContext } from '../../common/agentHostTelemetry.js';
import { IAgentHostFileEditCoordinator } from '../agentHostFileEditCoordinator.js';
import { getFileEditResourceKey } from '../fileEditPath.js';
import { extractAiChunks } from './editChunkExtractor.js';
import { IEditSurvivalReporterFactory } from './editSurvivalReporter.js';
import { IEditArcReporterService } from './editArcReporter.js';
import { createArcTextEditFromDiff } from './arcToolEdit.js';

/** A file's content at some point, and whether the file existed then. */
interface IFileSnapshot {
	readonly content: VSBuffer;
	readonly existed: boolean;
}

/** An edit tool call on a file that started and hasn't completed. */
interface IPendingEdit {
	/** The file's content when the edit started, or `undefined` when it could not be read. */
	readonly before: Promise<IFileSnapshot | undefined>;
	/** How many edits of the file had completed when this one started, see {@link IFileEdits.completions}. */
	readonly completionsBefore: number;
	readonly toolInput: unknown;
	readonly mode: string | undefined;
	readonly lease: IDisposable;
}

/** A file before and after an edit. */
interface IFileChange {
	readonly before: IFileSnapshot;
	readonly after: IFileSnapshot;
}

interface ICompletedEdit {
	/** What the edit changed, or `undefined` when the file could not be read before or after it, so the edit isn't recorded. */
	readonly change: IFileChange | undefined;
	readonly toolInput: unknown;
	readonly mode: string | undefined;
	readonly lease: IDisposable;
}

/**
 * The edit tool calls on one file, oldest first. Agents run the edits of a
 * file one after another, in the order they start them, but a batch of tool
 * calls starts all of its edits before any of them runs.
 */
interface IFileEdits {
	readonly pending: IPendingEdit[];
	readonly completed: ICompletedEdit[];
	/** Edits that are completing, which are in neither list meanwhile. */
	completing: number;
	/** How many edits of the file completed. */
	completions: number;
	/** The file's content after the edit that completed last, while edits that started before it are pending. */
	lastAfter: IFileSnapshot | undefined;
}

/**
 * The index of the oldest edit made with `toolInput`, or -1 when there is
 * none or the caller didn't say which input the edit was made with.
 */
function indexOfEdit(edits: readonly { readonly toolInput: unknown }[], toolInput: unknown): number {
	return toolInput === undefined ? -1 : edits.findIndex(edit => equals(edit.toolInput, toolInput));
}

/**
 * Snapshots file content before and after each edit tool invocation.
 * Persistence holds its own database reference independently of the session's lifetime.
 */
export class FileEditTracker extends Disposable {

	private readonly _runningEdits = this._register(new DisposableStore());

	/**
	 * The edit tool calls on each file, keyed by file path. Populated by
	 * {@link trackEditStart} before the edit tool runs, completed by
	 * {@link completeEdit} when it finishes, and drained by
	 * {@link takeCompletedEdit}, which persists the edit to the database.
	 */
	private readonly _edits = new Map<string, IFileEdits>();
	/** Processes each file's completed edits in claim order, whichever spelling of its path each used, so they are recorded and attributed in that order. */
	private readonly _completedEditSequencer = new SequencerByKey<string>();

	constructor(
		private readonly _location: { readonly storage: URI; readonly chat: URI },
		/** The session that owns the chat, read when an edit is attributed: it can change while the chat runs. */
		private readonly _owner: () => string,
		private readonly _provider: string | undefined,
		/** `readFile` and `decodeTexts` read and decode the edits' snapshots, by default as UTF-8. */
		private readonly _paths: { toUri(path: string): URI; toFileServiceUri(path: string): URI; readFile?(resource: URI): Promise<{ readonly value: VSBuffer }>; decodeTexts?(contents: readonly VSBuffer[]): Promise<string[]> } = { toUri: URI.file, toFileServiceUri: URI.file },
		@ISessionDataService private readonly _sessionDataService: ISessionDataService,
		@IFileService private readonly _fileService: IFileService,
		@ILogService private readonly _logService: ILogService,
		@IDiffComputeService private readonly _diffComputeService: IDiffComputeService,
		@IEditSurvivalReporterFactory private readonly _editSurvivalReporterFactory: IEditSurvivalReporterFactory,
		@IAgentEditAttributionService private readonly _editAttributionService: IAgentEditAttributionService,
		@IEditArcReporterService private readonly _editArcReporterService: IEditArcReporterService,
		@IAgentHostFileEditCoordinator private readonly _fileEditCoordinator: IAgentHostFileEditCoordinator,
	) {
		super();
	}

	override dispose(): void {
		this._edits.clear();
		super.dispose();
	}

	/** Releases snapshots and leases after the caller has drained in-flight completions. */
	clearPendingEdits(): void {
		this._edits.clear();
		this._runningEdits.clear();
	}

	/**
	 * Call before an edit tool runs. Reads the file's current content
	 * into memory as the "before" state. Callers should await this so
	 * the snapshot captures pre-edit content before the tool writes to
	 * disk.
	 *
	 * @param filePath - Absolute path of the file being edited.
	 * @param mode - Provider execution mode when the edit started.
	 * @param toolInput - Input of the edit tool call, which tells its edit
	 * apart from other edits of the file that run meanwhile, as in a batch of
	 * tool calls. Pass the same input to {@link completeEdit} and
	 * {@link takeCompletedEdit}.
	 */
	async trackEditStart(filePath: string, mode?: string, toolInput?: unknown): Promise<void> {
		if (this._store.isDisposed) {
			throw new CancellationError();
		}
		const lease = this._runningEdits.add(new DisposableStore());
		const resource = this._paths.toUri(filePath);
		const acquired = this._fileEditCoordinator.isCoordinatedProvider(this._provider)
			? this._fileEditCoordinator.beginEdit(resource)
			: this._fileEditCoordinator.markEditing(resource);
		const snapshot = (edit: IDisposable) => {
			if (lease.isDisposed) {
				edit.dispose();
				throw new CancellationError();
			}
			lease.add(edit);
			return this._readFileSnapshot(filePath);
		};
		const edits = this._getEdits(filePath);
		const entry: IPendingEdit = {
			before: isThenable(acquired) ? acquired.then(snapshot) : snapshot(acquired),
			completionsBefore: edits.completions,
			toolInput,
			mode,
			lease,
		};
		edits.pending.push(entry);
		try {
			await entry.before;
		} catch (error) {
			const index = edits.pending.indexOf(entry);
			if (index !== -1) {
				edits.pending.splice(index, 1);
			}
			this._runningEdits.delete(lease);
			this._deleteIfSettled(filePath, edits);
			throw error;
		}
	}

	/**
	 * Call after an edit tool finishes. Reads the file content again as
	 * the "after" state and stores the result for later retrieval via
	 * {@link takeCompletedEdit}.
	 *
	 * @param filePath - Absolute path of the file that was edited.
	 * @param toolInput - Input of the edit tool call, as passed to {@link trackEditStart}.
	 */
	async completeEdit(filePath: string, toolInput?: unknown): Promise<void> {
		const edits = this._edits.get(filePath);
		if (!edits?.pending.length) {
			return;
		}
		// Edits complete in the order they started, so pending edits that started before this one missed their completion.
		this._releaseEdits(edits.pending.splice(0, Math.max(indexOfEdit(edits.pending, toolInput), 0)));
		const [pending] = edits.pending.splice(0, 1);
		edits.completing++;
		try {
			const snapshot = await pending.before;
			// An edit that started before others of the file completed runs after them, so it starts from what the last of them wrote.
			const getBefore = () => edits.lastAfter && edits.completions > pending.completionsBefore ? edits.lastAfter : snapshot;
			const after = getBefore() && await this._readFileSnapshot(filePath);
			if (this._store.isDisposed) {
				return;
			}
			const before = getBefore();
			if (!before || !after) {
				// What the edit changed is unknown, so it is taken in its turn without being recorded.
				this._runningEdits.delete(pending.lease);
				edits.completed.push({ change: undefined, toolInput: pending.toolInput, mode: pending.mode, lease: pending.lease });
				return;
			}
			edits.completions++;
			edits.lastAfter = edits.pending.length ? after : undefined;
			edits.completed.push({
				change: { before, after },
				toolInput: pending.toolInput,
				mode: pending.mode,
				lease: pending.lease,
			});
		} finally {
			edits.completing--;
			this._deleteIfSettled(filePath, edits);
		}
	}

	/**
	 * Retrieves and removes a completed edit for the given file path,
	 * persists it to the session database with computed diff counts,
	 * and returns the result as an {@link ToolResultFileEditContent}
	 * for inclusion in the tool result.
	 *
	 * `toolName` and `toolInput` are forwarded to {@link extractAiChunks}
	 * for region-based survival scoring; unknown shapes fall back to
	 * whole-file scoring. `toolInput` also tells the edit apart from other
	 * edits of the file, as passed to {@link trackEditStart}.
	 */
	takeCompletedEdit(turnId: string, toolCallId: string, filePath: string, toolName: string, toolInput: unknown, modelId: string | undefined, isSubagent: boolean, clientContext?: IAgentHostClientTelemetryContext, chatUri?: string, autoTierSnapshot?: string | Promise<string | undefined>, fusionModel?: string, copilotTrackingId?: string): Promise<ToolResultFileEditContent | undefined> {
		const edits = this._edits.get(filePath);
		if (!edits) {
			return Promise.resolve(undefined);
		}
		const completedIndex = indexOfEdit(edits.completed, toolInput);
		const pendingIndex = indexOfEdit(edits.pending, toolInput);
		if (completedIndex === -1 && (pendingIndex !== -1 || !edits.completed.length)) {
			// The tool failed before it completed, so it left the file as it was. Pending edits that started before it missed their completion.
			this._releaseEdits(edits.pending.splice(0, Math.max(pendingIndex, 0) + 1));
			this._deleteIfSettled(filePath, edits);
			return Promise.resolve(undefined);
		}
		// Edits are taken in the order they completed, so completed edits before this one missed being taken.
		this._releaseEdits(edits.completed.splice(0, Math.max(completedIndex, 0)));
		const [edit] = edits.completed.splice(0, 1);
		this._deleteIfSettled(filePath, edits);
		const { change } = edit;
		if (!change) {
			this._runningEdits.delete(edit.lease);
			return Promise.resolve(undefined);
		}
		return this._completedEditSequencer.queue(getFileEditResourceKey(this._paths.toUri(filePath)), () => this._processCompletedEdit(change, edit.mode, turnId, toolCallId, filePath, toolName, toolInput, modelId, isSubagent, clientContext, chatUri, autoTierSnapshot, fusionModel, copilotTrackingId))
			.finally(() => this._runningEdits.delete(edit.lease));
	}

	private _getEdits(filePath: string): IFileEdits {
		let edits = this._edits.get(filePath);
		if (!edits) {
			edits = { pending: [], completed: [], completing: 0, completions: 0, lastAfter: undefined };
			this._edits.set(filePath, edits);
		}
		return edits;
	}

	/** Forgets the edits of a file once none is left, which releases the content they hold. */
	private _deleteIfSettled(filePath: string, edits: IFileEdits): void {
		if (!edits.pending.length && !edits.completed.length && !edits.completing && this._edits.get(filePath) === edits) {
			this._edits.delete(filePath);
		}
	}

	private _releaseEdits(edits: readonly { readonly lease: IDisposable }[]): void {
		for (const edit of edits) {
			this._runningEdits.delete(edit.lease);
		}
	}

	private async _processCompletedEdit({ before, after }: IFileChange, mode: string | undefined, turnId: string, toolCallId: string, filePath: string, toolName: string, toolInput: unknown, modelId: string | undefined, isSubagent: boolean, clientContext: IAgentHostClientTelemetryContext | undefined, chatUri: string | undefined, autoTierSnapshot: string | Promise<string | undefined> | undefined, fusionModel: string | undefined, copilotTrackingId: string | undefined): Promise<ToolResultFileEditContent | undefined> {

		if (!modelId) {
			this._logService.warn(`[FileEditTracker] No modelId for completed edit: ${filePath} (turn=${turnId}, toolCall=${toolCallId}, tool=${toolName || '<unknown>'}). Edit-survival telemetry will be emitted with an empty modelId.`);
		}

		const beforeBytes = before.content.buffer;
		const afterBytes = after.content.buffer;
		const [beforeText, afterText] = this._paths.decodeTexts ? await this._paths.decodeTexts([before.content, after.content]) : [before.content.toString(), after.content.toString()];
		const completionTime = Date.now();

		// Existence, not size, tells a created file from an edited one: either can be empty.
		const isCreate = !before.existed && after.existed;

		let addedLines: number | undefined;
		let removedLines: number | undefined;
		let changes: readonly IOffsetEdit[] = [];
		let diffHitTimeout = false;
		let initialEdit: IArcTextEdit | undefined;
		try {
			const counts = await this._diffComputeService.computeDiffCounts(beforeText, afterText);
			addedLines = counts.added;
			removedLines = counts.removed;
			changes = counts.changes;
			diffHitTimeout = counts.hitTimeout ?? false;
			if (!diffHitTimeout) {
				initialEdit = createArcTextEditFromDiff(changes, beforeText, afterText);
			}
			// Text in another encoding read as UTF-8, like Windows-1252, has U+FFFD for each accent, so its lines are counted byte for byte.
			const [countedBefore, countedAfter] = beforeText.includes('\uFFFD') || afterText.includes('\uFFFD') ? decodeFileEditDiffTexts(beforeBytes, afterBytes, true) : [beforeText, afterText];
			if (countedBefore !== beforeText || countedAfter !== afterText) {
				const exact = await this._diffComputeService.computeDiffCounts(countedBefore, countedAfter);
				addedLines = exact.added;
				removedLines = exact.removed;
			}
		} catch (err) {
			this._logService.warn(`[FileEditTracker] Failed to compute diff counts: ${filePath}`, err);
		}

		try {
			const ref = this._sessionDataService.openDatabase(this._location.storage);
			try {
				await this._fileEditCoordinator.storeFileEdit(this._location.chat, ref.object, {
					turnId,
					toolCallId,
					filePath,
					kind: isCreate ? FileEditKind.Create : FileEditKind.Edit,
					beforeContent: beforeBytes,
					afterContent: afterBytes,
					addedLines,
					removedLines,
				});
			} finally {
				ref.dispose();
			}
		} catch (err) {
			this._logService.warn(`[FileEditTracker] Failed to persist file edit to database: ${filePath}`, err);
		}

		const autoTier = isThenable<string | undefined>(autoTierSnapshot) ? await autoTierSnapshot : autoTierSnapshot;
		const storageUri = this._location.storage.toString();

		const content: ToolResultFileEditContent = {
			type: ToolResultContentType.FileEdit,
			// A created file has no before state, as when the edit is restored from the database, so undoing it removes the file.
			before: isCreate ? undefined : {
				uri: this._paths.toUri(filePath).toString(),
				content: { uri: buildSessionDbUri(storageUri, toolCallId, filePath, 'before') },
			},
			after: {
				uri: this._paths.toUri(filePath).toString(),
				content: { uri: buildSessionDbUri(storageUri, toolCallId, filePath, 'after') },
			},
			diff: addedLines !== undefined ? { added: addedLines, removed: removedLines } : undefined,
		};
		if (this._paths.toUri(filePath).scheme !== Schemas.file) {
			return content;
		}

		this._editSurvivalReporterFactory.launch({
			clientContext,
			sessionUri: storageUri,
			ownerSessionUri: this._owner(),
			...(this._provider ? { provider: this._provider } : {}),
			turnId,
			toolCallId,
			filePath,
			beforeText,
			afterText,
			isCreate,
			modelId,
			...(autoTier !== undefined ? { autoTier } : {}),
			...(fusionModel !== undefined ? { fusionModel } : {}),
			toolName,
			aiChunks: extractAiChunks(toolName, toolInput, filePath),
		});

		let marker: IFileEditAttributionMarker | undefined;
		try {
			marker = await this._editAttributionService.recordEdit({
				sessionUri: storageUri,
				copilotTrackingId,
				ownerSessionUri: this._owner(),
				...(this._provider ? { provider: this._provider } : {}),
				chatUri,
				turnId,
				toolCallId,
				filePath,
				beforeText,
				afterText,
				changes,
				diffHitTimeout,
				modelId,
				...(autoTier !== undefined ? { autoTier } : {}),
				...(fusionModel !== undefined ? { fusionModel } : {}),
				toolName,
			});
		} catch (error) {
			this._logService.warn(`[FileEditTracker] Failed to record edit attribution for ${filePath}: ${error}`);
		}

		if (initialEdit) {
			this._editArcReporterService.reportEdit({
				clientContext,
				sessionUri: storageUri,
				ownerSessionUri: this._owner(),
				isSubagent,
				...(this._provider ? { provider: this._provider } : {}),
				turnId,
				toolCallId,
				filePath,
				beforeText,
				afterText,
				initialEdit,
				modelId,
				...(autoTier !== undefined ? { autoTier } : {}),
				...(fusionModel !== undefined ? { fusionModel } : {}),
				toolName,
				mode,
				completionTime,
			}).catch(error => {
				this._logService.warn(`[FileEditTracker] Failed to start ARC telemetry: ${filePath}`, error);
			});
		} else {
			this._logService.warn(`[FileEditTracker] Skipping ARC telemetry: no precise diff for ${filePath}`);
		}

		if (!marker) {
			return content;
		}
		const attributedContent: AttributedToolResultFileEditContent = {
			...content,
			[FILE_EDIT_ATTRIBUTION_PROPERTY]: marker,
		};
		return attributedContent;
	}

	async flushAttribution(): Promise<void> {
		await this._editAttributionService.flushSession(this._location.storage.toString());
	}

	/**
	 * Reads a file's content and whether the file exists. Returns `undefined`
	 * when the read fails for another reason than the file being missing:
	 * the file may well exist, so it must not be taken for a missing or an
	 * empty one.
	 */
	private async _readFileSnapshot(filePath: string): Promise<IFileSnapshot | undefined> {
		try {
			const content = await (this._paths.readFile ?? (resource => this._fileService.readFile(resource)))(this._paths.toFileServiceUri(filePath));
			return { content: content.value, existed: true };
		} catch (err) {
			if (err instanceof Error && toFileOperationResult(err) === FileOperationResult.FILE_NOT_FOUND) {
				return { content: VSBuffer.fromString(''), existed: false };
			}
			this._logService.warn(`[FileEditTracker] Could not read file for snapshot, its edit is not recorded: ${filePath}`, err);
			return undefined;
		}
	}
}
