/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter } from '../../../../../../base/common/event.js';
import { toDisposable, type IDisposable } from '../../../../../../base/common/lifecycle.js';
import { ResourceMap } from '../../../../../../base/common/map.js';
import type { URI } from '../../../../../../base/common/uri.js';
import { localize } from '../../../../../../nls.js';
import { RawContextKey } from '../../../../../../platform/contextkey/common/contextkey.js';
import type { AgentHostNextActionPredictionEditDecision } from '../../../../../../platform/agentHost/common/agentHostNextActionPrediction.js';
import type { IAgentConnection } from '../../../../../../platform/agentHost/common/agentService.js';

/** A chat-session resource the window shows, and the agent host chat behind it. */
export interface IAgentHostNextActionPredictionBinding {
	readonly resource: URI;
	/** The AHP chat URI. */
	readonly chat: string;
	readonly connection: IAgentConnection;
}

export type AgentHostNextActionPredictionSendKind = 'send' | 'steer' | 'queue';

/** Whether the runtime serves Next Action Prediction for a session this window knows: its commands show then. */
export const NextActionPredictionServedContext = new RawContextKey<boolean>('chatNextActionPredictionServed', false, localize('chatNextActionPredictionServed', "Whether the Copilot runtime serves Next Action Prediction for a session in this window."));

/**
 * What the agent host session handler and the Next Action Prediction feeder share, as a registry so neither depends
 * on the other's service: which agent host chat each chat-session resource shows (the handler knows), which chats the
 * runtime serves, and the suggestion a message being sent came from (the feeder knows).
 */
class AgentHostNextActionPredictionRegistry {
	private readonly byResource = new ResourceMap<IAgentHostNextActionPredictionBinding>();
	private readonly byChat = new Map<string, IAgentHostNextActionPredictionBinding>();
	private readonly served = new ResourceMap<true>();
	private attribution: ((resource: URI, text: string, kind: AgentHostNextActionPredictionSendKind) => string | undefined) | undefined;
	private editDecisions: ((resource: URI, uris: readonly URI[], decision: AgentHostNextActionPredictionEditDecision) => void) | undefined;

	private readonly _onDidBind = new Emitter<IAgentHostNextActionPredictionBinding>();
	readonly onDidBind = this._onDidBind.event;
	private readonly _onDidChangeServed = new Emitter<URI>();
	readonly onDidChangeServed = this._onDidChangeServed.event;

	bind(resource: URI, chat: string, connection: IAgentConnection): void {
		const current = this.byResource.get(resource);
		if (current?.chat === chat && current.connection === connection) {
			return;
		}
		const binding = { resource, chat, connection };
		this.byResource.set(resource, binding);
		this.byChat.set(chat, binding);
		this._onDidBind.fire(binding);
	}

	forResource(resource: URI): IAgentHostNextActionPredictionBinding | undefined {
		return this.byResource.get(resource);
	}

	forChat(chat: string): IAgentHostNextActionPredictionBinding | undefined {
		return this.byChat.get(chat);
	}

	/** Whether the runtime serves Next Action Prediction for the session, active or not (CLIENTS.md 6.10). */
	isServed(resource: URI): boolean {
		return this.served.has(resource);
	}

	/** A session the runtime serves that a chat here shows, if any. */
	anyServed(): IAgentHostNextActionPredictionBinding | undefined {
		for (const [resource] of this.served) {
			const binding = this.byResource.get(resource);
			if (binding) {
				return binding;
			}
		}
		return undefined;
	}

	setServed(resource: URI, served: boolean): void {
		if (served === this.served.has(resource)) {
			return;
		}
		if (served) {
			this.served.set(resource, true);
		} else {
			this.served.delete(resource);
		}
		this._onDidChangeServed.fire(resource);
	}

	registerAttribution(attribution: (resource: URI, text: string, kind: AgentHostNextActionPredictionSendKind) => string | undefined): IDisposable {
		this.attribution = attribution;
		return toDisposable(() => {
			if (this.attribution === attribution) {
				this.attribution = undefined;
			}
		});
	}

	registerEditDecisions(onDecision: (resource: URI, uris: readonly URI[], decision: AgentHostNextActionPredictionEditDecision) => void): IDisposable {
		this.editDecisions = onDecision;
		return toDisposable(() => {
			if (this.editDecisions === onDecision) {
				this.editDecisions = undefined;
			}
		});
	}

	/** The user kept, undid or modified the agent's edits of `uris` in the session (an `editDecision` fact, CLIENTS.md 3.12). */
	reportEditDecision(resource: URI, uris: readonly URI[], decision: AgentHostNextActionPredictionEditDecision): void {
		this.editDecisions?.(resource, uris, decision);
	}

	/** The suggestion a message the window sends to the session came from, by the take-and-still-starts-with rule (CLIENTS.md 3.9). */
	attributionFor(resource: URI, text: string, kind: AgentHostNextActionPredictionSendKind): string | undefined {
		return this.attribution?.(resource, text, kind);
	}
}

export const agentHostNextActionPredictionRegistry = new AgentHostNextActionPredictionRegistry();
