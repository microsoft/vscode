/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { toErrorMessage } from '../../../../../../base/common/errorMessage.js';
import { Disposable } from '../../../../../../base/common/lifecycle.js';
import type { IAgentConnection } from '../../../../../../platform/agentHost/common/agentService.js';
import { AgentHostClientConnectionKind } from '../../../../../../platform/agentHost/common/agentHostTelemetry.js';
import type { RootModelSourceRegisterRequestedAction } from '../../../../../../platform/agentHost/common/state/protocol/actions.js';
import { ModelSourceRetentionPolicy, type AgentInfo, type ModelSource, type RootState } from '../../../../../../platform/agentHost/common/state/protocol/state.js';
import { ActionType } from '../../../../../../platform/agentHost/common/state/sessionActions.js';
import { ROOT_STATE_URI } from '../../../../../../platform/agentHost/common/state/sessionState.js';
import { ILogService } from '../../../../../../platform/log/common/log.js';

/**
 * One kind of model source that a window registers with agent hosts: its
 * definition format, and how a window's own copy of a source is told from the
 * copy a host has.
 */
export interface IModelSourceFormat<TSource> {
	/** The definition format, which an agent advertises when it serves such sources. */
	readonly format: string;
	/** What a log message calls a source of this format, such as "BYOK provider group". */
	readonly logName: string;
	/** The registration ID of a source on an agent. Every window and device registers the same source under the same ID. */
	getId(provider: string, source: TSource): string;
	/**
	 * Whether a registration ID is one of this format's. Each format keeps its IDs apart from every other's, with
	 * a prefix of its own: a host's source is this format's to replace or remove by its ID alone.
	 */
	ownsId(id: string): boolean;
	getDisplayName(source: TSource): string;
	getRetention?(source: TSource): ModelSourceRetentionPolicy | undefined;
	getDefinition(source: TSource): Record<string, unknown>;
	/** Identifies {@link getDefinition}, to compare it with a host's copy. */
	getDefinitionKey(source: TSource): string;
	/** The key of a host's copy of a definition in this format, or `undefined` when it can't be read as one. */
	getHostDefinitionKey(definition: Record<string, unknown>): string | undefined;
}

/** A source this window wants an agent of a host to have. */
export interface IDesiredModelSource<TSource> {
	/** The request that registers the source. */
	readonly request: RootModelSourceRegisterRequestedAction;
	readonly source: TSource;
	/** Identifies the source's definition, to compare it with a host's copy. */
	readonly definitionKey: string;
}

export interface IConnectionModelSourceUpdate<TSource> {
	/** The sources to register, or `undefined` to leave the host's registrations as they are for now. */
	readonly sources: readonly TSource[] | undefined;
	/**
	 * Whether no window of the user may register any source of the format. When it turns on, this window removes the
	 * host's sources of the format once; sources other clients register afterwards, such as over Mission Control, stay.
	 */
	readonly removeAll: boolean;
	/** Tells, by registration ID, the sources the user just removed from this window's configuration. */
	readonly isRemoved?: (id: string) => boolean;
}

/** Whether an agent reads model sources of the format. */
function agentAcceptsModelSourceFormat(agent: AgentInfo, format: string): boolean {
	return !!agent.capabilities?.modelSourceRegistration?.formats.some(info => info.format === format);
}

/** Whether the host has an agent that reads model sources of the format, so a source registered with it is used. */
export function acceptsModelSourceFormat(connection: IAgentConnection, format: string): boolean {
	const root = connection.rootState.value;
	return !!root && !(root instanceof Error) && root.agents.some(agent => agentAcceptsModelSourceFormat(agent, format));
}

/**
 * Keeps one agent host connection in step with the model sources of one
 * format that this window wants it to have. On every change of the host's
 * state it compares the two, and registers a source the host lacks, registers
 * one again to be counted as its contributor, or leaves alone a source the
 * host declined, another client removed, or another client registered
 * differently.
 *
 * A subclass adds what its format needs beyond registration, such as
 * delivering a credential.
 */
