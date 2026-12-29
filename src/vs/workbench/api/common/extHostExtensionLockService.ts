/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../base/common/event.js';
import { ExtensionIdentifier, ExtensionIdentifierMap } from '../../../platform/extensions/common/extensions.js';
import { MainContext, MainThreadExtensionServiceShape } from './extHost.protocol.js';
import { ExtensionLock, IExtHostExtensionLocks } from './extHostExtensionLock.js';
import { IHostUtils } from './extHostExtensionService.js';
import { IExtHostRpcService } from './extHostRpcService.js';

/**
 * The locks of the extensions in this extension host. It is separate from its interface because
 * it depends on {@link IHostUtils}, which is declared next to the extension service, and the
 * extension service depends on the interface.
 */
export class ExtHostExtensionLocks implements IExtHostExtensionLocks {

	declare readonly _serviceBrand: undefined;

	private readonly _proxy: MainThreadExtensionServiceShape;
	private readonly _locks = new ExtensionIdentifierMap<ExtensionLock>();
	private readonly _onDidLoseConnection: Event<void>;
	private _isClosed = false;

	constructor(
		@IExtHostRpcService extHostRpc: IExtHostRpcService,
		@IHostUtils hostUtils: IHostUtils,
	) {
		this._proxy = extHostRpc.getProxy(MainContext.MainThreadExtensionService);
		this._onDidLoseConnection = hostUtils.onDidLoseConnection ?? Event.None; // only a remote extension host has it
	}

	createLock(extensionId: ExtensionIdentifier): ExtensionLock {
		const lock = new ExtensionLock(extensionId, this._proxy, this._onDidLoseConnection);
		this._locks.set(extensionId, lock);
		if (this._isClosed) {
			void lock.close();
		}
		return lock;
	}

	close(extensionId: ExtensionIdentifier): Promise<void> {
		return this._locks.get(extensionId)?.close() ?? Promise.resolve();
	}

	async closeAll(): Promise<void> {
		this._isClosed = true;
		await Promise.all([...this._locks.values()].map(lock => lock.close()));
	}
}
