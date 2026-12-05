/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Host-owned contract for the editor core of the optional `@vscode/editor-view` package
 * (`loadEditorCore()`). Keep it independent of npm so OSS and Monaco compile without it.
 * Offsets and lengths are UTF-16 code units.
 */
export interface RustEditorCoreModule {
	loadEditorCore(): Promise<RustEditorCore>;
}

export interface RustEditorCore {
	/** 1: decorations trees. */
	readonly version: number;
	createDecorationsTrees(): RustDecorationsTrees;
}

/**
 * Three interval trees sharing one node arena: tree 0 holds decorations not in the overview
 * ruler, tree 1 those in it and tree 2 those with injected text. Queries return
 * `[nodeId, start, end]` triples in tree order.
 */
export interface RustDecorationsTrees {
	insert(tree: number, start: number, end: number, ownerId: number, options: number, versionId: number): number;
	remove(tree: number, node: number, versionId: number): void;
	resolve(tree: number, node: number, versionId: number): void;
	readonly resolvedStart: number;
	readonly resolvedEnd: number;
	setOptions(node: number, options: number): void;
	intervalSearch(treeMask: number, start: number, end: number, filterOwnerId: number, filterOutValidation: boolean, filterFontDecorations: boolean, versionId: number, onlyMarginDecorations: boolean): Float64Array;
	search(treeMask: number, filterOwnerId: number, filterOutValidation: boolean, filterFontDecorations: boolean, versionId: number, onlyMarginDecorations: boolean): Float64Array;
	collectNodesFromOwner(ownerId: number): Uint32Array;
	collectNodesPostOrder(): Uint32Array;
	acceptReplace(offset: number, length: number, textLength: number, forceMoveMarkers: boolean): void;
	acceptEOLChange(nodes: Uint32Array, starts: Float64Array, ends: Float64Array, versionId: number): void;
	dispose(): void;
}
