/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';

export const IVirtualWorkspaceConnectionStatusService = createDecorator<IVirtualWorkspaceConnectionStatusService>('virtualWorkspaceConnectionStatusService');

/**
 * The connection state of a virtual workspace whose file system is served by a
 * connection that can be established, lost or reconnected while the window is open.
 */
export interface IVirtualWorkspaceConnectionStatus {
	readonly state: 'connecting' | 'connected' | 'reconnecting' | 'disconnected';
	/** Whether the connection only allows reading the workspace. */
	readonly readOnly?: boolean;
}

export interface IVirtualWorkspaceConnectionStatusChangeEvent {
	readonly scheme: string;
	readonly authority: string;
}

/**
 * Lets the owner of a virtual file system connection publish its state, so that
 * generic UI such as the remote indicator can show it without knowing the owner.
 */
export interface IVirtualWorkspaceConnectionStatusService {
	readonly _serviceBrand: undefined;

	readonly onDidChangeStatus: Event<IVirtualWorkspaceConnectionStatusChangeEvent>;

	getStatus(scheme: string, authority: string): IVirtualWorkspaceConnectionStatus | undefined;

	/**
	 * Publishes the status of the connection that serves `scheme://authority`.
	 * Pass `undefined` to remove it when the owner stops tracking the connection.
	 */
	setStatus(scheme: string, authority: string, status: IVirtualWorkspaceConnectionStatus | undefined): void;
}

export class VirtualWorkspaceConnectionStatusService extends Disposable implements IVirtualWorkspaceConnectionStatusService {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChangeStatus = this._register(new Emitter<IVirtualWorkspaceConnectionStatusChangeEvent>());
	readonly onDidChangeStatus = this._onDidChangeStatus.event;

	private readonly _statuses = new Map<string, IVirtualWorkspaceConnectionStatus>();

	getStatus(scheme: string, authority: string): IVirtualWorkspaceConnectionStatus | undefined {
		return this._statuses.get(statusKey(scheme, authority));
	}

	setStatus(scheme: string, authority: string, status: IVirtualWorkspaceConnectionStatus | undefined): void {
		const key = statusKey(scheme, authority);
		const previous = this._statuses.get(key);
		if (previous?.state === status?.state && !!previous?.readOnly === !!status?.readOnly) {
			return;
		}
		if (status) {
			this._statuses.set(key, status);
		} else {
			this._statuses.delete(key);
		}
		this._onDidChangeStatus.fire({ scheme, authority });
	}
}

function statusKey(scheme: string, authority: string): string {
	return `${scheme}://${authority.toLowerCase()}`;
}

registerSingleton(IVirtualWorkspaceConnectionStatusService, VirtualWorkspaceConnectionStatusService, InstantiationType.Delayed);
