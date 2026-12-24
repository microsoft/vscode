/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type { IReference } from '../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../base/common/network.js';
import { URI } from '../../../../base/common/uri.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import type { IDetailedDiffResult, IDiffComputeService, IDiffCountResult, IDiffHunksResult, ISurvivalDiffResult } from '../../common/diffComputeService.js';
import { MAX_TERMINAL_OUTPUT_BYTES, MAX_TOOL_RESULT_RESOURCE_BYTES, type IFileEditContent, type IFileEditRecord, type IPersistedTurnRecord, type IReviewedFileRecord, type ISessionCatalogSyncAcknowledgement, type ISessionCatalogSyncPendingSnapshot, type ISessionCatalogSyncSnapshot, type ISessionDatabase, type ISessionDataService, type ISessionRowsWatermark, type IToolResultResource, type SessionCatalogSyncTransitionResult, type SessionCatalogSyncWriteResult, type SessionCatalogSyncWriteValidator, SESSION_FOREIGN_TURN_IDS_METADATA_KEY, SESSION_ROW_OWNER_CHAT_METADATA_KEY, type ITurnCheckpointRecord, type StoredAssistantResponsePart } from '../../common/sessionDataService.js';
import type { IAgentHostCheckpointService } from '../../common/agentHostCheckpointService.js';
import type { IAgentHostGitStateService } from '../../common/agentHostGitStateService.js';
import { AH_META_HAS_WORKSPACE_TRANSITIONS_DB_KEY, type ISessionGitHubState, type Message } from '../../common/state/sessionState.js';

export { createNoopGitService } from './testAgentHostGitService.js';

/** A metadata map that reports every write. */
class ObservedMetadata extends Map<string, string> {
	constructor(private readonly _onDidWrite: () => void) {
		super();
	}

	override set(key: string, value: string): this {
		super.set(key, value);
		this._onDidWrite();
		return this;
	}

	override delete(key: string): boolean {
		const deleted = super.delete(key);
		this._onDidWrite();
		return deleted;
	}
}

export class TestSessionDatabase implements ISessionDatabase {
	private readonly _onDidChangeMetadata = new Emitter<void>();
	/** Fires after every metadata write, for tests that wait for a write issued in the background. */
	readonly onDidChangeMetadata: Event<void> = this._onDidChangeMetadata.event;
	private readonly _onDidChangeChatRows = new Emitter<void>();
	/** Fires after every write of a chat draft or persisted turn, for tests that wait for a write issued in the background. */
	readonly onDidChangeChatRows: Event<void> = this._onDidChangeChatRows.event;

	private readonly _edits: (IFileEditRecord & IFileEditContent)[] = [];
	private readonly _metadata = new ObservedMetadata(() => this._onDidChangeMetadata.fire());
	private _catalogSyncSnapshot: ISessionCatalogSyncSnapshot | undefined;
	private readonly _drafts = new Map<string, Message>();
	private readonly _reviewedFiles: IReviewedFileRecord[] = [];
	private readonly _turns = new Set<string>();
	private readonly _persistedTurns = new Map<string, IPersistedTurnRecord & { seq: number }>();
	private readonly _turnUsages = new Map<string, string>();
	private readonly _turnMetadata = new Map<string, ObservedMetadata>();
	private readonly _assistantResponseParts = new Map<string, { turnId: string; parts: readonly StoredAssistantResponsePart[] }>();
	private readonly _turnDelegations = new Map<string, string>();
	private readonly _turnWorkspaceTransitions = new Map<string, string>();
	private readonly _turnEventIds = new Map<string, string>();
	private readonly _terminalOutputs = new Map<string, { turnId: string; content: Uint8Array }>();
	private readonly _toolResultResources = new Map<string, { turnId: string; rows: (IToolResultResource & { content?: Uint8Array })[] }>();

	getAllFileEditsCalls = 0;
	getFileEditsByTurnCalls = 0;
	getTurnWorkspaceTransitionsCalls = 0;
	deleteTurnsAfterCalls: string[] = [];
	deleteAllTurnsCalls = 0;
	setTurnEventIdCalls: Array<{ turnId: string; eventId: string }> = [];
	setMetadataCalls: Array<{ key: string; value: string; turnId?: string }> = [];

	addEdit(edit: IFileEditRecord & IFileEditContent): void {
		this._edits.push(edit);
	}

	async createTurn(turnId: string): Promise<void> {
		this._turns.add(turnId);
	}

	async deleteTurn(turnId: string): Promise<void> {
		this._turns.delete(turnId);
		this._persistedTurns.delete(turnId);
		this._turnDelegations.delete(turnId);
		this._turnWorkspaceTransitions.delete(turnId);
		this._turnEventIds.delete(turnId);
		this._deleteTurnContent(new Set([turnId]));
		for (let i = this._edits.length - 1; i >= 0; i--) {
			if (this._edits[i].turnId === turnId) {
				this._edits.splice(i, 1);
			}
		}
		this._deleteWorkspaceTransitionMarkerIfEmpty();
	}

	async storeFileEdit(edit: IFileEditRecord & IFileEditContent): Promise<void> {
		this._turns.add(edit.turnId);
		const existingIndex = this._edits.findIndex(e => e.toolCallId === edit.toolCallId && e.filePath === edit.filePath);
		if (existingIndex >= 0) {
			this._edits[existingIndex] = edit;
		} else {
			this._edits.push(edit);
		}
	}

	async storeFileEdits(edits: readonly (IFileEditRecord & IFileEditContent)[], beforeCommit?: (readContent: ISessionDatabase['readFileEditContent']) => Promise<void> | void): Promise<void> {
		const editsBefore = [...this._edits];
		const turnsBefore = new Set(this._turns);
		try {
			for (const edit of edits) {
				await this.storeFileEdit(edit);
			}
			await beforeCommit?.((toolCallId, filePath) => this.readFileEditContent(toolCallId, filePath));
		} catch (error) {
			this._edits.splice(0, this._edits.length, ...editsBefore);
			this._turns.clear();
			for (const turn of turnsBefore) {
				this._turns.add(turn);
			}
			throw error;
		}
	}

