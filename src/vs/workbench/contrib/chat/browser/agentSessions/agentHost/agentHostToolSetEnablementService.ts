/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable, DisposableStore } from '../../../../../../base/common/lifecycle.js';
import { derived, IObservable, IReader, ISettableObservable, observableSignalFromEvent, observableValue } from '../../../../../../base/common/observable.js';
import { IAgentHostConnectionsService } from '../../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { findRemoteAgentHostSessionTypeAuthority, isRemoteAgentHostSessionType, parseRemoteAgentHostHarness, toLocalAgentHostSessionType } from '../../../../../../platform/agentHost/common/agentHostSessionType.js';
import { InstantiationType, registerSingleton } from '../../../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../../platform/storage/common/storage.js';
import { IUserDataProfileService } from '../../../../../services/userDataProfile/common/userDataProfile.js';
import { AGENT_HOST_TOOL_SET_ENABLEMENT_STORAGE_KEY, migrateCustomizationEnablementToApplicationStorage } from '../../../common/customizationEnablementStorage.js';
import { isClientToolForSessionType } from './agentHostToolUtils.js';

export const IAgentHostToolSetEnablementService = createDecorator<IAgentHostToolSetEnablementService>('agentHostToolSetEnablementService');

/** The Copilot CLI agent-host session type. */
export const AGENT_HOST_COPILOT_CLI_SESSION_TYPE = 'agent-host-copilotcli';

/**
 * Whether a session type runs the Copilot CLI harness, locally or on a remote agent host.
 */
export function isCopilotCliSessionType(sessionType: string): boolean {
	return sessionType === AGENT_HOST_COPILOT_CLI_SESSION_TYPE || parseRemoteAgentHostHarness(sessionType) === 'copilotcli';
}

/**
 * Tool / tool-set enablement state. Both maps are keyed by id and store only deviations from the
 * default ("enabled"). A tool's effective state resolves child → parent → default:
 * `tools[toolId] ?? toolSets[setId] ?? true`. Storing the tool-set default (rather than every
 * member) lets a disabled group also cover member tools that register later.
 */
export interface IToolEnablementState {
	readonly toolSets: ReadonlyMap<string, boolean>;
	readonly tools: ReadonlyMap<string, boolean>;
}

export type TriState = boolean | 'mixed';

/** Whether `toolId`, as a member of `toolSetId`, is effectively enabled. */
export function isToolEnabledInSet(state: IToolEnablementState, toolSetId: string, toolId: string): boolean {
	return state.tools.get(toolId) ?? state.toolSets.get(toolSetId) ?? true;
}

/** Aggregate tri-state of a tool set, derived from its member tools' effective states. */
export function getToolSetTriState(state: IToolEnablementState, toolSetId: string, toolIds: readonly string[]): TriState {
	let anyOn = false;
	let anyOff = false;
	for (const toolId of toolIds) {
		if (isToolEnabledInSet(state, toolSetId, toolId)) {
			anyOn = true;
		} else {
			anyOff = true;
		}
		if (anyOn && anyOff) {
			return 'mixed';
		}
	}
	return anyOn;
}

/** The subset of a tool set needed to count its enabled tools. {@link IToolSet} satisfies this shape. */
export interface ICountableToolSet {
	readonly id: string;
	readonly deprecated?: boolean;
	getTools(reader?: IReader): Iterable<{ readonly id: string; readonly tags?: readonly string[] }>;
}

/** Counts the enabled tools that sessions of `sessionType` can receive across the non-deprecated tool sets surfaced in Chat Customizations → Tools. */
export function countEnabledCustomizationTools(toolSets: Iterable<ICountableToolSet>, state: IToolEnablementState, sessionType: string, reader?: IReader): number {
	const enabled = new Set<string>();
	for (const ts of toolSets) {
		if (ts.deprecated) {
			continue;
		}
		for (const tool of ts.getTools(reader)) {
			if (isClientToolForSessionType(tool, sessionType) && isToolEnabledInSet(state, ts.id, tool.id)) {
				enabled.add(tool.id);
			}
		}
	}
	return enabled.size;
}

/**
 * Per-session-type tool / tool-set enablement for the Chat Customizations → Tools section,
 * persisted in application storage so every window and profile shares it. Each agent host harness
 * has its own switches, which decide the client tools its sessions receive. A remote agent host
 * session type (`remote-{authority}-{provider}`) shares the state of the local session type for the
 * same harness (`agent-host-{provider}`).
 */
export interface IAgentHostToolSetEnablementService {
	readonly _serviceBrand: undefined;

	/** Observable enablement state for `sessionType`. Missing keys default to enabled. */
	observe(sessionType: string): IObservable<IToolEnablementState>;

	/** Current enablement state for `sessionType`. */
	getState(sessionType: string): IToolEnablementState;

	/** Enable/disable a whole tool set; clears any per-tool overrides for its members. */
	setToolSetEnabled(sessionType: string, toolSetId: string, toolIds: readonly string[], enabled: boolean): void;

	/** Enable/disable a single tool within `toolSetId`. */
	setToolEnabled(sessionType: string, toolSetId: string, toolId: string, enabled: boolean): void;
}

const STORAGE_KEY = AGENT_HOST_TOOL_SET_ENABLEMENT_STORAGE_KEY;
const EMPTY_STATE: IToolEnablementState = { toolSets: new Map(), tools: new Map() };

interface IStoredShape {
	readonly [sessionType: string]: {
		readonly toolSets?: { readonly [id: string]: boolean };
		readonly tools?: { readonly [id: string]: boolean };
	};
}

