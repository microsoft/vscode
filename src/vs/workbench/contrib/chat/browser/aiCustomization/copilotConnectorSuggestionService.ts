/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../../base/common/lifecycle.js';
import { LRUCache } from '../../../../../base/common/map.js';
import { URI } from '../../../../../base/common/uri.js';
import { createDecorator } from '../../../../../platform/instantiation/common/instantiation.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';

export const ICopilotConnectorSuggestionService = createDecorator<ICopilotConnectorSuggestionService>('copilotConnectorSuggestionService');

/**
 * Remembers which Copilot connectors the agent suggested in each conversation and which ones the user
 * asked never to be suggested again, so the agent does not keep offering the same connector.
 */
export interface ICopilotConnectorSuggestionService {
	readonly _serviceBrand: undefined;
	/** Whether the user chose Don't Suggest Again for the connector. */
	isDeclined(connectorName: string): boolean;
	decline(connectorName: string): void;
	/** Allows every connector the user declined to be suggested again. */
	resetDeclined(): void;
	/** Whether the connector was already suggested in the conversation, whatever the user chose. */
	wasSuggested(conversation: URI, connectorName: string): boolean;
	markSuggested(conversation: URI, connectorName: string): void;
}

const declinedStorageKey = 'chat.copilotConnectors.declinedSuggestions';
const maxTrackedConversations = 200;
const maxDeclined = 1000;

export class CopilotConnectorSuggestionService extends Disposable implements ICopilotConnectorSuggestionService {
	declare readonly _serviceBrand: undefined;

	private declined: ReadonlySet<string>;
	private readonly suggestedByConversation = new LRUCache<string, Set<string>>(maxTrackedConversations);

	constructor(@IStorageService private readonly storageService: IStorageService) {
		super();
		this.declined = this.readDeclined();
		this._register(this.storageService.onDidChangeValue(StorageScope.PROFILE, declinedStorageKey, this._store)(() => this.declined = this.readDeclined()));
	}

	isDeclined(connectorName: string): boolean {
		return this.declined.has(connectorName);
	}

	decline(connectorName: string): void {
		if (!this.declined.has(connectorName)) {
			this.writeDeclined(new Set([...this.declined, connectorName]));
		}
	}

	resetDeclined(): void {
		if (this.declined.size) {
			this.writeDeclined(new Set());
		}
	}

	wasSuggested(conversation: URI, connectorName: string): boolean {
		return this.suggestedByConversation.get(conversation.toString())?.has(connectorName) === true;
	}

	markSuggested(conversation: URI, connectorName: string): void {
		const key = conversation.toString();
		const suggested = this.suggestedByConversation.get(key) ?? new Set<string>();
		suggested.add(connectorName);
		this.suggestedByConversation.set(key, suggested);
	}

	private readDeclined(): ReadonlySet<string> {
		try {
			const value: unknown = JSON.parse(this.storageService.get(declinedStorageKey, StorageScope.PROFILE, '[]'));
			return new Set(Array.isArray(value) ? value.filter((name): name is string => typeof name === 'string').slice(-maxDeclined) : []);
		} catch {
			return new Set();
		}
	}

	private writeDeclined(declined: ReadonlySet<string>): void {
		this.declined = declined;
		if (declined.size) {
			this.storageService.store(declinedStorageKey, JSON.stringify([...declined].slice(-maxDeclined)), StorageScope.PROFILE, StorageTarget.USER);
		} else {
			this.storageService.remove(declinedStorageKey, StorageScope.PROFILE);
		}
	}
}
