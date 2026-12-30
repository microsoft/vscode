/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { WebContents } from 'electron';
import { validatedIpcMain } from './ipcMain.js';
import { VSBuffer } from '../../../common/buffer.js';
import { Emitter, Event } from '../../../common/event.js';
import { combinedDisposable, DisposableMap, toDisposable } from '../../../common/lifecycle.js';
import { ClientConnectionEvent, IPCServer } from '../common/ipc.js';
import { Protocol as ElectronProtocol } from '../common/ipc.electron.js';

interface IIPCEvent {
	event: { sender: WebContents };
	message: Buffer | null;
}

function createScopedOnMessageEvent(messageSource: Event.NodeEventEmitter, senderId: number, eventName: string): Event<VSBuffer | null> {
	const onMessage = Event.fromNodeEventEmitter<IIPCEvent>(messageSource, eventName, (event, message) => ({ event, message }));
	const onMessageFromSender = Event.filter(onMessage, ({ event }) => event.sender.id === senderId);

	return Event.map(onMessageFromSender, ({ message }) => message ? VSBuffer.wrap(message) : message);
}

/**
 * An implementation of `IPCServer` on top of Electron `ipcMain` API.
 */
export class Server extends IPCServer {

	private readonly clients: DisposableMap<number>;

	constructor(messageSource: Event.NodeEventEmitter = validatedIpcMain) {
		const clients = new DisposableMap<number>();
		const onHello = Event.fromNodeEventEmitter<WebContents>(messageSource, 'vscode:hello', ({ sender }) => sender);

		super(Event.map<WebContents, ClientConnectionEvent>(onHello, webContents => {
			const id = webContents.id;
			const disconnected = new Emitter<void>();
			const onDisconnect = Event.any(
				createScopedOnMessageEvent(messageSource, id, 'vscode:disconnect'),
				Event.fromNodeEventEmitter(webContents, 'did-navigate'),
				Event.fromNodeEventEmitter(webContents, 'render-process-gone'),
				Event.fromNodeEventEmitter(webContents, 'destroyed')
			);
			// A new hello replaces the old connection even when its renderer could not send a disconnect.
			clients.set(id, combinedDisposable(
				onDisconnect(() => clients.deleteAndDispose(id)),
				toDisposable(() => disconnected.fire()),
				disconnected
			));

			const onMessage = createScopedOnMessageEvent(messageSource, id, 'vscode:message') as Event<VSBuffer>;
			const protocol = new ElectronProtocol(webContents, onMessage);

			return { protocol, onDidClientDisconnect: disconnected.event };
		}));
		this.clients = clients;
	}

	override dispose(): void {
		this.clients.dispose();
		super.dispose();
	}
}
