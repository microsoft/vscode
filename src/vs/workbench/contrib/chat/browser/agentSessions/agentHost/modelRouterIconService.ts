/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../../../base/common/event.js';
import { Disposable } from '../../../../../../base/common/lifecycle.js';
import { InstantiationType, registerSingleton } from '../../../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../../platform/storage/common/storage.js';

export const IModelRouterIconService = createDecorator<IModelRouterIconService>('modelRouterIconService');

/**
 * The icons the user gave their model routers. An icon is how this application shows a router, as a session
 * group's is, so it is kept with the application on this machine and is no part of the router's file.
 */
export interface IModelRouterIconService {
	readonly _serviceBrand: undefined;

	/** Fires when a router's icon changes, in this window or another. */
	readonly onDidChange: Event<void>;

	/** The name of the icon of the router that chats know by `router`, when the user gave it one. */
	getIcon(router: string): string | undefined;

	/** Gives the router an icon, or the one routers have with `undefined`. */
	setIcon(router: string, icon: string | undefined): void;
}

class ModelRouterIconService extends Disposable implements IModelRouterIconService {
	declare readonly _serviceBrand: undefined;

	/** Each router's icon has a key of its own, so that windows changing the icons of two routers do not undo each other. */
	private static readonly STORAGE_KEY_PREFIX = 'chat.modelRouterIcon.';

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;

	constructor(@IStorageService private readonly storageService: IStorageService) {
		super();
		this._register(this.storageService.onDidChangeValue(StorageScope.APPLICATION, undefined, this._store)(e => {
			if (e.key.startsWith(ModelRouterIconService.STORAGE_KEY_PREFIX)) {
				this._onDidChange.fire();
			}
		}));
	}

	getIcon(router: string): string | undefined {
		return this.storageService.get(`${ModelRouterIconService.STORAGE_KEY_PREFIX}${router}`, StorageScope.APPLICATION) || undefined;
	}

	setIcon(router: string, icon: string | undefined): void {
		const key = `${ModelRouterIconService.STORAGE_KEY_PREFIX}${router}`;
		if (icon) {
			this.storageService.store(key, icon, StorageScope.APPLICATION, StorageTarget.MACHINE);
		} else {
			this.storageService.remove(key, StorageScope.APPLICATION);
		}
	}
}

registerSingleton(IModelRouterIconService, ModelRouterIconService, InstantiationType.Delayed);
