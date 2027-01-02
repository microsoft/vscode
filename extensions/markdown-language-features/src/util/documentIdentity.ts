/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

const identities = new WeakMap<object, number>();
let lastIdentity = 0;

/**
 * Get a number that is unique to this document object, without keeping the document alive.
 *
 * A uri and a version do not identify a document's contents: when a closed file is opened again,
 * the new document starts again at version 1 even if the file changed on disk in between.
 */
export function getDocumentIdentity(document: object): number {
	let identity = identities.get(document);
	if (identity === undefined) {
		identity = ++lastIdentity;
		identities.set(document, identity);
	}
	return identity;
}
