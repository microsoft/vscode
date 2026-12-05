/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ITextModel } from '../../model.js';
import { ITokenStore, LeafNode, ListNode, TokenQuality, TokenUpdate } from '../tokens/treeSitter/tokenStore.js';
import { RustTokenStoreNode, RustTreeSitterTokenStore as RustStore } from './rustEditorCoreTypes.js';

/**
 * `TokenStore` kept by the Rust editor core. It reads the model's value length where VS Code's store does.
 */
export class RustTreeSitterTokenStore implements ITokenStore {

	constructor(private readonly _store: RustStore, private readonly _textModel: ITextModel) { }

	public dispose(): void {
		this._store.dispose();
	}

	/** The Rust store's tree, rebuilt from VS Code's node types for tests. */
	public get root(): ListNode | LeafNode {
		return toNode(this._store.root);
	}

	public buildStore(tokens: TokenUpdate[], tokenQuality: TokenQuality): void {
		this._store.buildStore(tokens, tokenQuality, this._textModel.getValueLength());
	}

	public update(length: number, tokens: TokenUpdate[], tokenQuality: TokenQuality): void {
		this._store.update(length, tokens, tokenQuality);
	}

	public delete(length: number, startOffset: number): void {
		this._store.delete(length, startOffset, this._textModel.getValueLength());
	}

	public getTokenAt(offset: number): TokenUpdate | undefined {
		return this._store.getTokenAt(offset);
	}

	public getTokensInRange(startOffsetInclusive: number, endOffsetExclusive: number): TokenUpdate[] {
		return this._store.getTokensInRange(startOffsetInclusive, endOffsetExclusive);
	}

	public getLineTokens(lineStartOffset: number, lineEndOffset: number): Uint32Array {
		return this._store.getLineTokens(lineStartOffset, lineEndOffset);
	}

	public markForRefresh(startOffsetInclusive: number, endOffsetExclusive: number): void {
		this._store.markForRefresh(startOffsetInclusive, endOffsetExclusive);
	}

	public rangeHasTokens(startOffsetInclusive: number, endOffsetExclusive: number, minimumTokenQuality: TokenQuality): boolean {
		return this._store.rangeHasTokens(startOffsetInclusive, endOffsetExclusive, minimumTokenQuality);
	}

	public rangeNeedsRefresh(startOffsetInclusive: number, endOffsetExclusive: number): boolean {
		return this._store.rangeNeedsRefresh(startOffsetInclusive, endOffsetExclusive);
	}

	public getNeedsRefresh(): { startOffset: number; endOffset: number }[] {
		return this._store.getNeedsRefresh(this._textModel.getValueLength());
	}

	public deepCopy(): RustTreeSitterTokenStore {
		return new RustTreeSitterTokenStore(this._store.deepCopy(), this._textModel);
	}
}

function toNode(node: RustTokenStoreNode): ListNode | LeafNode {
	if (!node.children) {
		return { length: node.length, token: node.token ?? 0, tokenQuality: node.tokenQuality ?? TokenQuality.None, height: 0 };
	}
	const list = new ListNode(node.height);
	for (const child of node.children) {
		list.appendChild(toNode(child));
	}
	return list;
}