export class ConnectionModelSourceRegistrar<TSource> extends Disposable {

	/** This window's copy of each source it registered, or found registered differently, so a local change can be told apart. */
	private readonly _known = new Map<string, IDesiredModelSource<TSource>>();
	/**
	 * The definition key of each source this window registered, or registered again, since it connected or last
	 * reconnected. Another client's update makes that client the only contributor, so this window registers again
	 * once the host has its definition.
	 */
	private readonly _contributed = new Map<string, string>();
	/** Sources another client removed after this window registered them. Not added back until a reconnect or a local change. */
	private readonly _removedElsewhere = new Set<string>();
	/** The definition key of each source the host declined; not registered again until it changes. */
	private readonly _rejected = new Map<string, string>();
	/**
	 * Sources this window asked to register until the host both confirms the request and publishes the source.
	 * A host may confirm first: a confirmed request is the one in {@link _contributed}.
	 */
	private readonly _inFlight = new Set<string>();
	/** Removals this window dispatched whose echo hasn't arrived. */
	private readonly _removing = new Set<string>();
	/** Root state replaces a source's objects when it changes, so a host definition's key is computed once. */
	private readonly _hostDefinitionKeys = new WeakMap<object, string | undefined>();
	private _sources: readonly TSource[] | undefined;
	/** The latest `removeAll`, or `undefined` before the first update. */
	private _removeAll: boolean | undefined;
	/** `removeAll` turned on and the host's sources haven't been removed yet. */
	private _removeAllPending = false;

	constructor(
		protected readonly _connection: IAgentConnection,
		private readonly _format: IModelSourceFormat<TSource>,
		protected readonly _logService: ILogService,
	) {
		super();
		this._register(this._connection.rootState.onDidChange(() => this._sync()));
		// A snapshot follows connecting and every reconnect, when a client registers its sources again to be counted.
		if (this._connection.rootState.onDidApplySnapshot) {
			this._register(this._connection.rootState.onDidApplySnapshot(() => this._resetContributions()));
		}
	}

	/**
	 * Registers every source again, to be counted as its contributor: after a reconnect, the host may no longer
	 * count this window. A subclass calls this for a reconnect that brings no snapshot.
	 */
	protected _resetContributions(): void {
		// A confirmed request whose source the host lacks is registered again.
		for (const id of this._contributed.keys()) {
			this._inFlight.delete(id);
		}
		this._contributed.clear();
		this._removedElsewhere.clear();
		this._sync();
	}

	update({ sources, removeAll, isRemoved }: IConnectionModelSourceUpdate<TSource>): void {
		this._sources = sources;
		this._removeAllPending = removeAll && (this._removeAllPending || this._removeAll === false);
		this._removeAll = removeAll;
		if (isRemoved) {
			this._removeSources(isRemoved);
		}
		this._sync();
	}

	/** The host has this window's registration of a source, and counts this window as its contributor. */
	protected _onDidFindRegistered(_existing: ModelSource, _entry: IDesiredModelSource<TSource>): void { }

	/** This window registers a source, or registers it again: what was under way for the host's earlier copy no longer applies. */
	protected _onWillRegister(_id: string): void { }

	/** This window no longer wants a source, or removes it. */
	protected _onDidForget(_id: string): void { }

	/** The connection was compared with what this window wants: `desired`, against the host's `current` sources. */
	protected _onDidSync(_desired: ReadonlyMap<string, IDesiredModelSource<TSource>>, _current: ReadonlyMap<string, ModelSource>): void { }

	/** This window's copy of a source it registered, or found registered differently. */
	protected _getKnown(id: string): IDesiredModelSource<TSource> | undefined {
		return this._known.get(id);
	}

