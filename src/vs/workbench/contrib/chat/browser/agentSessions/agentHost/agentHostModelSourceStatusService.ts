/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../../../base/common/event.js';
import { Disposable } from '../../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../../nls.js';
import type { CustomEndpointBridgeReason } from '../../../../../../platform/agentHost/common/byokCustomEndpoint.js';
import { MAX_BYOK_ENDPOINTS_MODELS } from '../../../../../../platform/agentHost/common/byokModelSource.js';
import { InstantiationType, registerSingleton } from '../../../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../../../platform/instantiation/common/instantiation.js';

/**
 * Why an agent host doesn't have one of this window's BYOK models. Only these names are passed around, never
 * anything the user typed.
 */
export type ByokModelUnavailableReason =
	/**
	 * The model signs in with a Microsoft account at an endpoint that isn't public https, which remote hosts don't get.
	 * As a route, only remote hosts take the window's sources.
	 */
	| 'privateEndpoint'
	/**
	 * The host reported an error for the model's group, as a host that can't read its definition does. As a route,
	 * every host that got the group did.
	 */
	| 'hostDeclined'
	| CustomEndpointBridgeReason
	/** The model isn't in its group's `models`, or the group discovers its models at a `url`. */
	| 'notConfigured'
	/** An Azure endpoint without a key, which the runtime would authenticate with the machine's Azure identity. */
	| 'noCredential'
	/** The definition format can't carry the model. */
	| 'unsupported'
	/** Another model of its group has the same id. */
	| 'duplicate'
	/** Its group has more models than a definition holds. */
	| 'tooManyModels'
	/** Its group's API key is in the settings file, or only in the extension's storage, rather than in secret storage. */
	| 'apiKeyNotInSecretStorage'
	/** Its group signs in with a Microsoft account, and the Copilot extension hasn't signed in to Azure with one. */
	| 'microsoftAccountNotSignedIn'
	/** Its provider isn't one whose groups are registered with agent hosts, so only the window's BYOK bridge serves it. */
	| 'otherProvider';

/** Why an agent host doesn't have a BYOK model, as a clause that follows "Unavailable:". */
export function getByokModelUnavailableReasonLabel(reason: ByokModelUnavailableReason): string {
	switch (reason) {
		case 'privateEndpoint': return localize('byokModelUnavailable.privateEndpoint', "it signs in with a Microsoft account, which is only sent to public HTTPS endpoints");
		case 'hostDeclined': return localize('byokModelUnavailable.hostDeclined', "the agent host reported an error for its provider group");
		case 'apiType': return localize('byokModelUnavailable.apiType', "its apiType isn't supported");
		case 'streaming': return localize('byokModelUnavailable.streaming', "it turns off streaming");
		case 'modelOptions': return localize('byokModelUnavailable.modelOptions', "its modelOptions set temperature or top_p");
		case 'requestHeaders': return localize('byokModelUnavailable.requestHeaders', "its requestHeaders include a header the agent host can't send");
		case 'url': return localize('byokModelUnavailable.url', "its URL isn't a plain HTTP or HTTPS URL");
		case 'apiPath': return localize('byokModelUnavailable.apiPath', "the agent host would call a different path than its URL");
		case 'query': return localize('byokModelUnavailable.query', "its URL has query parameters the agent host would drop");
		case 'responsesReasoning': return localize('byokModelUnavailable.responsesReasoning', "it uses the Responses API without thinking turned on");
		case 'thinkingBudget': return localize('byokModelUnavailable.thinkingBudget', "the agent host can't set its thinking budget");
		case 'thinking': return localize('byokModelUnavailable.thinking', "the agent host can't apply its thinking settings");
		case 'reasoningEffortFormat': return localize('byokModelUnavailable.reasoningEffortFormat', "its reasoningEffortFormat isn't the one the agent host uses");
		case 'notConfigured': return localize('byokModelUnavailable.notConfigured', "it isn't listed in its provider group's models");
		case 'noCredential': return localize('byokModelUnavailable.noCredential', "its Azure provider group has no API key");
		case 'unsupported': return localize('byokModelUnavailable.unsupported', "its settings can't be sent to the agent host");
		case 'duplicate': return localize('byokModelUnavailable.duplicate', "another model in its provider group has the same ID");
		case 'tooManyModels': return localize('byokModelUnavailable.tooManyModels', "its provider group has more than {0} models", MAX_BYOK_ENDPOINTS_MODELS);
		case 'apiKeyNotInSecretStorage': return localize('byokModelUnavailable.apiKeyNotInSecretStorage', "its provider group's API key isn't in secret storage");
		case 'microsoftAccountNotSignedIn': return localize('byokModelUnavailable.microsoftAccountNotSignedIn', "no Microsoft account is signed in for its provider group");
		case 'otherProvider': return localize('byokModelUnavailable.otherProvider', "the agent host can't call models from its provider");
	}
}

