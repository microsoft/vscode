/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { WeakCachedFunction } from '../../../../../../base/common/cache.js';
import { Emitter } from '../../../../../../base/common/event.js';
import { toDisposable, type IDisposable } from '../../../../../../base/common/lifecycle.js';
import { ResourceMap } from '../../../../../../base/common/map.js';
import type { URI } from '../../../../../../base/common/uri.js';
import type { IAgentConnection } from '../../../../../../platform/agentHost/common/agentService.js';
import type { INextActionSuggestionTake } from '../../../../../../platform/agentHost/common/meta/agentNextActionPredictionMeta.js';

/** A chat-session resource the window shows, and the agent host chat behind it. */
export interface IAgentHostNextActionPredictionBinding {
	readonly resource: URI;
	/** The AHP chat URI. */
	readonly chat: string;
	readonly connection: IAgentConnection;
}

export type AgentHostNextActionPredictionSendKind = 'send' | 'steer' | 'queue';

let nextConnectionId = 0;
const connectionIds = new WeakCachedFunction<IAgentConnection, number>(() => ++nextConnectionId);

/** Host-advertised chat URIs are opaque and unique only within their connection. */
export function nextActionChatKey(connection: IAgentConnection, chat: string): string {
	return JSON.stringify([connectionIds.get(connection), chat]);
}

/**
 * What the agent host session handler and the Next Action Prediction feeder share, as a registry so neither depends
 * on the other's service: which agent host chat each chat-session resource shows (the handler knows), which chats the
 * runtime serves, and the suggestion a message being sent came from (the feeder knows).
 */
class AgentHostNextActionPredictionRegistry {
	private readonly byResource = new ResourceMap<IAgentHostNextActionPredictionBinding>();
	private readonly byChat = new Map<string, IAgentHostNextActionPredictionBinding>();
	private readonly served = new ResourceMap<IAgentHostNextActionPredictionBinding>();
	private attribution: ((resource: URI, text: string, kind: AgentHostNextActionPredictionSendKind) => INextActionSuggestionTake | undefined) | undefined;

	private readonly _onDidBind = new Emitter<IAgentHostNextActionPredictionBinding>();
	readonly onDidBind = this._onDidBind.event;
	private readonly _onDidUnbind = new Emitter<IAgentHostNextActionPredictionBinding>();
	readonly onDidUnbind = this._onDidUnbind.event;
	private readonly _onDidChangeServed = new Emitter<URI>();
	readonly onDidChangeServed = this._onDidChangeServed.event;

	/** Shows `chat` in `resource`; disposing the result releases the binding unless another has replaced it since. */
	bind(resource: URI, chat: string, connection: IAgentConnection): IDisposable {
		const current = this.byResource.get(resource);
		if (current?.chat === chat && current.connection === connection) {
			return this.release(current);
		}
		if (current) {
			this.unbind(current);
		}
		const key = nextActionChatKey(connection, chat);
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
		this.byChat.delete(nextActionChatKey(binding.connection, binding.chat));
		this.setServed(binding.resource, binding.connection, binding.chat, false);
		this._onDidUnbind.fire(binding);
	}

	forResource(resource: URI): IAgentHostNextActionPredictionBinding | undefined {
		return this.byResource.get(resource);
	}

	forChat(connection: IAgentConnection, chat: string): IAgentHostNextActionPredictionBinding | undefined {
		return this.byChat.get(nextActionChatKey(connection, chat));
	}

	/** Whether this window and the owning host both allow sharing client data for the session. */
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

	registerAttribution(attribution: (resource: URI, text: string, kind: AgentHostNextActionPredictionSendKind) => INextActionSuggestionTake | undefined): IDisposable {
		this.attribution = attribution;
		return toDisposable(() => {
			if (this.attribution === attribution) {
				this.attribution = undefined;
			}
		});
	}

	/** The take of the suggestion a message the window sends to the session came from (CLIENTS.md 3.9). */
	attributionFor(connection: IAgentConnection, resource: URI, text: string, kind: AgentHostNextActionPredictionSendKind): INextActionSuggestionTake | undefined {
		return this.byResource.get(resource)?.connection === connection ? this.attribution?.(resource, text, kind) : undefined;
	}
}

export const agentHostNextActionPredictionRegistry = new AgentHostNextActionPredictionRegistry();
