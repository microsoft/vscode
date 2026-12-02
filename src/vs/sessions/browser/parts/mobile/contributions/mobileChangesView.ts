/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../../base/common/uri.js';
import { ISessionFileChange } from '../../../../../workbench/services/sessions/common/session.js';
import { IFileDiffViewData } from './mobileDiffView.js';

/**
 * Command id for opening the mobile changes overlay.
 *
 * Takes no arguments. The overlay shows the active chat's changes. Phone-only.
 */
export const MOBILE_OPEN_CHANGES_VIEW_COMMAND_ID = 'sessions.mobile.openChangesView';

/**
 * Normalised per-file shape reduced from an `ISessionFileChange`, used to
 * build the diff overlay payload.
 */
interface IMobileChangesRow {
	readonly originalUri: URI | undefined;
	readonly modifiedUri: URI | undefined;
	readonly added: number;
	readonly removed: number;
}

export function toRow(change: ISessionFileChange): IMobileChangesRow {
	return {
		originalUri: change.originalUri,
		modifiedUri: (change as { modifiedUri?: URI }).modifiedUri,
		added: change.insertions,
		removed: change.deletions,
	};
}

export function rowToDiffData(row: IMobileChangesRow): IFileDiffViewData {
	return {
		originalURI: row.originalUri,
		modifiedURI: row.modifiedUri,
		identical: row.added === 0 && row.removed === 0,
		added: row.added,
		removed: row.removed,
	};
}