	async getFileEdits(toolCallIds: string[]): Promise<IFileEditRecord[]> {
		const toolCallIdsSet = new Set(toolCallIds);
		return this._toEditRecords(this._edits.filter(e => toolCallIdsSet.has(e.toolCallId)));
	}

	async getAllFileEdits(): Promise<IFileEditRecord[]> {
		this.getAllFileEditsCalls++;
		return this._toEditRecords(this._edits);
	}

	async getFileEditsByTurn(turnId: string): Promise<IFileEditRecord[]> {
		this.getFileEditsByTurnCalls++;
		return this._toEditRecords(this._edits.filter(e => e.turnId === turnId));
	}

	async readFileEditContent(toolCallId: string, filePath: string): Promise<IFileEditContent | undefined> {
		return this._edits.find(e => e.toolCallId === toolCallId && e.filePath === filePath);
	}

	async storeTerminalOutput(turnId: string, toolCallId: string, content: Uint8Array): Promise<void> {
		if (content.byteLength > MAX_TERMINAL_OUTPUT_BYTES) {
			throw new Error(`Terminal output exceeds the ${MAX_TERMINAL_OUTPUT_BYTES}-byte limit`);
		}
		if (!this._turns.has(turnId)) {
			throw new Error(`Cannot store terminal output for missing turn '${turnId}'`);
		}
		this._terminalOutputs.set(toolCallId, { turnId, content: content.slice() });
	}

	async deleteTerminalOutput(toolCallId: string): Promise<void> {
		this._terminalOutputs.delete(toolCallId);
	}

	async getTerminalOutputSize(toolCallId: string): Promise<number | undefined> {
		return this._terminalOutputs.get(toolCallId)?.content.byteLength;
	}

	async getTerminalOutputSizes(toolCallIds: readonly string[]): Promise<Map<string, number>> {
		const result = new Map<string, number>();
		for (const toolCallId of toolCallIds) {
			const output = this._terminalOutputs.get(toolCallId);
			if (output) {
				result.set(toolCallId, output.content.byteLength);
			}
		}
		return result;
	}

	async readTerminalOutput(toolCallId: string): Promise<Uint8Array | undefined> {
		const content = this._terminalOutputs.get(toolCallId)?.content;
		if (content && content.byteLength > MAX_TERMINAL_OUTPUT_BYTES) {
			throw new Error(`Stored terminal output exceeds the ${MAX_TERMINAL_OUTPUT_BYTES}-byte limit`);
		}
		return content?.slice();
	}

	async storeToolResultResources(turnId: string, toolCallId: string, rows: readonly (IToolResultResource & { content?: Uint8Array })[]): Promise<void> {
		if (!this._turns.has(turnId)) {
			throw new Error(`Cannot store tool result resources for missing turn '${turnId}'`);
		}
		if (rows.some(row => row.kind === 'embedded' && row.content && row.content.byteLength > MAX_TOOL_RESULT_RESOURCE_BYTES)) {
			throw new Error(`Tool result resource exceeds the ${MAX_TOOL_RESULT_RESOURCE_BYTES}-byte limit`);
		}
		this._toolResultResources.set(toolCallId, {
			turnId,
			rows: rows.map(row => ({ ...row, content: row.kind === 'embedded' ? row.content?.slice() : undefined })),
		});
	}

	async getToolResultResources(toolCallIds: string[]): Promise<Map<string, IToolResultResource[]>> {
		const result = new Map<string, IToolResultResource[]>();
		for (const toolCallId of toolCallIds) {
			const rows = this._toolResultResources.get(toolCallId)?.rows;
			if (rows?.length) {
				result.set(toolCallId, rows.map(({ content, ...metadata }) => metadata).sort((a, b) => a.ordinal - b.ordinal));
			}
		}
		return result;
	}

	async readToolResultResourceContent(toolCallId: string, ordinal: number): Promise<{ content: Uint8Array; mimeType?: string } | undefined> {
		const row = this._toolResultResources.get(toolCallId)?.rows.find(row => row.ordinal === ordinal && row.kind === 'embedded');
		return row?.content ? { content: row.content.slice(), mimeType: row.mimeType } : undefined;
	}

	private _getMetadataMap(turnId?: string): ObservedMetadata | undefined {
		return turnId === undefined ? this._metadata : this._turnMetadata.get(turnId);
	}

	private _getOrCreateMetadataMap(turnId?: string): ObservedMetadata {
		if (turnId === undefined) {
			return this._metadata;
		}
		this._turns.add(turnId);
		let metadata = this._turnMetadata.get(turnId);
		if (!metadata) {
			metadata = new ObservedMetadata(() => this._onDidChangeMetadata.fire());
			this._turnMetadata.set(turnId, metadata);
		}
		return metadata;
	}

	async getMetadata(key: string, turnId?: string): Promise<string | undefined> {
		return this._getMetadataMap(turnId)?.get(key);
	}

	async getMetadataObject<T extends Record<string, unknown>>(obj: T, turnId?: string): Promise<{ [K in keyof T]: string | undefined }> {
		const metadata = this._getMetadataMap(turnId);
		return Object.fromEntries(Object.keys(obj).map(key => [key, metadata?.get(key)])) as { [K in keyof T]: string | undefined };
	}

	async setMetadata(key: string, value: string, turnId?: string): Promise<void> {
		this.setMetadataCalls.push({ key, value, ...(turnId === undefined ? {} : { turnId }) });
		this._getOrCreateMetadataMap(turnId).set(key, value);
	}

