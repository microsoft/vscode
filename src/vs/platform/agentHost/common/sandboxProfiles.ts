/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { DisposableStore } from '../../../base/common/lifecycle.js';
import { equals } from '../../../base/common/objects.js';
import type { ISandboxProfile } from '../../sandbox/common/sandboxProfiles.js';
import { IStorageService, StorageScope, StorageTarget } from '../../storage/common/storage.js';
import type { IAgentConnection } from './agentService.js';
import { AgentHostSandboxConfigKey, getSandboxProfileAssignment, sandboxConfigSchema, sandboxSettingIdToAgentHostKey, type ISandboxConfigValue, type ISandboxProfileAssignment } from './sandboxConfigSchema.js';
import { ActionType } from './state/protocol/actions.js';
import { ROOT_STATE_URI } from './state/sessionState.js';

/**
 * Reads the sandbox profile assigned to a connected agent host:
 * - `undefined` while the root state is unavailable or when the host does not advertise sandbox profiles;
 * - `null` when the host uses its default sandbox values;
 * - otherwise the host's copy of the assigned profile.
 */
export function readHostSandboxProfile(connection: IAgentConnection): ISandboxProfileAssignment | null | undefined {
	const rootState = connection.rootState.value;
	if (!rootState || rootState instanceof Error || !rootState.config?.schema.properties[AgentHostSandboxConfigKey.SandboxProfile]) {
		return undefined;
	}
	const value = rootState.config.values[AgentHostSandboxConfigKey.SandboxProfile];
	return (sandboxConfigSchema.validate(AgentHostSandboxConfigKey.SandboxProfile, value) && getSandboxProfileAssignment(value)) || null;
}

/**
 * Assigns a copy of `profile` to an agent host, or clears the assignment so
 * new sessions use the host's default sandbox values. The last write from any client wins.
 */
export function assignHostSandboxProfile(connection: IAgentConnection, profile: ISandboxProfile | undefined): void {
	setHostSandboxProfileAssignment(connection, profile && toHostSandboxProfile(profile));
}

export function setHostSandboxProfileAssignment(connection: IAgentConnection, assignment: ISandboxProfileAssignment | undefined): void {
	connection.dispatch(ROOT_STATE_URI, {
		type: ActionType.RootConfigChanged,
		// Root config changes merge, so `{}`, not an absent key, clears the assignment.
		config: { [AgentHostSandboxConfigKey.SandboxProfile]: assignment ?? {} },
	});
}

/** Calls `onChange` whenever the host's root state, and therefore possibly its assignment, changes. */
export function watchHostSandboxProfile(connection: IAgentConnection, store: DisposableStore, onChange: () => void): void {
	store.add(connection.rootState.onDidChange(() => onChange()));
}

/** A host's assigned profile as this machine last saw it. */
export interface IKnownSandboxProfileAssignment {
	readonly address: string;
	readonly name: string;
	readonly profile: ISandboxProfileAssignment;
}

// Per machine and not synced, like the profile library: it records what this machine last saw on each host.
// Each host has its own key, so windows that record different hosts at the same time never overwrite each
// other's entries. A window only rewrites the key of the host it records.
const assignmentKeyPrefix = 'chat.sandboxProfileAssignment.v1/';

function assignmentKey(address: string): string {
	return assignmentKeyPrefix + address;
}

/** What is stored for one host; its address is in the key. */
interface IStoredSandboxProfileAssignment {
	readonly name: string;
	readonly profile: ISandboxProfileAssignment;
}

/** Reads the last-known assignments, which remain available while hosts are disconnected and after a restart. */
export function readSandboxProfileAssignments(storage: IStorageService): readonly IKnownSandboxProfileAssignment[] {
	// List the stored items rather than keys by target: the key-to-target map is one value that windows rewrite as a whole.
	return storage.keys(StorageScope.APPLICATION_SHARED).flatMap(key => {
		if (!key.startsWith(assignmentKeyPrefix)) {
			return [];
		}
		const stored = storage.getObject<IStoredSandboxProfileAssignment>(key, StorageScope.APPLICATION_SHARED);
		return stored ? [{ address: key.slice(assignmentKeyPrefix.length), name: stored.name, profile: stored.profile }] : [];
	});
}