export class AgentHostToolSetEnablementService extends Disposable implements IAgentHostToolSetEnablementService {
	declare readonly _serviceBrand: undefined;

	private readonly _state: ISettableObservable<ReadonlyMap<string, IToolEnablementState>>;
	private readonly _sessionResolution: IObservable<void>;

	constructor(
		@IStorageService private readonly _storageService: IStorageService,
		@IUserDataProfileService userDataProfileService: IUserDataProfileService,
		@IAgentHostConnectionsService private readonly _connectionsService: IAgentHostConnectionsService,
	) {
		super();
		migrateCustomizationEnablementToApplicationStorage(this._storageService, userDataProfileService.currentProfile);
		this._state = observableValue('agentHostToolSetEnablement', this._load());
		this._sessionResolution = observableSignalFromEvent(this, this._connectionsService.onDidChangeSessionResolution);
		const storeForListener = this._register(new DisposableStore());
		this._register(this._storageService.onDidChangeValue(StorageScope.APPLICATION, STORAGE_KEY, storeForListener)(() => {
			this._state.set(this._load(), undefined);
		}));
	}

	observe(sessionType: string): IObservable<IToolEnablementState> {
		return derived(reader => {
			this._sessionResolution.read(reader);
			return this._state.read(reader).get(this._getEnablementSessionType(sessionType)) ?? EMPTY_STATE;
		});
	}

	getState(sessionType: string): IToolEnablementState {
		return this._state.get().get(this._getEnablementSessionType(sessionType)) ?? EMPTY_STATE;
	}

	/**
	 * The session type whose state applies to `sessionType`. The same harness keeps one set of
	 * switches wherever its host runs, e.g. the Agents window reaches an editor window's own agent
	 * host as a remote agent host. Authorities and providers may both contain `-`, so a remote
	 * session type is split using the authority of a known connection.
	 */
	private _getEnablementSessionType(sessionType: string): string {
		if (!isRemoteAgentHostSessionType(sessionType)) {
			return sessionType;
		}
		const authorities = this._connectionsService.connections.filter(c => !c.isAmbient).map(c => c.authority);
		const authority = findRemoteAgentHostSessionTypeAuthority(sessionType, authorities);
		return (authority && toLocalAgentHostSessionType(sessionType, authority)) || sessionType;
	}

	setToolSetEnabled(sessionType: string, toolSetId: string, toolIds: readonly string[], enabled: boolean): void {
		const state = this.getState(sessionType);
		const toolSets = new Map(state.toolSets);
		const tools = new Map(state.tools);
		// Default is enabled, so an enabled set is the absence of an entry.
		if (enabled) {
			toolSets.delete(toolSetId);
		} else {
			toolSets.set(toolSetId, false);
		}
		// The set toggle is authoritative: drop any per-tool overrides so members follow it.
		for (const toolId of toolIds) {
			tools.delete(toolId);
		}
		this._setState(sessionType, { toolSets, tools });
	}

	setToolEnabled(sessionType: string, toolSetId: string, toolId: string, enabled: boolean): void {
		const state = this.getState(sessionType);
		const tools = new Map(state.tools);
		// Keep storage sparse: only record overrides that differ from the set's default.
		const setDefault = state.toolSets.get(toolSetId) ?? true;
		if (enabled === setDefault) {
			tools.delete(toolId);
		} else {
			tools.set(toolId, enabled);
		}
		this._setState(sessionType, { toolSets: state.toolSets, tools });
	}

	private _setState(sessionType: string, next: IToolEnablementState): void {
		const key = this._getEnablementSessionType(sessionType);
		const current = new Map(this._state.get());
		if (next.toolSets.size === 0 && next.tools.size === 0) {
			current.delete(key);
		} else {
			current.set(key, { toolSets: new Map(next.toolSets), tools: new Map(next.tools) });
		}
		this._state.set(current, undefined);
		this._save(current);
	}

	private _load(): ReadonlyMap<string, IToolEnablementState> {
		const raw = this._storageService.get(STORAGE_KEY, StorageScope.APPLICATION);
		if (!raw) {
			return new Map();
		}
		try {
			const parsed = JSON.parse(raw) as IStoredShape;
			const out = new Map<string, IToolEnablementState>();
			for (const [sessionType, entry] of Object.entries(parsed)) {
				const toolSets = new Map<string, boolean>();
				const tools = new Map<string, boolean>();
				for (const [id, value] of Object.entries(entry.toolSets ?? {})) {
					toolSets.set(id, value);
				}
				for (const [id, value] of Object.entries(entry.tools ?? {})) {
					tools.set(id, value);
				}
				if (toolSets.size > 0 || tools.size > 0) {
					out.set(sessionType, { toolSets, tools });
				}
			}
			return out;
		} catch {
			return new Map();
		}
	}

	private _save(state: ReadonlyMap<string, IToolEnablementState>): void {
		if (state.size === 0) {
			this._storageService.remove(STORAGE_KEY, StorageScope.APPLICATION);
			return;
		}
		const out: Record<string, { toolSets: Record<string, boolean>; tools: Record<string, boolean> }> = {};
		for (const [sessionType, entry] of state) {
			out[sessionType] = {
				toolSets: Object.fromEntries(entry.toolSets),
				tools: Object.fromEntries(entry.tools),
			};
		}
		this._storageService.store(STORAGE_KEY, JSON.stringify(out), StorageScope.APPLICATION, StorageTarget.MACHINE);
	}
}

registerSingleton(IAgentHostToolSetEnablementService, AgentHostToolSetEnablementService, InstantiationType.Delayed);