	async updateMetadata(key: string, update: (value: string | undefined) => string, turnId?: string): Promise<void> {
		await this.setMetadata(key, update(this._getMetadataMap(turnId)?.get(key)), turnId);
	}

	async setMetadataValues(values: Readonly<Record<string, string>>, turnId?: string): Promise<void> {
		for (const [key, value] of Object.entries(values)) {
			this.setMetadataCalls.push({ key, value, ...(turnId === undefined ? {} : { turnId }) });
			this._getOrCreateMetadataMap(turnId).set(key, value);
		}
	}

	async setMetadataValuesAndCatalogSyncSnapshot(values: Readonly<Record<string, string>>, snapshot: ISessionCatalogSyncPendingSnapshot, validate?: SessionCatalogSyncWriteValidator): Promise<SessionCatalogSyncWriteResult> {
		this._validateCatalogSyncSnapshot(snapshot);
		if (validate && !validate()) {
			return 'cancelled';
		}
		const existing = this._catalogSyncSnapshot;
		if (existing && snapshot.sessionGeneration !== existing.sessionGeneration) {
			throw new Error(`Catalog sync snapshot generation ${snapshot.sessionGeneration} does not match stored generation ${existing.sessionGeneration}`);
		}
		if (existing && snapshot.sourceRevision < existing.sourceRevision) {
			throw new Error(`Catalog sync snapshot revision ${snapshot.sourceRevision} is stale; current revision is ${existing.sourceRevision}`);
		}
		if (existing && snapshot.sourceRevision === existing.sourceRevision) {
			const isExactReplay = snapshot.sessionGeneration === existing.sessionGeneration
				&& snapshot.projectionVersion === existing.projectionVersion
				&& snapshot.payloadHash === existing.payloadHash
				&& (existing.state === 'acknowledged' || snapshot.payload === existing.payload);
			if (!isExactReplay) {
				throw new Error(`Catalog sync snapshot revision ${snapshot.sourceRevision} conflicts with the stored snapshot`);
			}
		}

		if (existing?.sourceRevision === snapshot.sourceRevision) {
			return 'replayed';
		}
		for (const [key, value] of Object.entries(values)) {
			this.setMetadataCalls.push({ key, value });
			this._metadata.set(key, value);
		}
		this._catalogSyncSnapshot = { ...snapshot, acknowledgedHash: existing?.acknowledgedHash };
		return 'applied';
	}

	async transitionMetadataValuesAndCatalogSyncSnapshot(values: Readonly<Record<string, string>>, expectedSessionGeneration: string, snapshot: ISessionCatalogSyncPendingSnapshot, validate?: SessionCatalogSyncWriteValidator): Promise<SessionCatalogSyncTransitionResult> {
		this._validateCatalogSyncIdentity('expectedSessionGeneration', expectedSessionGeneration);
		this._validateCatalogSyncSnapshot(snapshot);
		if (snapshot.sessionGeneration === expectedSessionGeneration) {
			throw new Error(`Catalog sync generation transition must change the session generation`);
		}
		if (validate && !validate()) {
			return 'cancelled';
		}
		if (this._catalogSyncSnapshot?.sessionGeneration !== expectedSessionGeneration) {
			return 'generationMismatch';
		}
		for (const [key, value] of Object.entries(values)) {
			this.setMetadataCalls.push({ key, value });
			this._metadata.set(key, value);
		}
		this._catalogSyncSnapshot = { ...snapshot, acknowledgedHash: undefined };
		return 'applied';
	}

	async getCatalogSyncSnapshot(): Promise<ISessionCatalogSyncSnapshot | undefined> {
		return this._catalogSyncSnapshot ? { ...this._catalogSyncSnapshot } : undefined;
	}

	async acknowledgeCatalogSyncSnapshot(acknowledgement: ISessionCatalogSyncAcknowledgement): Promise<boolean> {
		this._validateCatalogSyncAcknowledgement(acknowledgement);
		const snapshot = this._catalogSyncSnapshot;
		if (!snapshot
			|| snapshot.state !== 'pending'
			|| acknowledgement.sessionGeneration !== snapshot.sessionGeneration
			|| acknowledgement.sourceRevision !== snapshot.sourceRevision
			|| acknowledgement.projectionVersion !== snapshot.projectionVersion
			|| acknowledgement.payloadHash !== snapshot.payloadHash
		) {
			return false;
		}
		this._catalogSyncSnapshot = {
			sessionGeneration: snapshot.sessionGeneration,
			sourceRevision: snapshot.sourceRevision,
			projectionVersion: snapshot.projectionVersion,
			payload: undefined,
			payloadHash: snapshot.payloadHash,
			acknowledgedHash: snapshot.payloadHash,
			state: 'acknowledged',
		};
		return true;
	}

	async deleteMetadata(keys: readonly string[], turnId?: string): Promise<void> {
		const metadata = this._getMetadataMap(turnId);
		for (const key of keys) {
			metadata?.delete(key);
		}
	}

	async setMetadataValuesIfAbsent(key: string, values: Readonly<Record<string, string>>, copies: Readonly<Record<string, string>> = {}, turnId?: string): Promise<boolean> {
		if (this._getMetadataMap(turnId)?.has(key)) {
			return false;
		}
		for (const [targetKey, value] of Object.entries(values)) {
			this.setMetadataCalls.push({ key: targetKey, value, ...(turnId === undefined ? {} : { turnId }) });
			this._getOrCreateMetadataMap(turnId).set(targetKey, value);
		}
		for (const [targetKey, sourceKey] of Object.entries(copies)) {
			const value = this._getMetadataMap(turnId)?.get(sourceKey);
			if (value !== undefined) {
				this.setMetadataCalls.push({ key: targetKey, value, ...(turnId === undefined ? {} : { turnId }) });
				this._getOrCreateMetadataMap(turnId).set(targetKey, value);
			}
		}
		return true;
	}