export const IAgentHostModelSourceStatusService = createDecorator<IAgentHostModelSourceStatusService>('agentHostModelSourceStatusService');

/**
 * Which agent hosts serve BYOK models directly from this window's model sources,
 * so the window's BYOK bridge stops listing them, and a remote session doesn't
 * warn that they're missing; and why a remote host doesn't have the others.
 */
export interface IAgentHostModelSourceStatusService {
	readonly _serviceBrand: undefined;
	readonly onDidChange: Event<void>;
	/** The language model identifiers of the models the local agent host serves directly. */
	readonly locallyServedModels: ReadonlySet<string>;
	/** Whether the agent host with the connection authority serves this window's models directly, or is setting them up. */
	isServing(authority: string): boolean;
	/**
	 * Whether the agent host with the connection authority would serve this window's models directly, including
	 * models the user adds later: this window registers its model sources with the host, and an agent of the host
	 * reads them.
	 */
	canServe(authority: string): boolean;
	/**
	 * Why each of this window's BYOK models that the remote agent host with the connection authority doesn't have
	 * isn't available there, by language model identifier. Empty for a host that wouldn't serve this window's models
	 * (see {@link canServe}), and for the local host, whose missing models this window serves itself.
	 */
	getUnavailableModels(authority: string): ReadonlyMap<string, ByokModelUnavailableReason>;
	setServedModels(locallyServedModels: ReadonlySet<string>, servingAuthorities: ReadonlySet<string>, servableAuthorities: ReadonlySet<string>, unavailableModels?: ReadonlyMap<string, ReadonlyMap<string, ByokModelUnavailableReason>>): void;
}

export class AgentHostModelSourceStatusService extends Disposable implements IAgentHostModelSourceStatusService {
	declare readonly _serviceBrand: undefined;

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;
	private _locallyServedModels: ReadonlySet<string> = new Set();
	private _servingAuthorities: ReadonlySet<string> = new Set();
	private _servableAuthorities: ReadonlySet<string> = new Set();
	private _unavailableModels: ReadonlyMap<string, ReadonlyMap<string, ByokModelUnavailableReason>> = new Map();

	get locallyServedModels(): ReadonlySet<string> {
		return this._locallyServedModels;
	}

	getUnavailableModels(authority: string): ReadonlyMap<string, ByokModelUnavailableReason> {
		return this._unavailableModels.get(authority) ?? new Map();
	}

	isServing(authority: string): boolean {
		return this._servingAuthorities.has(authority);
	}

	canServe(authority: string): boolean {
		return this._servableAuthorities.has(authority);
	}

	setServedModels(locallyServedModels: ReadonlySet<string>, servingAuthorities: ReadonlySet<string>, servableAuthorities: ReadonlySet<string>, unavailableModels: ReadonlyMap<string, ReadonlyMap<string, ByokModelUnavailableReason>> = new Map()): void {
		if (!setEquals(locallyServedModels, this._locallyServedModels) || !setEquals(servingAuthorities, this._servingAuthorities) || !setEquals(servableAuthorities, this._servableAuthorities)
			|| !mapEquals(unavailableModels, this._unavailableModels, (a, b) => mapEquals(a, b, (x, y) => x === y))) {
			this._locallyServedModels = locallyServedModels;
			this._servingAuthorities = servingAuthorities;
			this._servableAuthorities = servableAuthorities;
			this._unavailableModels = unavailableModels;
			this._onDidChange.fire();
		}
	}
}

function setEquals(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
	return a.size === b.size && [...a].every(value => b.has(value));
}

function mapEquals<T>(a: ReadonlyMap<string, T>, b: ReadonlyMap<string, T>, valueEquals: (a: T, b: T) => boolean): boolean {
	return a.size === b.size && [...a].every(([key, value]) => b.has(key) && valueEquals(value, b.get(key)!));
}

// Registered here rather than with the registrar, so surfaces that offer to add models can read it wherever they run.
registerSingleton(IAgentHostModelSourceStatusService, AgentHostModelSourceStatusService, InstantiationType.Delayed);