	protected _knownSources(): IterableIterator<IDesiredModelSource<TSource>> {
		return this._known.values();
	}

	protected _getCurrentModelSource(id: string): ModelSource | undefined {
		const root = this._connection.rootState.value;
		return root && !(root instanceof Error) ? root.modelSources?.find(modelSource => modelSource.id === id) : undefined;
	}

	/** Whether the host's source has this window's registration: the same agent, format, and definition. */
	protected _isSameModelSource(existing: ModelSource, { request, definitionKey }: IDesiredModelSource<TSource>): boolean {
		return existing.provider === request.provider && this._getHostDefinitionKey(existing) === definitionKey;
	}

	/** Whether the host declined this definition of the source. */
	protected _wasRejected({ request, definitionKey }: IDesiredModelSource<TSource>): boolean {
		return this._rejected.get(request.modelSourceId) === definitionKey;
	}

	/** Whether another client removed the source after this window registered it. */
	protected _wasRemovedElsewhere(id: string): boolean {
		return this._removedElsewhere.has(id);
	}

	/** Removes, for every client, the sources the user removed from the configuration. */
	private _removeSources(isRemoved: (id: string) => boolean): void {
		const root = this._connection.rootState.value;
		if (!root || root instanceof Error) {
			return;
		}
		for (const modelSource of root.modelSources ?? []) {
			if (this._format.ownsId(modelSource.id) && isRemoved(modelSource.id)) {
				this._removeSource(modelSource.id);
			}
		}
	}

	/** Removes a source of this format from the host, for every client. */
	protected _removeSource(id: string): void {
		if (this._removing.has(id)) {
			return;
		}
		this._forget(id);
		this._removing.add(id);
		this._connection.dispatch(ROOT_STATE_URI, { type: ActionType.RootModelSourceRemoved, modelSourceId: id });
	}

	private _sync(): void {
		const root = this._connection.rootState.value;
		if (!root || root instanceof Error || this._store.isDisposed) {
			return;
		}
		const current = new Map((root.modelSources ?? []).map(modelSource => [modelSource.id, modelSource]));
		for (const id of [...this._removing]) {
			if (!current.has(id)) {
				this._removing.delete(id);
			}
		}
		for (const id of [...this._inFlight]) {
			if (this._contributed.has(id) && current.has(id)) {
				this._inFlight.delete(id);
			}
		}
		for (const [id, definitionKey] of [...this._contributed]) {
			const existing = current.get(id);
			if (this._inFlight.has(id) || (existing && this._getHostDefinitionKey(existing) === definitionKey)) {
				continue;
			}
			this._contributed.delete(id);
			if (!existing) {
				this._removedElsewhere.add(id);
			}
		}
		if (this._removeAllPending) {
			this._removeAllPending = false;
			for (const id of current.keys()) {
				if (this._format.ownsId(id)) {
					this._removeSource(id);
				}
			}
		}
		if (!this._sources) {
			this._onDidSync(new Map(), current);
			return;
		}
		const desired = this._desiredModelSources(root, this._sources);
		for (const id of [...this._known.keys()]) {
			if (!desired.has(id)) {
				this._forget(id);
			}
		}
		for (const [id, entry] of desired) {
			const { definitionKey } = entry;
			if (this._rejected.get(id) === definitionKey || this._inFlight.has(id) || this._removing.has(id)) {
				continue;
			}
			const existing = current.get(id);
			const known = this._known.get(id);
			const changedLocally = known !== undefined && (known.request.provider !== entry.request.provider || known.definitionKey !== definitionKey);
			if (!existing) {
				// Another client removed it: add it back only after a reconnect, or when the user changes it here.
				if (this._removedElsewhere.has(id) && !changedLocally) {
					continue;
				}
				this._dispatchModelSource(entry);
				continue;
			}
			if (!this._isSameModelSource(existing, entry)) {
				// Another client has a different definition. Replacing it here, unless the user changed the source here,
				// would make the two replace each other's indefinitely.
				if (changedLocally) {
					this._dispatchModelSource(entry);
				} else if (!known) {
					this._known.set(id, entry);
				}
				continue;
			}
			// Registering the unchanged source again keeps its status and key, and counts this window as a contributor.
			if (this._contributed.get(id) !== definitionKey) {
				this._dispatchModelSource(entry);
				continue;
			}
			this._known.set(id, entry);
			this._onDidFindRegistered(existing, entry);
		}
		this._onDidSync(desired, current);
	}