/** Reads the last-known assignment of the host at `address`. */
export function readKnownHostSandboxProfile(storage: IStorageService, address: string): ISandboxProfileAssignment | undefined {
	return storage.getObject<IStoredSandboxProfileAssignment>(assignmentKey(address), StorageScope.APPLICATION_SHARED)?.profile;
}

/**
 * Records a host's assignment as read by {@link readHostSandboxProfile}. `null` (Default) clears it;
 * `undefined` (state unavailable) keeps the previous value so a disconnect never forgets an assignment.
 */
export function rememberSandboxProfileAssignment(storage: IStorageService, address: string, name: string, profile: ISandboxProfileAssignment | null | undefined): void {
	if (profile === undefined) {
		return;
	}
	const key = assignmentKey(address);
	if (profile === null) {
		storage.remove(key, StorageScope.APPLICATION_SHARED);
		return;
	}
	const next: IStoredSandboxProfileAssignment = { name, profile };
	if (!equals(storage.getObject<IStoredSandboxProfileAssignment>(key, StorageScope.APPLICATION_SHARED), next)) {
		storage.store(key, next, StorageScope.APPLICATION_SHARED, StorageTarget.MACHINE);
	}
}

/** Calls `onChange` whenever a last-known assignment changes, including from another window. */
export function watchSandboxProfileAssignments(storage: IStorageService, store: DisposableStore, onChange: () => void): void {
	store.add(storage.onDidChangeValue(StorageScope.APPLICATION_SHARED, undefined, store)(e => {
		if (e.key.startsWith(assignmentKeyPrefix)) {
			onChange();
		}
	}));
}

/** Converts a profile from VS Code setting IDs to the host's sandbox keys. */
export function toHostSandboxProfile(profile: ISandboxProfile): ISandboxProfileAssignment {
	const sandbox: Record<string, unknown> = {};
	for (const [setting, value] of Object.entries(profile.settings)) {
		const key = sandboxSettingIdToAgentHostKey[setting];
		if (key && value !== undefined) {
			sandbox[key] = value;
		}
	}
	return {
		id: profile.id,
		name: profile.name,
		sandbox: sandbox as ISandboxConfigValue,
		...(typeof profile.updatedAt === 'number' ? { updatedAt: profile.updatedAt } : undefined),
	};
}

/** Converts a host's assigned profile back to VS Code setting IDs, for saving it to the library. */
export function fromHostSandboxProfile(assignment: ISandboxProfileAssignment): ISandboxProfile {
	const settings: ISandboxProfile['settings'] = {};
	const sandbox = assignment.sandbox as Record<string, ISandboxProfile['settings'][string] | undefined>;
	for (const [setting, key] of Object.entries(sandboxSettingIdToAgentHostKey)) {
		const value = sandbox[key];
		if (value !== undefined) {
			settings[setting] = value;
		}
	}
	return {
		id: assignment.id,
		name: assignment.name,
		settings,
		...(typeof assignment.updatedAt === 'number' ? { updatedAt: assignment.updatedAt } : undefined),
	};
}

/** Returns whether a host's copy of a profile differs in sandbox settings from this machine's copy. */
export function isSandboxProfileOutOfSync(host: ISandboxProfileAssignment, local: ISandboxProfile): boolean {
	return !equals(host.sandbox, toHostSandboxProfile(local).sandbox);
}

/**
 * Returns whether this machine's local profile should be pushed to a reconnecting host: whenever the local
 * copy has a strictly newer `updatedAt`, even if its content matches. Pushing an equal copy still records
 * the newer timestamp on the host, so another device's older edit can't overwrite it later.
 */
export function shouldPushSandboxProfileToHost(host: ISandboxProfileAssignment, local: ISandboxProfile): boolean {
	return typeof local.updatedAt === 'number' && local.updatedAt > (host.updatedAt ?? 0);
}
