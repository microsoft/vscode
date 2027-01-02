/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { DeferredPromise, raceCancellation } from '../../../../base/common/async.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, IDisposable } from '../../../../base/common/lifecycle.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { AiSettingsSearchResult, AiSettingsSearchResultKind, IAiSettingsSearchProvider, IAiSettingsSearchService } from './aiSettingsSearch.js';

interface IAiSettingsSearch {
	readonly token: CancellationToken;
	readonly embeddingsResults: DeferredPromise<string[]>;
	readonly llmRankedResults: DeferredPromise<string[]>;
	llmRankedResultsRequested: boolean;
}

export class AiSettingsSearchService extends Disposable implements IAiSettingsSearchService {
	readonly _serviceBrand: undefined;
	private static readonly MAX_PICKS = 5;

	private _providers: IAiSettingsSearchProvider[] = [];
	private readonly _searches = new Map<string, IAiSettingsSearch>();

	private _onProviderRegistered: Emitter<void> = this._register(new Emitter<void>());
	readonly onProviderRegistered: Event<void> = this._onProviderRegistered.event;

	isEnabled(): boolean {
		return this._providers.length > 0;
	}

	registerSettingsSearchProvider(provider: IAiSettingsSearchProvider): IDisposable {
		this._providers.push(provider);
		this._onProviderRegistered.fire();
		return {
			dispose: () => {
				const index = this._providers.indexOf(provider);
				if (index !== -1) {
					this._providers.splice(index, 1);
				}
			}
		};
	}

	startSearch(query: string, token: CancellationToken): void {
		if (!this.isEnabled()) {
			throw new Error('No settings search providers registered');
		}

		// Forget cancelled searches and finished searches. The ranked results are requested
		// last, so a search is only finished when they were requested.
		for (const [otherQuery, search] of this._searches) {
			if (search.token.isCancellationRequested || (search.llmRankedResultsRequested && search.embeddingsResults.isSettled && search.llmRankedResults.isSettled)) {
				this._searches.delete(otherQuery);
			}
		}
		this._searches.set(query, { token, embeddingsResults: new DeferredPromise(), llmRankedResults: new DeferredPromise(), llmRankedResultsRequested: false });

		this._providers.forEach(provider => provider.searchSettings(query, { limit: AiSettingsSearchService.MAX_PICKS, embeddingsOnly: false }, token));
	}

	async getEmbeddingsResults(query: string, token: CancellationToken): Promise<string[] | null> {
		if (!this.isEnabled()) {
			throw new Error('No settings search providers registered');
		}

		const search = this._searches.get(query);
		if (!search) {
			return null;
		}

		const result = await raceCancellation(search.embeddingsResults.p, token);
		return result ?? null;
	}

	async getLLMRankedResults(query: string, token: CancellationToken): Promise<string[] | null> {
		if (!this.isEnabled()) {
			throw new Error('No settings search providers registered');
		}

		const search = this._searches.get(query);
		if (!search) {
			return null;
		}

		search.llmRankedResultsRequested = true;
		const result = await raceCancellation(search.llmRankedResults.p, token);
		return result ?? null;
	}

	handleSearchResult(result: AiSettingsSearchResult): void {
		if (!this.isEnabled()) {
			return;
		}

		const search = this._searches.get(result.query);
		if (result.kind === AiSettingsSearchResultKind.EMBEDDED) {
			search?.embeddingsResults.complete(result.settings);
		} else if (result.kind === AiSettingsSearchResultKind.LLM_RANKED) {
			search?.llmRankedResults.complete(result.settings);
		}
	}
}

registerSingleton(IAiSettingsSearchService, AiSettingsSearchService, InstantiationType.Delayed);
