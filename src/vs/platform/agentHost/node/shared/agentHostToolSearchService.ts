/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createHash } from 'crypto';
import { disposableTimeout, raceCancellationError } from '../../../../base/common/async.js';
import { decodeBase64, encodeBase64, VSBuffer } from '../../../../base/common/buffer.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { CancellationError } from '../../../../base/common/errors.js';
import { Disposable, DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { LRUCache } from '../../../../base/common/map.js';
import { createDecorator } from '../../../instantiation/common/instantiation.js';
import { ILogService } from '../../../log/common/log.js';
import type { IToolSearchCandidate } from '../../common/meta/agentToolCallMeta.js';
import { IAgentHostStorageService } from '../agentHostStorageService.js';
import { COPILOT_EMBEDDINGS_MAX_INPUTS, COPILOT_EMBEDDINGS_MODEL, ICopilotApiService } from './copilotApiService.js';

const MAX_RESULTS = 5;
/** How long a search waits for embeddings before it matches names and keywords instead. */
const SEARCH_TIMEOUT_MS = 10_000;
const TOOL_EMBEDDINGS_TIMEOUT_MS = 30_000;
const STORAGE_KEY = 'toolSearchEmbeddings';
const MAX_CACHED_TOOLS = 1000;
/** Words that say nothing about which tool a query needs, but are rare enough in a short tool list to outrank the ones that do. */
const QUERY_FILLER_WORDS: ReadonlySet<string> = new Set(['an', 'and', 'for', 'from', 'in', 'of', 'on', 'or', 'that', 'the', 'to', 'tool', 'tools', 'with']);

/** How a tool search matched: by meaning, by a tool named in the query, by shared words, or not at all. */
export type ToolSearchStrategy = 'embeddings' | 'name' | 'keywords' | 'none';

export interface IAgentHostToolSearchResult {
	readonly toolNames: readonly string[];
	readonly strategy: ToolSearchStrategy;
}

export const IAgentHostToolSearchService = createDecorator<IAgentHostToolSearchService>('agentHostToolSearchService');

export interface IAgentHostToolSearchService {
	readonly _serviceBrand: undefined;

	/**
	 * Ranks `candidates` against `query`, best match first. Without a usable `githubToken` or when embeddings
	 * fail, it matches tool names and then keywords instead.
	 */
	search(query: string, candidates: readonly IToolSearchCandidate[], githubToken: string | undefined, token: CancellationToken): Promise<IAgentHostToolSearchResult>;
}

interface IStoredToolEmbeddings {
	readonly model: string;
	/** Tool hash and base64 packed vector, least recently used first. */
	readonly entries: readonly (readonly [string, string])[];
}

interface IKeyedTool {
	readonly key: string;
	readonly candidate: IToolSearchCandidate;
}

export class AgentHostToolSearchService extends Disposable implements IAgentHostToolSearchService {

	declare readonly _serviceBrand: undefined;

	private _toolEmbeddings: LRUCache<string, Uint8Array> | undefined;
	private readonly _pendingToolEmbeddings = new Map<string, Promise<Uint8Array>>();
	private readonly _lifetime = new CancellationTokenSource();

	constructor(
		@ICopilotApiService private readonly _copilotApiService: ICopilotApiService,
		@IAgentHostStorageService private readonly _storageService: IAgentHostStorageService,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
		this._register(toDisposable(() => this._lifetime.dispose(true)));
	}

	async search(query: string, candidates: readonly IToolSearchCandidate[], githubToken: string | undefined, token: CancellationToken): Promise<IAgentHostToolSearchResult> {
		if (githubToken && candidates.length > 0) {
			try {
				const toolNames = await this._searchByEmbeddings(query, candidates, githubToken, token);
				if (toolNames.length > 0) {
					return { toolNames, strategy: 'embeddings' };
				}
			} catch (error) {
				if (token.isCancellationRequested) {
					throw new CancellationError();
				}
				this._logService.warn('[AgentHostToolSearch] Embeddings are unavailable; matching names and keywords instead', error);
			}
		}
		const named = findNamedTools(query, candidates);
		if (named.length > 0) {
			return { toolNames: named, strategy: 'name' };
		}
		const toolNames = searchByKeywords(query, candidates);
		return { toolNames, strategy: toolNames.length > 0 ? 'keywords' : 'none' };
	}

	private async _searchByEmbeddings(query: string, candidates: readonly IToolSearchCandidate[], githubToken: string, token: CancellationToken): Promise<string[]> {
		const requestStore = new DisposableStore();
		const source = requestStore.add(new CancellationTokenSource(token));
		try {
			requestStore.add(disposableTimeout(() => source.cancel(), SEARCH_TIMEOUT_MS));
			const signal = CancellationToken.toAbortSignal(source.token, requestStore);
			// The API service shares endpoint discovery between callers and does not abort it, so stop waiting here too.
			const [[queryVector], toolVectors] = await raceCancellationError(Promise.all([
				this._copilotApiService.embeddings(githubToken, [query], 'query', { signal }),
				this._getToolEmbeddings(candidates, githubToken),
			]), source.token);
			return candidates
				.map((candidate, index) => ({ name: candidate.name, score: similarity(queryVector, toolVectors[index]) }))
				.filter(({ score }) => score > 0)
				.sort((a, b) => b.score - a.score)
				.slice(0, MAX_RESULTS)
				.map(({ name }) => name);
		} finally {
			source.cancel();
			requestStore.dispose();
		}
	}

	private _getToolEmbeddings(candidates: readonly IToolSearchCandidate[], githubToken: string): Promise<readonly Uint8Array[]> {
		const cache = this._toolEmbeddings ??= this._loadToolEmbeddings();
		const tools = candidates.map(candidate => ({
			candidate,
			key: createHash('sha1').update(candidate.name).update('\0').update(candidate.description).digest('hex'),
		}));
		const vectors = new Map(tools.map(({ key }) => [key, cache.get(key)]));
		const missing = tools.filter(({ key }) => !vectors.get(key) && !this._pendingToolEmbeddings.has(key));
		for (let start = 0; start < missing.length; start += COPILOT_EMBEDDINGS_MAX_INPUTS) {
			this._startEmbeddingTools(missing.slice(start, start + COPILOT_EMBEDDINGS_MAX_INPUTS), githubToken, cache);
		}
		return Promise.all(tools.map(({ key }) => vectors.get(key) ?? this._pendingToolEmbeddings.get(key)!));
	}

	/**
	 * Tool vectors are shared by every search, so a batch belongs to this service rather than to the search that
	 * needed it first: it still fills the cache when that search times out or is cancelled.
	 */
	private _startEmbeddingTools(tools: readonly IKeyedTool[], githubToken: string, cache: LRUCache<string, Uint8Array>): void {
		const request = this._embedTools(tools, githubToken, cache);
		tools.forEach(({ key }, index) => this._pendingToolEmbeddings.set(key, request.then(vectors => vectors[index])));
		const settled = () => tools.forEach(({ key }) => this._pendingToolEmbeddings.delete(key));
		request.then(settled, settled);
	}

	private async _embedTools(tools: readonly IKeyedTool[], githubToken: string, cache: LRUCache<string, Uint8Array>): Promise<readonly Uint8Array[]> {
		const requestStore = this._register(new DisposableStore());
		const source = requestStore.add(new CancellationTokenSource(this._lifetime.token));
		try {
			requestStore.add(disposableTimeout(() => source.cancel(), TOOL_EMBEDDINGS_TIMEOUT_MS));
			const signal = CancellationToken.toAbortSignal(source.token, requestStore);
			const inputs = tools.map(({ candidate }) => `${candidate.name}\n\n${candidate.description}`);
			const vectors = (await raceCancellationError(this._copilotApiService.embeddings(githubToken, inputs, 'document', { signal }), source.token)).map(packVector);
			tools.forEach(({ key }, index) => cache.set(key, vectors[index]));
			this._storeToolEmbeddings(cache);
			return vectors;
		} finally {
			this._store.delete(requestStore);
		}
	}

	private _loadToolEmbeddings(): LRUCache<string, Uint8Array> {
		const cache = new LRUCache<string, Uint8Array>(MAX_CACHED_TOOLS);
		const stored = this._storageService.get<unknown>(STORAGE_KEY);
		if (isStoredToolEmbeddings(stored) && stored.model === COPILOT_EMBEDDINGS_MODEL) {
			for (const [key, vector] of stored.entries) {
				cache.set(key, decodeBase64(vector).buffer);
			}
		}
		return cache;
	}

	private _storeToolEmbeddings(cache: LRUCache<string, Uint8Array>): void {
		try {
			this._storageService.set<IStoredToolEmbeddings>(STORAGE_KEY, {
				model: COPILOT_EMBEDDINGS_MODEL,
				entries: Array.from(cache.entries(), ([key, vector]): [string, string] => [key, encodeBase64(VSBuffer.wrap(vector))]),
			});
		} catch (error) {
			this._logService.warn('[AgentHostToolSearch] Failed to persist tool embeddings', error);
		}
	}
}

function isStoredToolEmbeddings(value: unknown): value is IStoredToolEmbeddings {
	if (!value || typeof value !== 'object') {
		return false;
	}
	const candidate = value as Partial<IStoredToolEmbeddings>;
	return typeof candidate.model === 'string' && Array.isArray(candidate.entries)
		&& candidate.entries.every(entry => Array.isArray(entry) && typeof entry[0] === 'string' && typeof entry[1] === 'string');
}

/** Packs a document vector to its signs, one bit per dimension: the model only returns binary document vectors. */
function packVector(vector: readonly number[]): Uint8Array {
	const packed = new Uint8Array(Math.ceil(vector.length / 8));
	vector.forEach((value, index) => {
		if (value >= 0) {
			packed[index >> 3] |= 1 << (index & 7);
		}
	});
	return packed;
}

function similarity(query: readonly number[], packedTool: Uint8Array): number {
	if (packedTool.length !== Math.ceil(query.length / 8)) {
		throw new Error(`Embedding sizes differ: query=${query.length}, tool=${packedTool.length * 8}`);
	}
	return query.reduce((sum, value, index) => sum + (packedTool[index >> 3] & (1 << (index & 7)) ? value : -value), 0);
}

/** Returns every tool the query names. This is not limited to `MAX_RESULTS`: dropping a tool that was asked for by name only causes another search. */
function findNamedTools(query: string, candidates: readonly IToolSearchCandidate[]): string[] {
	const namesByLowerCase = new Map(candidates.map(({ name }) => [name.toLowerCase(), name]));
	const toolNames = new Set<string>();
	for (const word of query.split(/[^\w.\-/]+/)) {
		const name = namesByLowerCase.get(word.replace(/^[.\-/]+|[.\-/]+$/g, '').toLowerCase());
		if (name) {
			toolNames.add(name);
		}
	}
	return [...toolNames];
}

/**
 * Ranks by shared words with BM25. Unlike plain TF-IDF it accounts for length, because tool descriptions range from a
 * few words to several paragraphs. Names count twice, since they are the most specific words a tool has.
 */
function searchByKeywords(query: string, candidates: readonly IToolSearchCandidate[]): string[] {
	const frequencySaturation = 1.2;
	const lengthWeight = 0.75;
	const tools = candidates.map(({ name, description }) => {
		const nameWords = toWords(name);
		const words = [...nameWords, ...nameWords, ...toWords(description)];
		const counts = new Map<string, number>();
		for (const word of words) {
			counts.set(word, (counts.get(word) ?? 0) + 1);
		}
		return { name, counts, length: words.length };
	});
	const averageLength = tools.reduce((sum, tool) => sum + tool.length, 0) / tools.length;
	const scores = new Map<string, number>();
	for (const word of new Set(toWords(query).filter(word => !QUERY_FILLER_WORDS.has(word)))) {
		const matches = tools.filter(tool => tool.counts.has(word));
		const rarity = Math.log(1 + (tools.length - matches.length + 0.5) / (matches.length + 0.5));
		for (const { name, counts, length } of matches) {
			const count = counts.get(word)!;
			const score = rarity * count * (frequencySaturation + 1) / (count + frequencySaturation * (1 - lengthWeight + lengthWeight * length / averageLength));
			scores.set(name, (scores.get(name) ?? 0) + score);
		}
	}
	return [...scores].sort(([, a], [, b]) => b - a).slice(0, MAX_RESULTS).map(([name]) => name);
}

/** Splits text into lower case words, plus the parts of `camelCase` ones, so `GitHub` matches both `github` and `hub`. */
function toWords(text: string): readonly string[] {
	return (text.match(/[\p{Letter}\d]{2,}/gu) ?? []).flatMap(word => {
		const parts = word.split(/(?<=[\p{Ll}\d])(?=\p{Lu})/u);
		return (parts.length > 1 ? [word, ...parts] : parts).map(part => part.toLowerCase());
	});
}