	async setChatDraft(chat: URI, draft: Message | undefined): Promise<void> {
		const key = chat.toString();
		if (draft) {
			this._drafts.set(key, draft);
		} else {
			this._drafts.delete(key);
		}
		this._onDidChangeChatRows.fire();
	}

	async getChatDraft(chat: URI): Promise<Message | undefined> {
		return this._drafts.get(chat.toString());
	}

	async close(): Promise<void> { }

	async vacuumInto(_targetPath: string): Promise<void> { }

	dispose(): void { }

	async setTurnEventId(turnId: string, eventId: string): Promise<void> {
		this.setTurnEventIdCalls.push({ turnId, eventId });
		this._turns.add(turnId);
		if (!this._turnEventIds.has(turnId)) {
			this._turnEventIds.set(turnId, eventId);
		}
	}

	async getTurnEventId(turnId: string): Promise<string | undefined> {
		return this._turnEventIds.get(turnId) ?? [...this._turnEventIds].find(([, eventId]) => eventId === turnId)?.[1];
	}

	async getNextTurnEventId(_turnId: string): Promise<string | undefined> { return undefined; }

	async getFirstTurnEventId(): Promise<string | undefined> { return undefined; }

	async hasConversationTurns(): Promise<boolean> {
		return this._turns.size > 0 || this._persistedTurns.size > 0;
	}

	async setTurnUsage(turnId: string, usage: string): Promise<void> {
		this._turns.add(turnId);
		this._turnUsages.set(turnId, usage);
	}

	async getTurnUsages(): Promise<Map<string, string>> { return new Map(this._turnUsages); }

	async getTurnMetadata(key: string, turnOrEventId?: string): Promise<Map<string, string>> {
		const foreignTurnIds = this._getForeignTurnIds();
		const result = new Map<string, string>();
		for (const turnId of this._turns) {
			const eventId = this._turnEventIds.get(turnId);
			if (turnOrEventId !== undefined && turnOrEventId !== turnId && turnOrEventId !== eventId) {
				continue;
			}
			const value = this._turnMetadata.get(turnId)?.get(key);
			if (value !== undefined && !foreignTurnIds.has(turnId)) {
				result.set(turnId, value);
				if (eventId !== undefined) {
					result.set(eventId, value);
				}
			}
		}
		return result;
	}

	async setAssistantResponseParts(turnId: string, responseId: string, parts: readonly StoredAssistantResponsePart[]): Promise<void> {
		this._turns.add(turnId);
		this._assistantResponseParts.set(responseId, { turnId, parts: parts.map(part => ({ ...part })) });
	}

	async getAssistantResponseParts(): Promise<Map<string, readonly StoredAssistantResponsePart[]>> {
		return new Map([...this._assistantResponseParts].map(([id, value]) => [id, value.parts]));
	}

	async setTurnDelegation(turnId: string, delegation: string): Promise<void> {
		this._turns.add(turnId);
		this._turnDelegations.set(turnId, delegation);
	}

	async getTurnDelegations(): Promise<Map<string, string>> {
		const result = new Map(this._turnDelegations);
		for (const [turnId, eventId] of this._turnEventIds) {
			const delegation = this._turnDelegations.get(turnId);
			if (delegation) {
				result.set(eventId, delegation);
			}
		}
		return result;
	}

	async setTurnWorkspaceTransition(turnId: string, transition: string): Promise<void> {
		this._turns.add(turnId);
		this._turnWorkspaceTransitions.set(turnId, transition);
		this._metadata.set(AH_META_HAS_WORKSPACE_TRANSITIONS_DB_KEY, 'true');
	}

	async setWorkspaceConversion(turnId: string, transition: string, metadata: Readonly<Record<string, string>>): Promise<void> {
		this._turns.add(turnId);
		for (const [key, value] of Object.entries(metadata)) {
			this._metadata.set(key, value);
		}
		this._turnWorkspaceTransitions.set(turnId, transition);
		this._metadata.set(AH_META_HAS_WORKSPACE_TRANSITIONS_DB_KEY, 'true');
	}

	async deleteTurnWorkspaceTransition(turnId: string): Promise<void> {
		this._turnWorkspaceTransitions.delete(turnId);
		this._deleteWorkspaceTransitionMarkerIfEmpty();
	}

	async getTurnWorkspaceTransitions(): Promise<Map<string, string>> {
		this.getTurnWorkspaceTransitionsCalls++;
		const result = new Map(this._turnWorkspaceTransitions);
		for (const [turnId, eventId] of this._turnEventIds) {
			const transition = this._turnWorkspaceTransitions.get(turnId);
			if (transition) {
				result.set(eventId, transition);
			}
		}
		return result;
	}

	async truncateFromTurn(turnId: string): Promise<void> {
		const foreignTurnIds = this._getForeignTurnIds();
		const turnIds = [...this._turns].filter(id => !foreignTurnIds.has(id));
		const index = turnIds.indexOf(turnId);
		if (index >= 0) {
			for (const prunedTurnId of turnIds.slice(index)) {
				await this.deleteTurn(prunedTurnId);
			}
		}
	}

	async deleteTurnsAfter(turnId: string): Promise<void> {
		this.deleteTurnsAfterCalls.push(turnId);
		const foreignTurnIds = this._getForeignTurnIds();
		const turnIds = [...this._turns].filter(id => !foreignTurnIds.has(id));
		const index = turnIds.indexOf(turnId);
		if (index >= 0) {
			for (const prunedTurnId of turnIds.slice(index + 1)) {
				await this.deleteTurn(prunedTurnId);
			}
		}
	}

