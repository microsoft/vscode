/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { net, protocol, WebContents } from 'electron';
import { Event } from '../../../base/common/event.js';
import { DisposableMap, DisposableStore, IDisposable, toDisposable } from '../../../base/common/lifecycle.js';
import { connectionTokenQueryName, Schemas } from '../../../base/common/network.js';
import { validatedIpcMain } from '../../../base/parts/ipc/electron-main/ipcMain.js';
import { ILogService } from '../../log/common/log.js';
import { REGISTER_REMOTE_RESOURCE_CHANNEL } from '../../remote/common/electronRemoteResources.js';

type RemoteResourceRequestHandler = (request: GlobalRequest) => Promise<GlobalResponse>;

function toHttpURL(resource: string): URL {
	if (!resource.startsWith(`${Schemas.vscodeRemoteResource}://`)) {
		throw new Error('Invalid remote resource scheme');
	}
	const url = new URL(`${Schemas.http}:${resource.substring(resource.indexOf(':') + 1)}`);
	if (url.username || url.password) {
		throw new Error('Remote resource credentials are not allowed');
	}
	return url;
}

/**
 * Only resolved remote resource endpoints may cross into the main process network stack.
 * Redirects must not allow an authorized endpoint to select another destination.
 */
function createRemoteResourceRequestHandler(logService: ILogService, isAllowed: (url: URL) => boolean): RemoteResourceRequestHandler {
	return async request => {
		try {
			const url = toHttpURL(request.url);
			if ((request.method !== 'GET' && request.method !== 'HEAD') || !isAllowed(url)) {
				throw new Error('Remote resource request is not authorized');
			}
			return await net.fetch(
				url.href,
				{
					method: request.method,
					headers: request.headers,
					redirect: 'error',
					bypassCustomProtocolHandlers: true
				}
			);
		} catch (error) {
			logService.warn('error loading remote resource', error);
			return Response.error();
		}
	};
}

/** Registers endpoints supplied by trusted workbench frames until they navigate or are destroyed. */
export function registerRemoteResourceProtocol(logService: ILogService): IDisposable {
	const store = new DisposableStore();
	const owners = store.add(new DisposableMap<WebContents, DisposableStore>());
	const connections = new Map<WebContents, Map<string, URL>>();

	validatedIpcMain.handle(REGISTER_REMOTE_RESOURCE_CHANNEL, async (event, authority: string, resource: string | undefined) => {
		const endpoint = resource === undefined ? undefined : toHttpURL(resource);
		let endpoints = connections.get(event.sender);
		if (!endpoints) {
			if (!endpoint) {
				return;
			}
			endpoints = new Map();
			connections.set(event.sender, endpoints);
			const owner = new DisposableStore();
			owners.set(event.sender, owner);
			const navigated = Event.filter(
				Event.fromNodeEventEmitter<Electron.Event<Electron.WebContentsDidStartNavigationEventParams>>(event.sender, 'did-start-navigation'),
				event => event.isMainFrame && !event.isSameDocument
			);
			owner.add(Event.once(Event.any(Event.fromNodeEventEmitter(event.sender, 'destroyed'), navigated))(() => {
				connections.delete(event.sender);
				owners.deleteAndDispose(event.sender);
			}));
		}
		if (endpoint) {
			endpoints.set(authority, endpoint);
		} else {
			endpoints.delete(authority);
		}
	});
	store.add(toDisposable(() => {
		validatedIpcMain.removeHandler(REGISTER_REMOTE_RESOURCE_CHANNEL);
		connections.clear();
	}));

	const handler = createRemoteResourceRequestHandler(logService, url => {
		if (url.searchParams.getAll('path').length !== 1 || url.searchParams.getAll(connectionTokenQueryName).length > 1) {
			return false;
		}
		for (const endpoints of connections.values()) {
			for (const endpoint of endpoints.values()) {
				if (url.origin === endpoint.origin && url.pathname === endpoint.pathname
					&& url.searchParams.get(connectionTokenQueryName) === endpoint.searchParams.get(connectionTokenQueryName)) {
					return true;
				}
			}
		}
		return false;
	});
	protocol.handle(Schemas.vscodeRemoteResource, handler);
	store.add(toDisposable(() => protocol.unhandle(Schemas.vscodeRemoteResource)));
	return store;
}