	private _forget(id: string): void {
		this._known.delete(id);
		this._contributed.delete(id);
		this._removedElsewhere.delete(id);
		this._rejected.delete(id);
		this._inFlight.delete(id);
		this._onDidForget(id);
	}

	private _desiredModelSources(root: RootState, sources: readonly TSource[]): Map<string, IDesiredModelSource<TSource>> {
		const desired = new Map<string, IDesiredModelSource<TSource>>();
		const { format } = this._format;
		// The local host is shared by this user's windows, so its sources outlive the window that registered them.
		const retention = this._connection.clientConnectionKind === AgentHostClientConnectionKind.Local ? ModelSourceRetentionPolicy.Host : ModelSourceRetentionPolicy.ContributingClient;
		for (const agent of root.agents) {
			if (!agentAcceptsModelSourceFormat(agent, format)) {
				continue;
			}
			for (const source of sources) {
				const id = this._format.getId(agent.provider, source);
				desired.set(id, {
					source,
					definitionKey: this._format.getDefinitionKey(source),
					request: {
						type: ActionType.RootModelSourceRegisterRequested,
						modelSourceId: id,
						provider: agent.provider,
						displayName: this._format.getDisplayName(source),
						registration: { format, definition: this._format.getDefinition(source) },
						retention: this._format.getRetention?.(source) ?? retention,
					},
				});
			}
		}
		return desired;
	}

	private _dispatchModelSource(entry: IDesiredModelSource<TSource>): void {
		const { request, definitionKey } = entry;
		const id = request.modelSourceId;
		this._known.set(id, entry);
		this._removedElsewhere.delete(id);
		this._contributed.delete(id);
		this._onWillRegister(id);
		this._inFlight.add(id);
		const isCurrent = () => this._known.get(id) === entry;
		this._connection.dispatchConfirmed(ROOT_STATE_URI, this._connection.rootState, request, CancellationToken.None).then(envelope => {
			if (!isCurrent()) {
				return;
			}
			if (envelope.rejectionReason) {
				this._logService.warn(`[AgentHostModelSourceRegistrar] The agent host declined the ${this._format.logName} ${request.displayName}: ${envelope.rejectionReason}`);
				this._inFlight.delete(id);
				this._rejected.set(id, definitionKey);
			} else {
				// The request stays in flight until the host publishes the source, if it hasn't yet.
				this._contributed.set(id, definitionKey);
			}
			this._sync();
		}, error => {
			if (isCurrent()) {
				// The next root state update, such as a reconnect, registers it again.
				this._inFlight.delete(id);
			}
			this._logService.warn(`[AgentHostModelSourceRegistrar] Failed to register the ${this._format.logName} ${request.displayName}: ${toErrorMessage(error)}`);
		});
	}

	/** The definition key of a host's copy of a source, or `undefined` when it has no definition in this format. */
	private _getHostDefinitionKey(modelSource: ModelSource): string | undefined {
		const registration = modelSource.registration;
		if (registration?.format !== this._format.format || typeof registration.definition !== 'object' || registration.definition === null) {
			return undefined;
		}
		if (!this._hostDefinitionKeys.has(registration.definition)) {
			this._hostDefinitionKeys.set(registration.definition, this._format.getHostDefinitionKey(registration.definition));
		}
		return this._hostDefinitionKeys.get(registration.definition);
	}
}
