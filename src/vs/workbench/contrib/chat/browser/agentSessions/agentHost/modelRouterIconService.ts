/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../../../base/common/event.js';
import { Disposable } from '../../../../../../base/common/lifecycle.js';
import { isObject } from '../../../../../../base/common/types.js';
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

	private static readonly STORAGE_KEY = 'chat.modelRouterIcons';

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;

	private icons: Map<string, string>;

	constructor(@IStorageService private readonly storageService: IStorageService) {
		super();
		this.icons = this.read();
		this._register(this.storageService.onDidChangeValue(StorageScope.APPLICATION, ModelRouterIconService.STORAGE_KEY, this._store)(() => {
			this.icons = this.read();
			this._onDidChange.fire();
		}));
	}

	getIcon(router: string): string | undefined {
		return this.icons.get(router);
	}

	setIcon(router: string, icon: string | undefined): void {
		if (this.icons.get(router) === icon) {
			return;
		}
		const icons = new Map(this.icons);
		if (icon) {
			icons.set(router, icon);
		} else {
			icons.delete(router);
		}
		if (icons.size) {
			this.storageService.store(ModelRouterIconService.STORAGE_KEY, JSON.stringify(Object.fromEntries(icons)), StorageScope.APPLICATION, StorageTarget.MACHINE);
		} else {
			this.storageService.remove(ModelRouterIconService.STORAGE_KEY, StorageScope.APPLICATION);
		}
	}

	private read(): Map<string, string> {
		const stored = this.storageService.getObject(ModelRouterIconService.STORAGE_KEY, StorageScope.APPLICATION);
		return new Map(isObject(stored) ? Object.entries(stored).filter((entry): entry is [string, string] => typeof entry[1] === 'string') : []);
	}
}

registerSingleton(IModelRouterIconService, ModelRouterIconService, InstantiationType.Delayed);
