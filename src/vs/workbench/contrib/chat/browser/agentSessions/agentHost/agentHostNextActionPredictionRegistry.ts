/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { WeakCachedFunction } from '../../../../../../base/common/cache.js';
import { Emitter, type Event } from '../../../../../../base/common/event.js';
import { Disposable, toDisposable, type IDisposable } from '../../../../../../base/common/lifecycle.js';
import { ResourceMap } from '../../../../../../base/common/map.js';
import type { URI } from '../../../../../../base/common/uri.js';
import type { IAgentConnection } from '../../../../../../platform/agentHost/common/agentService.js';
import type { INextActionSuggestionTake } from '../../../../../../platform/agentHost/common/meta/agentNextActionPredictionMeta.js';
import { InstantiationType, registerSingleton } from '../../../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../../../platform/instantiation/common/instantiation.js';

export interface IAgentHostNextActionPredictionBinding {
	readonly resource: URI;
	readonly chat: string;
	readonly connection: IAgentConnection;
}

export const IAgentHostNextActionPredictionRegistry = createDecorator<IAgentHostNextActionPredictionRegistry>('agentHostNextActionPredictionRegistry');

/** Which agent host chat each chat session shows, whether its host takes this window's data, and who attributes its sends. */
export interface IAgentHostNextActionPredictionRegistry {
	readonly _serviceBrand: undefined;
	readonly onDidBind: Event<IAgentHostNextActionPredictionBinding>;
	readonly onDidUnbind: Event<IAgentHostNextActionPredictionBinding>;
	readonly onDidChangeServed: Event<URI>;
	/** Host-advertised chat URIs are opaque and unique only within their connection. */
	chatKey(connection: IAgentConnection, chat: string): string;
	/** Shows `chat` in `resource`; disposing the result releases the binding unless another has replaced it since. */
	bind(resource: URI, chat: string, connection: IAgentConnection): IDisposable;
	forResource(resource: URI): IAgentHostNextActionPredictionBinding | undefined;
	/** Every chat bound to a resource. */
	bindings(): Iterable<IAgentHostNextActionPredictionBinding>;
	forChat(connection: IAgentConnection, chat: string): IAgentHostNextActionPredictionBinding | undefined;
	isServed(resource: URI, connection: IAgentConnection): boolean;
	setServed(resource: URI, connection: IAgentConnection, chat: string, served: boolean): void;
	registerAttribution(attribution: (resource: URI, text: string) => INextActionSuggestionTake | undefined): IDisposable;
	attributionFor(connection: IAgentConnection, resource: URI, text: string): INextActionSuggestionTake | undefined;
}

export class AgentHostNextActionPredictionRegistry extends Disposable implements IAgentHostNextActionPredictionRegistry {
	declare readonly _serviceBrand: undefined;

	private nextConnectionId = 0;
	private readonly connectionIds = new WeakCachedFunction<IAgentConnection, number>(() => ++this.nextConnectionId);
	private readonly byResource = new ResourceMap<IAgentHostNextActionPredictionBinding>();
	private readonly byChat = new Map<string, IAgentHostNextActionPredictionBinding>();
	private readonly served = new ResourceMap<IAgentHostNextActionPredictionBinding>();
	private attribution: ((resource: URI, text: string) => INextActionSuggestionTake | undefined) | undefined;

	private readonly _onDidBind = this._register(new Emitter<IAgentHostNextActionPredictionBinding>());
	readonly onDidBind = this._onDidBind.event;
	private readonly _onDidUnbind = this._register(new Emitter<IAgentHostNextActionPredictionBinding>());
	readonly onDidUnbind = this._onDidUnbind.event;
	private readonly _onDidChangeServed = this._register(new Emitter<URI>());
	readonly onDidChangeServed = this._onDidChangeServed.event;

	chatKey(connection: IAgentConnection, chat: string): string {
		return JSON.stringify([this.connectionIds.get(connection), chat]);
	}

	bind(resource: URI, chat: string, connection: IAgentConnection): IDisposable {
		const current = this.byResource.get(resource);
		if (current?.chat === chat && current.connection === connection) {
			return this.release(current);
		}
		if (current) {
			this.unbind(current);
		}
		const key = this.chatKey(connection, chat);
		const previous = this.byChat.get(key);
		if (previous) {
			this.unbind(previous);
		}
		if (this.served.delete(resource)) {
			this._onDidChangeServed.fire(resource);
		}
		const binding = { resource, chat, connection };
		this.byResource.set(resource, binding);
		this.byChat.set(key, binding);
		this._onDidBind.fire(binding);
		return this.release(binding);
	}

	private release(binding: IAgentHostNextActionPredictionBinding): IDisposable {
		return toDisposable(() => {
			if (this.byResource.get(binding.resource) === binding) {
				this.unbind(binding);
			}
		});
	}

	private unbind(binding: IAgentHostNextActionPredictionBinding): void {
		this.byResource.delete(binding.resource);
		this.byChat.delete(this.chatKey(binding.connection, binding.chat));
		this.setServed(binding.resource, binding.connection, binding.chat, false);
		this._onDidUnbind.fire(binding);
	}

	forResource(resource: URI): IAgentHostNextActionPredictionBinding | undefined {
		return this.byResource.get(resource);
	}

	forChat(connection: IAgentConnection, chat: string): IAgentHostNextActionPredictionBinding | undefined {
		return this.byChat.get(this.chatKey(connection, chat));
	}

	bindings(): Iterable<IAgentHostNextActionPredictionBinding> {
		return this.byChat.values();
	}

	isServed(resource: URI, connection: IAgentConnection): boolean {
		return this.served.get(resource)?.connection === connection;
	}

	setServed(resource: URI, connection: IAgentConnection, chat: string, served: boolean): void {
		const current = this.served.get(resource);
		if (served === (current?.connection === connection && current.chat === chat)) {
			return;
		}
		if (served) {
			this.served.set(resource, { resource, connection, chat });
		} else {
			this.served.delete(resource);
		}
		this._onDidChangeServed.fire(resource);
	}

	registerAttribution(attribution: (resource: URI, text: string) => INextActionSuggestionTake | undefined): IDisposable {
		this.attribution = attribution;
		return toDisposable(() => {
			if (this.attribution === attribution) {
				this.attribution = undefined;
			}
		});
	}

	attributionFor(connection: IAgentConnection, resource: URI, text: string): INextActionSuggestionTake | undefined {
		return this.byResource.get(resource)?.connection === connection ? this.attribution?.(resource, text) : undefined;
	}
}

registerSingleton(IAgentHostNextActionPredictionRegistry, AgentHostNextActionPredictionRegistry, InstantiationType.Delayed);