	async deleteAllTurns(): Promise<void> {
		this.deleteAllTurnsCalls++;
		const foreignTurnIds = this._getForeignTurnIds();
		for (const turnId of [...this._turns]) {
			if (!foreignTurnIds.has(turnId)) {
				await this.deleteTurn(turnId);
			}
		}
		for (let i = this._edits.length - 1; i >= 0; i--) {
			if (!foreignTurnIds.has(this._edits[i].turnId)) {
				this._edits.splice(i, 1);
			}
		}
		const ownerChat = this._metadata.get(SESSION_ROW_OWNER_CHAT_METADATA_KEY);
		for (const [turnId, turn] of this._persistedTurns) {
			if (ownerChat === undefined || turn.chatUri === ownerChat) {
				this._persistedTurns.delete(turnId);
			}
		}
		this._deleteWorkspaceTransitionMarkerIfEmpty();
	}

	async deleteProviderTurns(providerTurnIds: readonly string[], afterHostTurnId?: string): Promise<void> {
		const ids = new Set(providerTurnIds);
		const foreignTurnIds = this._getForeignTurnIds();
		const boundaryEvent = afterHostTurnId ? this._turnEventIds.get(afterHostTurnId) : undefined;
		let afterBoundary = false;
		for (const turnId of this._turns) {
			const eventId = this._turnEventIds.get(turnId);
			if (!foreignTurnIds.has(turnId) && !this._persistedTurns.has(turnId) && (ids.has(turnId) || ids.has(eventId ?? '') || (afterBoundary && boundaryEvent !== undefined && eventId === boundaryEvent))) {
				await this.deleteTurn(turnId);
			}
			if (turnId === afterHostTurnId) {
				afterBoundary = true;
			}
		}
	}

	async insertPersistedTurn(record: IPersistedTurnRecord): Promise<void> {
		if (record.kind === 'failed') {
			this._turns.add(record.turnId);
		}
		const seq = record.seq ?? Math.max(0, ...[...this._persistedTurns.values()].map(turn => turn.seq)) + 1;
		this._persistedTurns.set(record.turnId, { ...record, seq });
		this._onDidChangeChatRows.fire();
	}

	async getPersistedTurns(): Promise<Array<IPersistedTurnRecord & { seq: number }>> {
		return [...this._persistedTurns.values()].sort((a, b) => a.seq - b.seq);
	}

	async getPersistedTurnsForChat(chatUri: string): Promise<Array<IPersistedTurnRecord & { seq: number }>> {
		return (await this.getPersistedTurns()).filter(turn => turn.chatUri === chatUri);
	}

	async deletePersistedTurns(turnIds: readonly string[]): Promise<void> {
		for (const id of turnIds) {
			this._persistedTurns.delete(id);
		}
		this._onDidChangeChatRows.fire();
	}

	async remapTurnIds(mapping: ReadonlyMap<string, string>, eventIds?: ReadonlyMap<string, string>): Promise<void> {
		const normalizedMapping = new Map<string, string>();
		for (const [oldId, newId] of mapping) {
			const storedId = this._turns.has(oldId) ? oldId : [...this._turnEventIds].find(([, eventId]) => eventId === oldId)?.[0] ?? oldId;
			normalizedMapping.set(storedId, mapping.get(storedId) ?? newId);
		}
		mapping = normalizedMapping;
		const remappedFailedPayloads = new Map<string, string>();
		for (const [oldId, newId] of mapping) {
			const persisted = this._persistedTurns.get(oldId);
			if (persisted?.kind === 'failed') {
				remappedFailedPayloads.set(oldId, remapPersistedTurnPayload(persisted.payload, oldId, newId));
			}
		}
		const foreignTurnIds = this._getForeignTurnIds();
		for (const turnId of [...this._turns]) {
			if (foreignTurnIds.has(turnId) || (mapping.size > 0 && !mapping.has(turnId))) {
				await this.deleteTurn(turnId);
			}
		}
		const ownerChat = this._metadata.get(SESSION_ROW_OWNER_CHAT_METADATA_KEY);
		for (const [turnId, turn] of this._persistedTurns) {
			if ((ownerChat !== undefined && turn.chatUri !== ownerChat) || (mapping.size > 0 && !mapping.has(turnId))) {
				this._persistedTurns.delete(turnId);
			}
		}
		this._metadata.delete(SESSION_ROW_OWNER_CHAT_METADATA_KEY);
		this._metadata.delete(SESSION_FOREIGN_TURN_IDS_METADATA_KEY);
		const remappedTurns = [...this._turns].map(id => mapping.get(id) ?? id);
		this._turns.clear();
		for (const turnId of remappedTurns) {
			this._turns.add(turnId);
		}
		const remappedMetadata = [...this._turnMetadata].map(([turnId, metadata]) => [mapping.get(turnId) ?? turnId, metadata] as const);
		this._turnMetadata.clear();
		for (const [turnId, metadata] of remappedMetadata) {
			this._turnMetadata.set(turnId, metadata);
		}
		for (const [oldId, newId] of mapping) {
			const persisted = this._persistedTurns.get(oldId);
			if (persisted?.kind === 'failed') {
				this._persistedTurns.delete(oldId);
				this._persistedTurns.set(newId, {
					...persisted,
					turnId: newId,
					anchorTurnId: persisted.anchorTurnId && mapping.get(persisted.anchorTurnId),
					payload: remappedFailedPayloads.get(oldId)!,
				});
			} else if (persisted) {
				this._persistedTurns.delete(oldId);
				this._persistedTurns.set(newId, {
					...persisted,
					turnId: newId,
					anchorTurnId: persisted.anchorTurnId && mapping.get(persisted.anchorTurnId),
				});
			}
		}
		for (const turnId of [...this._turnDelegations.keys()]) {
			if (mapping.size > 0 && !mapping.has(turnId)) {
				this._turnDelegations.delete(turnId);
			}
		}
		for (const turnId of [...this._turnWorkspaceTransitions.keys()]) {
			if (mapping.size > 0 && !mapping.has(turnId)) {
				this._turnWorkspaceTransitions.delete(turnId);
			}
		}
		for (const [oldId, newId] of mapping) {
			const usage = this._turnUsages.get(oldId);
			if (usage !== undefined) {
				this._turnUsages.delete(oldId);
				this._turnUsages.set(newId, usage);
			}
			const delegation = this._turnDelegations.get(oldId);
			if (delegation) {
				this._turnDelegations.delete(oldId);
				this._turnDelegations.set(newId, delegation);
			}
			const transition = this._turnWorkspaceTransitions.get(oldId);
			if (transition) {
				this._turnWorkspaceTransitions.delete(oldId);
				this._turnWorkspaceTransitions.set(newId, transition);
			}
			const eventId = eventIds?.get(newId) ?? this._turnEventIds.get(oldId);
			this._turnEventIds.delete(oldId);
			if (eventId) {
				this._turnEventIds.set(newId, eventId);
			}
		}
		for (let i = this._edits.length - 1; i >= 0; i--) {
			const turnId = mapping.get(this._edits[i].turnId);
			if (turnId !== undefined) {
				this._edits[i] = { ...this._edits[i], turnId };
			} else if (mapping.size > 0) {
				this._edits.splice(i, 1);
			}
		}
		for (const [toolCallId, output] of this._terminalOutputs) {
			const remappedTurnId = mapping.get(output.turnId) ?? (mapping.size === 0 ? output.turnId : undefined);
			if (!remappedTurnId) {
				this._terminalOutputs.delete(toolCallId);
			} else {
				this._terminalOutputs.set(toolCallId, { ...output, turnId: remappedTurnId });
			}
		}
		for (const [toolCallId, resources] of this._toolResultResources) {
			const remappedTurnId = mapping.get(resources.turnId) ?? (mapping.size === 0 ? resources.turnId : undefined);
			if (!remappedTurnId) {
				this._toolResultResources.delete(toolCallId);
			} else {
				this._toolResultResources.set(toolCallId, { ...resources, turnId: remappedTurnId });
			}
		}
		for (const [responseId, response] of this._assistantResponseParts) {
			const turnId = mapping.get(response.turnId) ?? (mapping.size === 0 ? response.turnId : undefined);
			if (turnId) {
				this._assistantResponseParts.set(responseId, { ...response, turnId });
			} else {
				this._assistantResponseParts.delete(responseId);
			}
		}
		for (const [turnId, eventId] of eventIds ?? []) {
			if (this._turns.has(turnId)) {
				this._turnEventIds.set(turnId, eventId);
			}
		}
		this._deleteWorkspaceTransitionMarkerIfEmpty();
	}

