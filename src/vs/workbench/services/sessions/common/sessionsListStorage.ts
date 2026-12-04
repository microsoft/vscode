/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../base/common/event.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { IStorageService, IApplicationStorageValueChangeEvent, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';

/** Sessions list state that combines a value of older builds with the device's own. */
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
 * does not roam it.
 *
 * Only the window that `migratesPreviousState`, the Agents window, adopts the state of older
 * builds; other windows read the shared state alone. Older builds kept the state under the same
 * key per profile. The default profile's storage is the application's, so its state is already
 * shared. The Agents window's profile state is merged into the shared state through `merge` once.
 *
 * Before that, the state was user state under `legacySyncedKey`, which Settings Sync roamed
 * across devices. Until the device owns its state, each read combines the window's profile's
 * legacy value with the device's value through `migrate`, also when Settings Sync downloads the
 * legacy value after an earlier read, unless the profile owned its state in an older build.
 * `migrate` and `merge` adopt a value that holds anything the
 * user made, which makes the device own its state, and may keep bookkeeping, which older builds
 * also stored alone, without doing so. Once the device owns its state, emptying that state does
 * not bring a previous value back. Previous values are left in place for older builds: removing
 * the legacy value would sync the removal to devices that still run them, which would then lose
 * their state.
 */
export function readMachineSessionsListState(storageService: IStorageService, key: string, legacySyncedKey: string, migrate: (previousValue: string, value: string | undefined) => IMigratedSessionsListState, merge: (previousValue: string, value: string | undefined) => IMigratedSessionsListState, migratesPreviousState: boolean): string | undefined {
	if (!migratesPreviousState) {
		return readDeviceValue(storageService, key, merge);
	}
	if (!storageService.getBoolean(getMergedProfileKey(key), StorageScope.PROFILE, false)) {
		const profileValue = storageService.get(key, StorageScope.PROFILE);
		if (profileValue !== undefined && profileValue !== storageService.get(key, StorageScope.APPLICATION)) {
			const merged = merge(profileValue, readDeviceValue(storageService, key, merge));
			storeMachineSessionsListState(storageService, key, merged.value, merged.userMade);
		}
		storageService.store(getMergedProfileKey(key), true, StorageScope.PROFILE, StorageTarget.MACHINE);
	}
	const value = readDeviceValue(storageService, key, merge);
	if (storageService.getBoolean(getOwnedKey(key), StorageScope.APPLICATION, false) || storageService.getBoolean(getOwnedKey(key), StorageScope.PROFILE, false)) {
		return value;
	}
	const legacyValue = storageService.get(legacySyncedKey, StorageScope.PROFILE);
	if (legacyValue === undefined) {
		return value;
	}
	const migrated = migrate(legacyValue, value);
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

/**
 * The device's state. Until the device owns it, its bookkeeping, into which the bookkeeping that an older build of the
 * default profile stores under `key` is combined once per value, so that later changes to the bookkeeping stay.
 */
function readDeviceValue(storageService: IStorageService, key: string, merge: (previousValue: string, value: string | undefined) => IMigratedSessionsListState): string | undefined {
	const value = storageService.get(key, StorageScope.APPLICATION);
	if (storageService.getBoolean(getOwnedKey(key), StorageScope.APPLICATION, false)) {
		return value;
	}
	const bookkeeping = storageService.get(getBookkeepingKey(key), StorageScope.APPLICATION);
	if (value === undefined || value === storageService.get(getCombinedBookkeepingKey(key), StorageScope.APPLICATION)) {
		return bookkeeping;
	}
	const combined = merge(value, bookkeeping).value;
	if (combined === undefined) {
		storageService.remove(getBookkeepingKey(key), StorageScope.APPLICATION);
	} else {
		storageService.store(getBookkeepingKey(key), combined, StorageScope.APPLICATION, StorageTarget.MACHINE);
	}
	storageService.store(getCombinedBookkeepingKey(key), value, StorageScope.APPLICATION, StorageTarget.MACHINE);
	return combined;
}

function getOwnedKey(key: string): string {
	return `${key}.ownedByDevice`;
}

function getBookkeepingKey(key: string): string {
	return `${key}.bookkeeping`;
}

function getCombinedBookkeepingKey(key: string): string {
	return `${key}.bookkeeping.combined`;
}

function getMergedProfileKey(key: string): string {
	return `${key}.mergedIntoApplication`;
}
