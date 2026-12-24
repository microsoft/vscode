/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import { GlobIncludeOptions } from '../../../util/common/glob';
import { FileChunk, FileChunkAndScore } from '../../chunking/common/chunk';

export enum RemoteCodeSearchIndexStatus {
	/** The repo index is built and ready to use */
	Ready = 'ready',

	/** The repo index is being built */
	BuildingIndex = 'building-index',

	/** The repo is not indexed but we can potentially index it */
	NotYetIndexed = 'not-yet-indexed',

	/** The repo is not indexed and we cannot trigger indexing */
	NotIndexable = 'not-indexable',
}

export type RemoteCodeSearchIndexState =
	| { readonly status: RemoteCodeSearchIndexStatus.Ready; readonly indexedCommit: string | undefined }
	| { readonly status: RemoteCodeSearchIndexStatus.BuildingIndex | RemoteCodeSearchIndexStatus.NotYetIndexed | RemoteCodeSearchIndexStatus.NotIndexable }
	;

export type RemoteCodeSearchError =
	| { readonly type: 'not-authorized'; readonly message?: string }
	| { readonly type: 'generic-error'; readonly error: Error }
	;

interface BaseCodeSearchResult {
	/** Tracks if the commit sha code search used differs from the one we used to compute the local diff */
	readonly outOfSync: boolean;

	/** The web URL of the remote repo, e.g. `https://github.com/microsoft/vscode` */
	readonly remoteUrl?: string;

	/** The branch name the results are from, e.g. `main` */
	readonly refName?: string;
}

export interface SemanticCodeSearchResult extends BaseCodeSearchResult {
	readonly chunks: readonly FileChunkAndScore[];
}

export interface LexicalCodeSearchResult extends BaseCodeSearchResult {
	readonly chunks: readonly FileChunk[];
}

export interface CodeSearchOptions {
	readonly globPatterns?: GlobIncludeOptions;
}
