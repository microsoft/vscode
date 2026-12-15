/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { RunOnceScheduler } from '../../../base/common/async.js';
import { Emitter, Event } from '../../../base/common/event.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import { revive } from '../../../base/common/marshalling.js';
import { IServerChannel } from '../../../base/parts/ipc/common/ipc.js';
import { ILogService } from '../../log/common/log.js';
import { IBaseSerializableStorageRequest, ISerializableCompareAndSwapRequest, ISerializableCompareAndSwapResult, ISerializableGetValueRequest, ISerializableItemsChangeEvent, ISerializableUpdateRequest, Key, Value } from '../common/storageIpc.js';
import { ApplicationSharedStorageMain, IStorageChangeEvent, IStorageMain } from './storageMain.js';
import { IStorageMainService } from './storageMainService.js';
import { IUserDataProfile } from '../../userDataProfile/common/userDataProfile.js';
import { reviveIdentifier, IAnyWorkspaceIdentifier } from '../../workspace/common/workspace.js';

/**
 * Sends the changes of a storage to the listeners. Changes are
 * collected for a while and sent as one event to reduce IPC traffic.
 */
class StorageChangeEmitter extends Disposable {

	private static readonly STORAGE_CHANGE_DEBOUNCE_TIME = 100;

	private readonly _onDidChangeStorage = this._register(new Emitter<ISerializableItemsChangeEvent>());
	readonly onDidChangeStorage = this._onDidChangeStorage.event;

	private pendingChanges: IStorageChangeEvent[] = [];
	private readonly sendScheduler = this._register(new RunOnceScheduler(() => this.sendPendingChanges(), StorageChangeEmitter.STORAGE_CHANGE_DEBOUNCE_TIME));

	constructor(private readonly storage: IStorageMain) {
		super();

		this._register(storage.onDidChangeStorage(e => {
			this.pendingChanges.push(e);
			this.sendScheduler.schedule(); // wait anew with every change
		}));
	}

	/**
	 * Sends the changes collected so far without waiting any longer.
	 */
	flush(): void {
		this.sendScheduler.flush();
	}

	private sendPendingChanges(): void {
		const changed = new Map<Key, Value>();
		const deleted = new Set<Key>();
		for (const event of this.pendingChanges) {
			// Read what the storage has and nothing else: `get` of the shared
			// application storage would bring a removed key back from the
			// storage it was moved from, if that storage still has the key.
			const existing = this.storage.items.get(event.key);
			if (typeof existing === 'string') {
				changed.set(event.key, existing);
			} else {
				deleted.add(event.key);
			}
		}
		this.pendingChanges = [];

		this._onDidChangeStorage.fire({
			changed: Array.from(changed.entries()),
			deleted: Array.from(deleted.values())
		});
	}
}

export class StorageDatabaseChannel extends Disposable implements IServerChannel {

	private readonly applicationStorageChangeEmitter: StorageChangeEmitter;
	private readonly applicationSharedStorageChangeEmitter: StorageChangeEmitter;

	private readonly mapProfileToStorageChangeEmitter = new Map<string /* profile ID */, StorageChangeEmitter>();

	constructor(
		private readonly logService: ILogService,
		private readonly storageMainService: IStorageMainService
	) {
		super();

		this.applicationStorageChangeEmitter = this._register(new StorageChangeEmitter(storageMainService.applicationStorage));
		this.applicationSharedStorageChangeEmitter = this._register(new StorageChangeEmitter(storageMainService.applicationSharedStorage));
	}

	//#region Storage Change Events

