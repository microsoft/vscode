/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { indexOfPath } from '../../../../../base/common/extpath.js';
import { basename, IExtUri } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { isLocation, Location } from '../../../../../editor/common/languages.js';
import { IChatRequestVariableEntry } from './chatVariableEntries.js';
import { IDynamicVariable } from './chatVariables.js';

/** Maps a resource to where a file move took it, or to `undefined` when the move left it where it is. */
export type MovedResourceMapper = (resource: URI) => URI | undefined;

/**
 * Whether an attachment that is not a file or folder, such as the snapshot of
 * an image, has an id. What follows a move does not take such an id, which
 * would make it stand for that attachment.
 */
export type ReservedIdPredicate = (id: string) => boolean;

/** The prefix of the id of a file whose resource has a reserved id, see {@link ReservedIdPredicate}. */
const movedFileIdPrefix = 'vscode.file/';

/**
 * The id of a file or folder that was moved to a resource whose id is
 * reserved, from the id that attaching that resource gives it, so that
 * referring to the resource again refers to what is there already.
 */
export function getMovedFileId(id: string): string {
	return movedFileIdPrefix + id;
}

/** The id of an attachment or reference of `from` once it is at `to`, or the id that it has when that is not derived from its resource. */
function getMovedId(id: string, from: URI, to: URI, isReservedId: ReservedIdPredicate | undefined): string {
	const resourceId = id.startsWith(movedFileIdPrefix) ? id.substring(movedFileIdPrefix.length) : id;
	const previousId = from.toString();
	if (!resourceId.startsWith(previousId)) {
		return id;
	}
	const movedId = to.toString() + resourceId.substring(previousId.length);
	return isReservedId?.(movedId) ? movedFileIdPrefix + movedId : movedId;
}

/**
 * Where moving `source` to `target` took `resource`: the target when the
 * resource itself was moved, or the same path below the target when a parent
 * folder was.
 */
export function getMovedResource(resource: URI, source: URI, target: URI, extUri: IExtUri): URI | undefined {
	if (!extUri.isEqualOrParent(resource, source)) {
		return undefined;
	}
	if (extUri.isEqual(resource, source)) {
		return target;
	}
	// The resource can spell its parent folder in another case than the move does.
	const index = indexOfPath(resource.path, source.path, extUri.ignorePathCasing(resource));
	return extUri.joinPath(target, resource.path.substring(index + source.path.length));
}

function moveValue(value: unknown, getMovedResource: MovedResourceMapper): { readonly from: URI; readonly to: URI; readonly value: URI | Location } | undefined {
	const from = URI.isUri(value) ? value : isLocation(value) ? value.uri : undefined;
	const to = from && getMovedResource(from);
	if (!from || !to) {
		return undefined;
	}
	return { from, to, value: isLocation(value) ? { ...value, uri: to } : to };
}

/**
 * A file or folder attachment after its resource was moved. The attachment
 * keeps the range it selects, and takes the id and name that attaching the
 * moved resource gives it, so that attaching the resource again does not
 * duplicate it.
 *
 * @returns `undefined` when the attachment is not a file or folder that was moved.
 */
export function moveFileVariableEntry(entry: IChatRequestVariableEntry, getMovedResource: MovedResourceMapper, isReservedId?: ReservedIdPredicate): IChatRequestVariableEntry | undefined {
	if (entry.kind !== 'file' && entry.kind !== 'directory') {
		return undefined;
	}
	const moved = moveValue(entry.value, getMovedResource);
	if (!moved) {
		return undefined;
	}
	return {
		...entry,
		value: moved.value,
		id: getMovedId(entry.id, moved.from, moved.to, isReservedId),
		name: entry.name === basename(moved.from) ? basename(moved.to) : entry.name,
	};
}

/**
 * A reference to a file or folder, such as `#file:index.ts`, after its
 * resource was moved.
 *
 * @returns `undefined` when the reference is not to a file or folder that was moved.
 */
export function moveFileDynamicVariable(reference: IDynamicVariable, getMovedResource: MovedResourceMapper, isReservedId?: ReservedIdPredicate): IDynamicVariable | undefined {
	if (!reference.isFile && !reference.isDirectory) {
		return undefined;
	}
	const moved = moveValue(reference.data, getMovedResource);
	if (!moved) {
		return undefined;
	}
	return {
		...reference,
		data: moved.value,
		id: reference.id === moved.from.toString() || reference.id === movedFileIdPrefix + moved.from.toString() ? getMovedId(reference.id, moved.from, moved.to, isReservedId) : reference.id,
	};
}
