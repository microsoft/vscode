/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { parse, ParseError } from '../../../../base/common/json.js';
import { getParseErrorMessage } from '../../../../base/common/jsonErrorMessages.js';
import { IJSONSchema } from '../../../../base/common/jsonSchema.js';
import { basename, dirname, isEqualOrParent, normalizePath, resolvePath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';

/**
 * Files whose name ends with this suffix are multi diff documents and open in the multi diff editor.
 */
export const multiDiffDocumentFileSuffix = '.multiDiff.json';

const multiDiffDocumentContentType = 'vscode.multiDiff';
// Both sides of every item are resolved eagerly by the multi diff editor.
const maxItems = 500;

export const multiDiffDocumentSchema: IJSONSchema = {
	type: 'object',
	allowComments: true,
	allowTrailingCommas: true,
	required: ['items'],
	properties: {
		contentType: { const: multiDiffDocumentContentType },
		version: { const: 1 },
		title: { type: 'string', description: localize('multiDiffDocument.schema.title', "Title of the multi diff editor tab.") },
		items: {
			type: 'array',
			maxItems,
			items: {
				type: 'object',
				anyOf: [{ required: ['original'] }, { required: ['modified'] }],
				properties: {
					original: { type: 'string', minLength: 1, description: localize('multiDiffDocument.schema.original', "Original URI or path relative to this document. Omit for added files.") },
					modified: { type: 'string', minLength: 1, description: localize('multiDiffDocument.schema.modified', "Modified URI or path relative to this document. Omit for deleted files.") },
					goToFile: { type: 'string', minLength: 1, description: localize('multiDiffDocument.schema.goToFile', "URI or relative path to open with Go to File.") },
				},
			},
		},
	},
};

/**
 * A set of diffs, read from a JSON resource. Unknown properties are ignored, so producers can add their own data.
 *
 * ```jsonc
 * {
 *   "contentType": "vscode.multiDiff", // optional
 *   "version": 1, // optional
 *   "title": "My Changes", // optional
 *   "items": [
 *     // URIs, or paths relative to the document
 *     { "original": "./before/a.ts", "modified": "./after/a.ts", "goToFile": "./after/a.ts" },
 *     { "modified": "./after/added.ts" }
 *   ]
 * }
 * ```
 */
export interface IMultiDiffDocument {
	readonly title: string | undefined;
	readonly items: readonly IMultiDiffDocumentItem[];
}

/**
 * A diff of a multi diff document. A missing side means the file was added or deleted.
 */
export interface IMultiDiffDocumentItem {
	readonly original: URI | undefined;
	readonly modified: URI | undefined;
	readonly goToFile: URI | undefined;
}

export function isMultiDiffDocument(resource: URI): boolean {
	return resource.path.toLowerCase().endsWith(multiDiffDocumentFileSuffix.toLowerCase());
}

/**
 * The file name of a multi diff document without its {@link multiDiffDocumentFileSuffix}.
 */
export function getMultiDiffDocumentName(resource: URI): string {
	const name = basename(resource);
	return isMultiDiffDocument(resource) && name.length > multiDiffDocumentFileSuffix.length
		? name.slice(0, name.length - multiDiffDocumentFileSuffix.length)
		: name;
}

class MultiDiffDocumentParseError extends Error { }

/**
 * Parses and validates a multi diff document. Item references resolve against `documentUri`.
 *
 * @throws {MultiDiffDocumentParseError} if the content is not a valid multi diff document.
 */
export function parseMultiDiffDocument(content: string, documentUri: URI, restrictedRoot: URI | undefined): IMultiDiffDocument {
	const errors: ParseError[] = [];
	const value: unknown = parse(content, errors, { allowTrailingComma: true });
	if (errors.length > 0) {
		throw new MultiDiffDocumentParseError(localize('multiDiffDocument.invalidJson', "The multi diff document is not valid JSON: {0} at offset {1}.", getParseErrorMessage(errors[0].error), errors[0].offset));
	}
	if (!isRecord(value)) {
		throw new MultiDiffDocumentParseError(localize('multiDiffDocument.notAnObject', "The multi diff document must be a JSON object."));
	}
	if (value.contentType !== undefined && value.contentType !== multiDiffDocumentContentType) {
		throw new MultiDiffDocumentParseError(localize('multiDiffDocument.contentType', "The multi diff document has the content type '{0}', expected '{1}'.", String(value.contentType), multiDiffDocumentContentType));
	}
	if (value.version !== undefined && value.version !== 1) {
		throw new MultiDiffDocumentParseError(localize('multiDiffDocument.version', "The multi diff document has the unsupported version '{0}'.", String(value.version)));
	}
	if (value.title !== undefined && typeof value.title !== 'string') {
		throw new MultiDiffDocumentParseError(localize('multiDiffDocument.title', "The 'title' of the multi diff document must be a string."));
	}
	if (!Array.isArray(value.items)) {
		throw new MultiDiffDocumentParseError(localize('multiDiffDocument.items', "The multi diff document must have an 'items' array."));
	}
	if (value.items.length > maxItems) {
		throw new MultiDiffDocumentParseError(localize('multiDiffDocument.limit', "A multi diff document can contain at most {0} items.", maxItems));
	}

	const base = dirname(documentUri.with({ query: null, fragment: null }));
	const seen = new Set<string>();
	const items = value.items.map((item: unknown, index): IMultiDiffDocumentItem => {
		if (!isRecord(item)) {
			throw new MultiDiffDocumentParseError(localize('multiDiffDocument.item', "Item {0} of the multi diff document must be an object.", index));
		}
		const readReference = (property: 'original' | 'modified' | 'goToFile'): URI | undefined => {
			const reference = item[property];
			if (reference === undefined) {
				return undefined;
			}
			if (typeof reference !== 'string' || reference.length === 0) {
				throw new MultiDiffDocumentParseError(localize('multiDiffDocument.reference', "The '{0}' of item {1} of the multi diff document must be a non-empty string.", property, index));
			}
			const uri = /^[a-z][a-z\d+.-]*:/i.test(reference) && !/^[a-z]:[\\/]/i.test(reference)
				? URI.parse(reference, true)
				: resolvePath(base, reference);
			if (restrictedRoot && (!isEqualOrParent(normalizePath(uri), restrictedRoot) || uri.path.includes('\\'))) {
				throw new MultiDiffDocumentParseError(localize('multiDiffDocument.restricted', "The '{0}' reference in item {1} is outside the allowed folder in Restricted Mode.", property, index));
			}
			return uri;
		};
		const original = readReference('original');
		const modified = readReference('modified');
		if (!original && !modified) {
			throw new MultiDiffDocumentParseError(localize('multiDiffDocument.side', "Item {0} of the multi diff document needs an 'original' or a 'modified' resource.", index));
		}
		const key = JSON.stringify([original, modified]);
		if (seen.has(key)) {
			throw new MultiDiffDocumentParseError(localize('multiDiffDocument.duplicate', "Item {0} repeats a comparison in this multi diff document.", index));
		}
		seen.add(key);
		return { original, modified, goToFile: readReference('goToFile') };
	});

	return { title: value.title, items };
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}