	private _deleteTurnContent(turnIds: ReadonlySet<string>): void {
		for (const turnId of turnIds) {
			this._turnUsages.delete(turnId);
			if (this._turnMetadata.delete(turnId)) {
				this._onDidChangeMetadata.fire();
			}
		}
		for (const [responseId, response] of this._assistantResponseParts) {
			if (turnIds.has(response.turnId)) {
				this._assistantResponseParts.delete(responseId);
			}
		}
		for (const [toolCallId, output] of this._terminalOutputs) {
			if (turnIds.has(output.turnId)) {
				this._terminalOutputs.delete(toolCallId);
			}
		}
		for (const [toolCallId, resources] of this._toolResultResources) {
			if (turnIds.has(resources.turnId)) {
				this._toolResultResources.delete(toolCallId);
			}
		}
	}

	private _deleteWorkspaceTransitionMarkerIfEmpty(): void {
		if (this._turnWorkspaceTransitions.size === 0) {
			this._metadata.delete(AH_META_HAS_WORKSPACE_TRANSITIONS_DB_KEY);
		}
	}

	async markFileReviewed(uri: URI, nonce: string): Promise<void> {
		if (!this._reviewedFiles.some(r => r.uri.toString() === uri.toString() && r.nonce === nonce)) {
			this._reviewedFiles.push({ uri, nonce });
		}
	}

	async unmarkFileReviewed(uri: URI, nonce: string): Promise<void> {
		const index = this._reviewedFiles.findIndex(r => r.uri.toString() === uri.toString() && r.nonce === nonce);
		if (index >= 0) {
			this._reviewedFiles.splice(index, 1);
		}
	}

	async getReviewedFiles(): Promise<IReviewedFileRecord[]> {
		return [...this._reviewedFiles];
	}

	async getReviewedFilesForUri(uri: URI): Promise<IReviewedFileRecord[]> {
		return this._reviewedFiles.filter(r => r.uri.toString() === uri.toString());
	}

	async isFileReviewed(uri: URI, nonce: string): Promise<boolean> {
		return this._reviewedFiles.some(r => r.uri.toString() === uri.toString() && r.nonce === nonce);
	}

	async setTurnCheckpointRef(_turnId: string, _ref: string): Promise<void> { }

	async getTurnCheckpointRef(_turnId: string): Promise<string | undefined> { return undefined; }

	async getPreviousCheckpointRef(_turnId: string): Promise<string | undefined> { return undefined; }

	async getAllCheckpointRefs(): Promise<string[]> { return []; }

	/** Derived from {@link getAllCheckpointRefs}, so fakes overriding it stay consistent. Turn ids are the refs. */
	async getTurnsWithCheckpointRefs(): Promise<ITurnCheckpointRecord[]> {
		return (await this.getAllCheckpointRefs()).map(checkpointRef => ({ turnId: checkpointRef, eventId: undefined, checkpointRef, foreign: false }));
	}

	async getMaxTurnRowid(): Promise<number> { return this._turns.size; }

