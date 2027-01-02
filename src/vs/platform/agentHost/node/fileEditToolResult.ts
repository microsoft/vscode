/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../base/common/uri.js';
import type { IFileEditRecord } from '../common/sessionDataService.js';
import { buildSessionDbUri } from '../common/sessionDbUri.js';
import { FileEditKind, ToolResultContentType, type ToolResultFileEditContent } from '../common/state/sessionState.js';

/**
 * Builds the tool result content of a file edit recorded in the session
 * database. Both the live tool result and the one restored from history use
 * it, so clients see the same shape: a creation has no `before` side and a
 * deletion no `after` side, as the protocol specifies.
 *
 * @param toUri Resolves a recorded file path to the URI shown to clients.
 */
export function toToolResultFileEditContent(sessionUri: string, edit: Omit<IFileEditRecord, 'turnId'>, toUri: (filePath: string) => URI): ToolResultFileEditContent {
	const beforePath = edit.kind === FileEditKind.Rename && edit.originalPath ? edit.originalPath : edit.filePath;
	return {
		type: ToolResultContentType.FileEdit,
		before: edit.kind !== FileEditKind.Create ? {
			uri: toUri(beforePath).toString(),
			content: { uri: buildSessionDbUri(sessionUri, edit.toolCallId, edit.filePath, 'before') },
		} : undefined,
		after: edit.kind !== FileEditKind.Delete ? {
			uri: toUri(edit.filePath).toString(),
			content: { uri: buildSessionDbUri(sessionUri, edit.toolCallId, edit.filePath, 'after') },
		} : undefined,
		diff: edit.addedLines !== undefined || edit.removedLines !== undefined
			? { added: edit.addedLines, removed: edit.removedLines }
			: undefined,
	};
}
