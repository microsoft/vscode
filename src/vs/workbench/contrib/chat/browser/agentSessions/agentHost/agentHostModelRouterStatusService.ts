/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../../../base/common/event.js';
import { Disposable } from '../../../../../../base/common/lifecycle.js';
import { isEqual } from '../../../../../../base/common/resources.js';
import { URI } from '../../../../../../base/common/uri.js';
import { InstantiationType, registerSingleton } from '../../../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../../../platform/instantiation/common/instantiation.js';

/** Starts the registration ID of a model router that a window registers with agent hosts. */
const MODEL_ROUTER_MODEL_SOURCE_ID_PREFIX = 'vscode.model-router/';

/** The ID a window registers the router `name` under, with the agent `provider` of a host. Every window and device of the user registers it under the same one. */
export function getModelRouterModelSourceId(provider: string, name: string): string {
	return `${MODEL_ROUTER_MODEL_SOURCE_ID_PREFIX}${encodeURIComponent(provider)}/${encodeURIComponent(name)}`;
}

/** The name of the router in an ID of {@link getModelRouterModelSourceId}, or `undefined` for any other ID. */
export function getModelRouterName(modelSourceId: string): string | undefined {
	if (!modelSourceId.startsWith(MODEL_ROUTER_MODEL_SOURCE_ID_PREFIX)) {
		return undefined;
	}
	const segments = modelSourceId.slice(MODEL_ROUTER_MODEL_SOURCE_ID_PREFIX.length).split('/');
	if (segments.length !== 2 || segments.some(segment => !segment)) {
		return undefined;
	}
	try {
		return decodeURIComponent(segments[1]);
	} catch {
		return undefined;
	}
}

export const IAgentHostModelRouterStatusService = createDecorator<IAgentHostModelRouterStatusService>('agentHostModelRouterStatusService');

/**
 * Which agent hosts this window registers the model routers in the user's folders with, and the files
 * of those routers, so a chat on such a host offers to write a router and to change the ones it lists.
 */
export interface IAgentHostModelRouterStatusService {
	readonly _serviceBrand: undefined;
	readonly onDidChange: Event<void>;
	/**
	 * Whether this window registers the routers in the user's folders with the agent host with the connection
	 * authority: a router the user writes or changes on this machine is offered in that host's chats.
	 */
	registersWith(authority: string): boolean;
	/**
	 * The file in the user's folders of the router that a window registers as the model source with this ID.
	 * `undefined` for any other model source, and for a router another device registered that this machine has no file of.
	 */
	getFile(modelSourceId: string): URI | undefined;
	/** Whether `file` is the file of a router in the user's folders on this machine. */
	hasFile(file: URI): boolean;
	/** @param files The file of each router in the user's folders, by the router's name. */
	setRegistered(authorities: ReadonlySet<string>, files: ReadonlyMap<string, URI>): void;
}

export class AgentHostModelRouterStatusService extends Disposable implements IAgentHostModelRouterStatusService {
	declare readonly _serviceBrand: undefined;

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;
	private _authorities: ReadonlySet<string> = new Set();
	private _files: ReadonlyMap<string, URI> = new Map();

	registersWith(authority: string): boolean {
		return this._authorities.has(authority);
	}

	getFile(modelSourceId: string): URI | undefined {
		const name = getModelRouterName(modelSourceId);
		return name !== undefined ? this._files.get(name) : undefined;
	}

	hasFile(file: URI): boolean {
		return [...this._files.values()].some(candidate => isEqual(candidate, file));
	}

	setRegistered(authorities: ReadonlySet<string>, files: ReadonlyMap<string, URI>): void {
		const sameAuthorities = authorities.size === this._authorities.size && [...authorities].every(authority => this._authorities.has(authority));
		const sameFiles = files.size === this._files.size && [...files].every(([name, file]) => isEqual(this._files.get(name), file));
		if (!sameAuthorities || !sameFiles) {
			this._authorities = authorities;
			this._files = files;
			this._onDidChange.fire();
		}
	}
}

// Registered here rather than with the registrar, so the model picker can read it wherever it runs.
registerSingleton(IAgentHostModelRouterStatusService, AgentHostModelRouterStatusService, InstantiationType.Delayed);