	private getApplicationStorageChangeEmitter(applicationShared: boolean | undefined): StorageChangeEmitter {
		return applicationShared ? this.applicationSharedStorageChangeEmitter : this.applicationStorageChangeEmitter;
	}

	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	listen(_: unknown, event: string, arg: IBaseSerializableStorageRequest): Event<any> {
		switch (event) {
			case 'onDidChangeStorage': {
				const profile = arg.profile ? revive<IUserDataProfile>(arg.profile) : undefined;

				// Without profile: application or application-shared scope
				if (!profile) {
					return this.getApplicationStorageChangeEmitter(arg.applicationShared).onDidChangeStorage;
				}

				// With profile: profile scope for the profile
				let profileStorageChangeEmitter = this.mapProfileToStorageChangeEmitter.get(profile.id);
				if (!profileStorageChangeEmitter) {
					profileStorageChangeEmitter = this._register(new StorageChangeEmitter(this.storageMainService.profileStorage(profile)));
					this.mapProfileToStorageChangeEmitter.set(profile.id, profileStorageChangeEmitter);
				}

				return profileStorageChangeEmitter.onDidChangeStorage;
			}
		}

		throw new Error(`Event not found: ${event}`);
	}

	//#endregion

	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	async call(_: unknown, command: string, arg: IBaseSerializableStorageRequest): Promise<any> {
		const profile = arg.profile ? revive<IUserDataProfile>(arg.profile) : undefined;
		const workspace = reviveIdentifier(arg.workspace);
		const applicationShared = arg.applicationShared;

		// Get storage to be ready
		const storage = await this.withStorageInitialized(profile, workspace, applicationShared);

		// handle call
		switch (command) {
			case 'getItems': {
				const items = new Map(storage.items);
				return Array.from(items.entries());
			}

			case 'getValue': {
				const request = arg as ISerializableGetValueRequest;
				return storage.get(request.key);
			}

			case 'getFallbackApplicationStorageItems': {
				if (storage instanceof ApplicationSharedStorageMain) {
					return Array.from(storage.applicationStorageItems.entries());
				}
				return [];
			}

			case 'updateItems': {
				const items: ISerializableUpdateRequest = arg;

				if (items.insert) {
					for (const [key, value] of items.insert) {
						storage.set(key, value);
					}
				}

				items.delete?.forEach(key => storage.delete(key));

				// A workspace storage has no change events, because only the window
				// that has the workspace open uses it. A request for one has no profile
				// either, so without this check it would send the changes of the
				// application storage.
				if (items.announce && !workspace) {
					const storageChangeEmitter = profile ? this.mapProfileToStorageChangeEmitter.get(profile.id) : this.getApplicationStorageChangeEmitter(applicationShared);
					storageChangeEmitter?.flush();
				}

				break;
			}

			case 'compareAndSwap': {
				const request = arg as ISerializableCompareAndSwapRequest;
				const currentValue = storage.get(request.key);
				if (currentValue !== request.expectedValue) {
					const result: ISerializableCompareAndSwapResult = { swapped: false, currentValue };
					return result;
				}

				storage.set(request.key, request.newValue);
				const result: ISerializableCompareAndSwapResult = { swapped: true, currentValue: request.newValue };
				return result;
			}

			case 'optimize': {
				return storage.optimize();
			}

			case 'isUsed': {
				const path = arg.payload as string | undefined;
				if (typeof path === 'string') {
					return this.storageMainService.isUsed(path);
				}
				return false;
			}

			default:
				throw new Error(`Call not found: ${command}`);
		}
	}

	private async withStorageInitialized(profile: IUserDataProfile | undefined, workspace: IAnyWorkspaceIdentifier | undefined, applicationShared?: boolean): Promise<IStorageMain> {
		let storage: IStorageMain;
		if (workspace) {
			storage = this.storageMainService.workspaceStorage(workspace);
		} else if (profile) {
			storage = this.storageMainService.profileStorage(profile);
		} else if (applicationShared) {
			storage = this.storageMainService.applicationSharedStorage;
		} else {
			storage = this.storageMainService.applicationStorage;
		}

		try {
			await storage.init();
		} catch (error) {
			this.logService.error(`StorageIPC#init: Unable to init ${workspace ? 'workspace' : profile ? 'profile' : applicationShared ? 'application-shared' : 'application'} storage due to ${error}`);
		}

		return storage;
	}
}