	async getRowsWatermark(): Promise<ISessionRowsWatermark> { return { maxTurnRowid: this._turns.size, drafts: new Map(this._drafts) }; }

	private _getForeignTurnIds(): Set<string> {
		return new Set(JSON.parse(this._metadata.get(SESSION_FOREIGN_TURN_IDS_METADATA_KEY) ?? '[]') as string[]);
	}

	async setForeignRows(ownerChat: string, turnIds: readonly string[]): Promise<void> {
		this._metadata.set(SESSION_ROW_OWNER_CHAT_METADATA_KEY, ownerChat);
		this._metadata.set(SESSION_FOREIGN_TURN_IDS_METADATA_KEY, JSON.stringify([...new Set(turnIds)]));
	}

	async getMetadataByPrefix(prefix: string, turnId?: string): Promise<Record<string, string>> {
		return Object.fromEntries([...this._getMetadataMap(turnId) ?? []].filter(([key]) => key.startsWith(prefix)).sort(([a], [b]) => a.localeCompare(b)));
	}

	async applyMetadataChanges(set: Readonly<Record<string, string>>, remove: readonly string[], turnId?: string): Promise<void> {
		for (const [key, value] of Object.entries(set)) {
			this.setMetadataCalls.push({ key, value, ...(turnId === undefined ? {} : { turnId }) });
			this._getOrCreateMetadataMap(turnId).set(key, value);
		}
		const metadata = this._getMetadataMap(turnId);
		for (const key of remove) {
			metadata?.delete(key);
		}
	}

	async whenIdle(): Promise<void> { }

	private _validateCatalogSyncSnapshot(snapshot: ISessionCatalogSyncPendingSnapshot): void {
		this._validateCatalogSyncIdentity('sessionGeneration', snapshot.sessionGeneration);
		this._validateCatalogSyncInteger('sourceRevision', snapshot.sourceRevision);
		this._validateCatalogSyncInteger('projectionVersion', snapshot.projectionVersion);
		this._validateCatalogSyncIdentity('payload', snapshot.payload);
		this._validateCatalogSyncIdentity('payloadHash', snapshot.payloadHash);
	}

	private _validateCatalogSyncAcknowledgement(acknowledgement: ISessionCatalogSyncAcknowledgement): void {
		this._validateCatalogSyncIdentity('sessionGeneration', acknowledgement.sessionGeneration);
		this._validateCatalogSyncInteger('sourceRevision', acknowledgement.sourceRevision);
		this._validateCatalogSyncInteger('projectionVersion', acknowledgement.projectionVersion);
		this._validateCatalogSyncIdentity('payloadHash', acknowledgement.payloadHash);
	}

	private _validateCatalogSyncInteger(name: string, value: number): void {
		if (!Number.isSafeInteger(value) || value < 0) {
			throw new Error(`Catalog sync ${name} must be a non-negative safe integer`);
		}
	}

	private _validateCatalogSyncIdentity(name: string, value: string): void {
		if (value.length === 0) {
			throw new Error(`Catalog sync ${name} must be nonempty`);
		}
	}

	private _toEditRecords(edits: (IFileEditRecord & IFileEditContent)[]): IFileEditRecord[] {
		return edits.map(({ beforeContent: _, afterContent: _2, ...metadata }) => metadata);
	}
}

function remapPersistedTurnPayload(payload: string, oldId: string, newId: string): string {
	let value: unknown;
	try {
		value = JSON.parse(payload);
	} catch {
		throw new Error(`Cannot remap persisted turn ${oldId}: invalid JSON`);
	}
	if (!isRecord(value) || value.id !== oldId) {
		throw new Error(`Cannot remap persisted turn ${oldId}: payload id does not match record id`);
	}
	return JSON.stringify({ ...value, id: newId });
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === 'object' && !Array.isArray(value);
}

export class TestDiffComputeService implements IDiffComputeService {
	declare readonly _serviceBrand: undefined;

	callCount = 0;
	detailedCallCount = 0;

	constructor(private readonly _result?: IDiffCountResult) { }

	async computeSurvivalDiff(): Promise<ISurvivalDiffResult> {
		throw new Error('Survival diff not implemented by TestDiffComputeService');
	}

	async computeDiffCounts(original: string, modified: string): Promise<IDiffCountResult> {
		this.callCount++;
		return this._computeDiffCounts(original, modified);
	}

	async computeDetailedDiff(original: string, modified: string): Promise<IDetailedDiffResult> {
		this.detailedCallCount++;
		const counts = this._computeDiffCounts(original, modified);
		return {
			added: counts.added,
			removed: counts.removed,
			replacements: original === modified ? [] : [{ start: 0, endExclusive: original.length, text: modified }],
			hitTimeout: false,
		};
	}

	async computeDiffHunks(original: string, modified: string): Promise<IDiffHunksResult> {
		return {
			hunks: original === modified ? [] : [{
				originalStartLineNumber: 1,
				originalEndLineNumberExclusive: original.split('\n').length + 1,
				modifiedStartLineNumber: 1,
				modifiedEndLineNumberExclusive: modified.split('\n').length + 1,
				replacements: [{ start: 0, endExclusive: original.length, text: modified }],
				reverseReplacements: [{ start: 0, endExclusive: modified.length, text: original }],
			}],
			hitTimeout: false,
		};
	}

	private _computeDiffCounts(original: string, modified: string): IDiffCountResult {
		if (this._result) {
			return this._result;
		}

		const originalLines = original ? original.split('\n') : [];
		const modifiedLines = modified ? modified.split('\n') : [];
		return {
			added: Math.max(0, modifiedLines.length - originalLines.length),
			removed: Math.max(0, originalLines.length - modifiedLines.length),
			changes: original === modified ? [] : [{
				startOffset: 0,
				endOffsetExclusive: original.length,
				newText: modified,
			}],
		};
	}
}

