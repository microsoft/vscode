/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../base/common/event.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import { InstantiationType, registerSingleton } from '../../instantiation/common/extensions.js';
import { IStorageService, StorageScope, StorageTarget } from '../../storage/common/storage.js';
import { IRemoteAgentHostLocationPreferenceChange, IRemoteAgentHostLocationPreferenceService, isRemoteAgentHostLocationPreference, RemoteAgentHostLocationPreference } from '../common/remoteAgentHostLocationPreference.js';

/** Storage key for the JSON map of per-host remote agent run location preferences. */
export const REMOTE_AGENT_HOST_LOCATION_PREFERENCE_STORAGE_KEY = 'remoteAgentHost.locationPreferences';

/** Storage key for the JSON array of host keys that are editor-bound. */
export const REMOTE_AGENT_HOST_EDITOR_BOUND_STORAGE_KEY = 'remoteAgentHost.editorBoundHosts';

function parseEditorBoundHosts(raw: string | undefined): Set<string> {
	try {
		const parsed: unknown = raw ? JSON.parse(raw) : undefined;
		return new Set(Array.isArray(parsed) ? parsed.filter((hostKey): hostKey is string => typeof hostKey === 'string' && !!hostKey) : []);
	} catch {
		return new Set();
	}
}

/**
 * Parse the persisted preference map. Any entry with a non-string key or an
 * unrecognized preference value is dropped rather than discarding the whole
 * map, so one bad entry never destroys the rest of the user's preferences.
 */
export function parseRemoteAgentHostLocationPreferences(raw: string | undefined): Map<string, RemoteAgentHostLocationPreference> {
	const preferences = new Map<string, RemoteAgentHostLocationPreference>();
	if (!raw) {
		return preferences;
	}

	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return preferences;
	}
	if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
		return preferences;
	}

	for (const [hostKey, value] of Object.entries(parsed as Record<string, unknown>)) {
		if (hostKey && isRemoteAgentHostLocationPreference(value)) {
			preferences.set(hostKey, value);
		}
	}
	return preferences;
}

export class RemoteAgentHostLocationPreferenceService extends Disposable implements IRemoteAgentHostLocationPreferenceService {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChangePreference = this._register(new Emitter<IRemoteAgentHostLocationPreferenceChange>());
	readonly onDidChangePreference: Event<IRemoteAgentHostLocationPreferenceChange> = this._onDidChangePreference.event;

	private readonly _onDidChangeEditorBound = this._register(new Emitter<string>());
	readonly onDidChangeEditorBound: Event<string> = this._onDidChangeEditorBound.event;

	/** Last observed preferences, used to report which hosts another window changed. */
	private _knownPreferences: Map<string, RemoteAgentHostLocationPreference>;
	private _editorBoundHosts: Set<string>;

	constructor(
		@IStorageService private readonly _storageService: IStorageService,
	) {
		super();
		this._knownPreferences = this._readPreferences();
		this._editorBoundHosts = this._readEditorBoundHosts();
		this._register(this._storageService.onDidChangeValue(StorageScope.APPLICATION, REMOTE_AGENT_HOST_LOCATION_PREFERENCE_STORAGE_KEY, this._store)(e => {
			if (e.external) {
				this._syncExternalChanges();
			}
		}));
		this._register(this._storageService.onDidChangeValue(StorageScope.APPLICATION, REMOTE_AGENT_HOST_EDITOR_BOUND_STORAGE_KEY, this._store)(e => {
			if (e.external) {
				const previous = this._editorBoundHosts;
				const current = this._editorBoundHosts = this._readEditorBoundHosts();
				for (const hostKey of new Set([...previous, ...current])) {
					if (previous.has(hostKey) !== current.has(hostKey)) {
						this._onDidChangeEditorBound.fire(hostKey);
					}
				}
			}
		}));
	}

	getPreference(hostKey: string): RemoteAgentHostLocationPreference | undefined {
		return this._readPreferences().get(hostKey);
	}

	setPreference(hostKey: string, preference: RemoteAgentHostLocationPreference): void {
		const preferences = this._readPreferences();
		const previous = preferences.get(hostKey);
		if (previous === preference) {
			return;
		}
		preferences.set(hostKey, preference);
		this._writePreferences(preferences);
		this._knownPreferences = preferences;
		this._onDidChangePreference.fire({ hostKey, previous });
	}

	isEditorBound(hostKey: string): boolean {
		return this._editorBoundHosts.has(hostKey);
	}

	setEditorBound(hostKey: string, editorBound: boolean): void {
		if (this._editorBoundHosts.has(hostKey) === editorBound) {
			return;
		}
		const hosts = new Set(this._editorBoundHosts);
		if (editorBound) {
			hosts.add(hostKey);
		} else {
			hosts.delete(hostKey);
		}
		this._editorBoundHosts = hosts;
		if (hosts.size === 0) {
			this._storageService.remove(REMOTE_AGENT_HOST_EDITOR_BOUND_STORAGE_KEY, StorageScope.APPLICATION);
		} else {
			this._storageService.store(REMOTE_AGENT_HOST_EDITOR_BOUND_STORAGE_KEY, JSON.stringify([...hosts]), StorageScope.APPLICATION, StorageTarget.MACHINE);
		}
		this._onDidChangeEditorBound.fire(hostKey);
	}

	private _readEditorBoundHosts(): Set<string> {
		return parseEditorBoundHosts(this._storageService.get(REMOTE_AGENT_HOST_EDITOR_BOUND_STORAGE_KEY, StorageScope.APPLICATION));
	}

	private _syncExternalChanges(): void {
		const previous = this._knownPreferences;
		const current = this._knownPreferences = this._readPreferences();
		for (const hostKey of new Set([...previous.keys(), ...current.keys()])) {
			if (previous.get(hostKey) !== current.get(hostKey)) {
				this._onDidChangePreference.fire({ hostKey, previous: previous.get(hostKey) });
			}
		}
	}

	private _readPreferences(): Map<string, RemoteAgentHostLocationPreference> {
		return parseRemoteAgentHostLocationPreferences(this._storageService.get(REMOTE_AGENT_HOST_LOCATION_PREFERENCE_STORAGE_KEY, StorageScope.APPLICATION));
	}

	private _writePreferences(preferences: Map<string, RemoteAgentHostLocationPreference>): void {
		if (preferences.size === 0) {
			this._storageService.remove(REMOTE_AGENT_HOST_LOCATION_PREFERENCE_STORAGE_KEY, StorageScope.APPLICATION);
			return;
		}
		this._storageService.store(
			REMOTE_AGENT_HOST_LOCATION_PREFERENCE_STORAGE_KEY,
			JSON.stringify(Object.fromEntries(preferences)),
			StorageScope.APPLICATION,
			StorageTarget.MACHINE,
		);
	}
}

registerSingleton(IRemoteAgentHostLocationPreferenceService, RemoteAgentHostLocationPreferenceService, InstantiationType.Delayed);
