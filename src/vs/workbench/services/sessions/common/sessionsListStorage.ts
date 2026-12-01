/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../base/common/event.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { IStorageService, IApplicationStorageValueChangeEvent, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';

/** Sessions list state that combines the value older builds synced with the device's own. */
export interface IMigratedSessionsListState {
	/** The state to use and keep on the device, or `undefined` for none. */
	readonly value: string | undefined;
	/** Whether the state holds anything the user made, which makes the device own its state. */
	readonly userMade: boolean;
}

/**
 * Reads Sessions list state that every window on this device shares and that stays on this device:
 * {@link storeMachineSessionsListState} stores it under `key` in the application with
 * {@link StorageTarget.MACHINE}, so it does not depend on the window's profile and Settings Sync
 * does not roam it. `key` must differ from `profileKey`: the default profile's storage is the
 * application's.
 *
 * Older builds kept the state per profile under `profileKey`, and before that as user state under
 * `legacySyncedKey`, which Settings Sync roamed across devices. Until the device owns its state,
 * each read combines the state of the window's profile, which itself combines the profile's legacy
 * value as older builds did, with the device's bookkeeping through `migrate`. `migrate` adopts a
 * previous value that holds anything the user made, which makes the device own its state, and may
 * keep bookkeeping, which older builds also stored alone, without doing so. Once the device owns
 * its state, emptying that state does not bring a previous value back. Previous values are left in
 * place for older builds: removing the legacy value would sync the removal to devices that still
 * run them, which would then lose their state.
 */
export function readMachineSessionsListState(storageService: IStorageService, key: string, profileKey: string, legacySyncedKey: string, migrate: (previousValue: string, value: string | undefined) => IMigratedSessionsListState): string | undefined {
	if (storageService.getBoolean(getOwnedKey(key), StorageScope.APPLICATION, false)) {
		return storageService.get(key, StorageScope.APPLICATION);
	}
	const value = storageService.get(key, StorageScope.APPLICATION) ?? storageService.get(getBookkeepingKey(key), StorageScope.APPLICATION);
	const profileValue = readProfileSessionsListState(storageService, profileKey, legacySyncedKey, migrate);
	if (profileValue === undefined) {
		return value;
	}
	const migrated = migrate(profileValue, value);
	storeMachineSessionsListState(storageService, key, migrated.value, migrated.userMade);
	return migrated.value;
}

/**
 * Stores the state that {@link readMachineSessionsListState} reads, or removes it when `value`
 * is `undefined`. `userMade` tells whether the state holds anything the user made, which makes
 * the device own its state. Bookkeeping alone, such as which sessions left their group, is not
 * user made and leaves adopting a previous value pending. Until the device owns its state, such
 * bookkeeping is kept apart from the state, which adopting then combines it with: storing it as
 * the state could replace the state that another window, starting at the same time, adopts.
 */
export function storeMachineSessionsListState(storageService: IStorageService, key: string, value: string | undefined, userMade: boolean): void {
	if (userMade) {
		storageService.store(getOwnedKey(key), true, StorageScope.APPLICATION, StorageTarget.MACHINE);
		storageService.remove(getBookkeepingKey(key), StorageScope.APPLICATION);
	}
	const storedKey = userMade || storageService.getBoolean(getOwnedKey(key), StorageScope.APPLICATION, false) ? key : getBookkeepingKey(key);
	if (value === undefined) {
		storageService.remove(storedKey, StorageScope.APPLICATION);
	} else {
		storageService.store(storedKey, value, StorageScope.APPLICATION, StorageTarget.MACHINE);
	}
}

/**
 * Fires when another window changes the state that {@link readMachineSessionsListState}
 * reads under `key`, or its bookkeeping, but not when this window stores them.
 */
export function onDidChangeMachineSessionsListStateExternally(storageService: IStorageService, key: string, disposables: DisposableStore): Event<IApplicationStorageValueChangeEvent> {
	return Event.filter(Event.any(
		storageService.onDidChangeValue(StorageScope.APPLICATION, key, disposables),
		storageService.onDidChangeValue(StorageScope.APPLICATION, getBookkeepingKey(key), disposables),
	), e => !!e.external, disposables);
}

/** The state that older builds kept per profile, combined with the profile's legacy synced value as they did. */
function readProfileSessionsListState(storageService: IStorageService, profileKey: string, legacySyncedKey: string, migrate: (previousValue: string, value: string | undefined) => IMigratedSessionsListState): string | undefined {
	const value = storageService.get(profileKey, StorageScope.PROFILE);
	if (storageService.getBoolean(getOwnedKey(profileKey), StorageScope.PROFILE, false)) {
		return value;
	}
	const legacyValue = storageService.get(legacySyncedKey, StorageScope.PROFILE);
	return legacyValue === undefined ? value : migrate(legacyValue, value).value;
}

function getOwnedKey(key: string): string {
	return `${key}.ownedByDevice`;
}

function getBookkeepingKey(key: string): string {
	return `${key}.bookkeeping`;
}