export function createZeroDiffComputeService(): IDiffComputeService {
	return new TestDiffComputeService({ added: 0, removed: 0, changes: [] });
}

/** Each chat's directory is apart from its session's and its sibling chats', as the chat id in a chat URI's authority keeps it in the real service. */
function testSessionDataDir(session: URI): URI {
	return URI.from({ scheme: Schemas.inMemory, path: `/session-data${session.authority ? `/${session.authority}` : ''}${session.path}` });
}

export function createSessionDataService(database: ISessionDatabase = new TestSessionDatabase()): ISessionDataService {
	return {
		_serviceBrand: undefined,
		getSessionDataDir: testSessionDataDir,
		getSessionDataDirById: sessionId => URI.from({ scheme: Schemas.inMemory, path: `/session-data/${sessionId}` }),
		openDatabase: () => createReference(database),
		tryOpenDatabase: async () => createReference(database),
		deleteSessionData: async () => { },
		deleteSessionDataExcept: async () => { },
		onWillDeleteSessionData: Event.None,
		cleanupOrphanedData: async () => { },
		whenIdle: async () => { },
	};
}

export function createNullSessionDataService(): ISessionDataService {
	return {
		_serviceBrand: undefined,
		getSessionDataDir: testSessionDataDir,
		getSessionDataDirById: sessionId => URI.from({ scheme: Schemas.inMemory, path: `/session-data/${sessionId}` }),
		openDatabase: () => { throw new Error('not implemented'); },
		tryOpenDatabase: async () => undefined,
		deleteSessionData: async () => { },
		deleteSessionDataExcept: async () => { },
		onWillDeleteSessionData: Event.None,
		cleanupOrphanedData: async () => { },
		whenIdle: async () => { },
	};
}

export function encodeString(text: string): Uint8Array {
	return new TextEncoder().encode(text);
}

/**
 * Returns a no-op {@link IAgentHostChangesetService} for tests that need to
 * inject the changeset service but don't exercise changeset computation.
 * Individual methods can be reassigned by callers that want to spy on them.
 */
export function createNoopChangesetService(): import('../../common/agentHostChangesetService.js').IAgentHostChangesetService {
	return {
		_serviceBrand: undefined,
		registerStaticChangesets: () => { },
		restoreStaticChangeset: () => { },
		persistChangesSummary: () => { },
		getListMetadataKeys: () => undefined,
		computeListEntryChanges: () => undefined,
		isStaticChangesetComputeActive: () => false,
		refreshChangesetCatalog: () => { },
		refreshBranchChangeset: () => { },
		refreshSessionChangeset: () => { },
		refreshWorkingSetChangeset: () => { },
		onWorkingDirectoryAvailable: () => { },
		recomputeSubscribedChangesets: () => { },
		computeTurnChangeset: async session => session,
		computeCompareTurnsChangeset: async session => session,
		computeUncommittedChangeset: async session => session,
		onToolCallEditsApplied: () => { },
		onTurnComplete: () => { },
		onSessionTruncated: () => { },
		openTrackedTurnDatabase: () => undefined,
		openTrackedSessionDatabases: () => ({ sources: [], otherChatDatabases: [], workingDirectories: undefined, folderScope: undefined, dispose: () => { } }),
		onFileEditsDiscarded: () => { },
		onFileEditsAccepted: () => { },
		ensureChatChangesSummary: () => { },
		refreshChatChangesSummary: () => { },
	};
}

export function createNoopGitStateService(): IAgentHostGitStateService {
	return {
		_serviceBrand: undefined,
		onDidRefreshSessionGitState: Event.None,
		onDidChangeSessionGitHubState: Event.None,
		refreshSessionGitState: async (_sessionKey: string) => { },
		getMaterializedWorktreeMeta: (_sessionKey: string, _branchName: string) => undefined,
		setFolderGitState: async () => { },
		resolveSessionBaseBranchRef: async (_sessionKey: string) => undefined,
		setSessionGitHubState: async (_sessionKey: string, _state: ISessionGitHubState) => { },
		recordSessionMerge: async (_sessionKey: string, _commit: string) => { },
		attachSessionGitHubPullRequest: async (_sessionKey: string) => { },
	};
}

function createReference<T>(object: T): IReference<T> {
	return {
		object,
		dispose: () => { },
	};
}

/**
 * Recording {@link IAgentHostCheckpointService} double that captures
 * {@link captureBaselineCheckpoint} invocations (session + resolved working
 * directories) so tests can assert baseline capture on the fresh materialize
 * path — and its absence on resume / subsequent sends. All other methods are
 * no-ops, mirroring `NULL_CHECKPOINT_SERVICE`.
 */
export class RecordingCheckpointService implements IAgentHostCheckpointService {
	declare readonly _serviceBrand: undefined;
	readonly baselineCalls: { readonly session: string; readonly workingDirectories: readonly string[] | undefined }[] = [];
	async captureBaselineCheckpoint(sessionUri: URI, workingDirectories: readonly URI[] | undefined): Promise<void> {
		this.baselineCalls.push({ session: sessionUri.toString(), workingDirectories: workingDirectories?.map(w => w.toString()) });
	}
	async captureTurnStartCheckpoint(): Promise<void> { }
	async getTurnStartCheckpointState(): Promise<undefined> { return undefined; }
	async captureTurnCheckpoint(): Promise<void> { }
	async discardTurnStartCheckpoint(): Promise<void> { }
	async discardChatTurnStartCheckpoints(): Promise<void> { }
	async getTurnCheckpointPair(): Promise<{ parent: string; current: string } | undefined> { return undefined; }
	async getBaselineCheckpoint(): Promise<string | undefined> { return undefined; }
	async deleteCheckpoints(): Promise<void> { }
}
