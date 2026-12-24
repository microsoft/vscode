/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Application, Logger } from '../../../../automation';
import { describeTreeRow, getTreeRows, installAllHandlers, ITreeRow, waitForTreeRows } from '../../utils';

const ROWS = '.explorer-folders-view .monaco-list-row';

/**
 * Describes any row by its label, level, position and whether it's expanded or collapsed, but not whether it's focused.
 */
function describeRow(row: ITreeRow): string {
	return describeTreeRow(row, { label: row.attributes['aria-label'], focus: false });
}

/**
 * Describes the rows of the `routes` folder of the test workspace and its files. The position of `routes` itself is
 * left out, as it depends on the other files of the workspace.
 */
function describeRoutesRow(row: ITreeRow): string | undefined {
	const label = row.attributes['aria-label'];
	if (label === 'routes') {
		return describeTreeRow(row, { label, position: false });
	}
	if (label === 'index.js' || label === 'users.js') {
		return describeTreeRow(row, { label });
	}
	return undefined;
}

export function setup(logger: Logger) {
	describe('Explorer', () => {

		// Shared before/after handling
		installAllHandlers(logger);

		it('expands and collapses folders with the mouse, the keyboard and Collapse Folders', async function () {
			const app = this.app as Application;
			const expanded = ['routes expanded focused', '  index.js 1/2', '  users.js 2/2'];

			await app.workbench.explorer.openExplorerView();
			await waitForTreeRows(app, ROWS, describeRoutesRow, ['routes collapsed']);
			const initialRows = await getTreeRows(app, ROWS, describeRow);

			await app.code.waitAndClick(`${ROWS}[aria-label="routes"] .monaco-tl-twistie`);
			await waitForTreeRows(app, ROWS, describeRoutesRow, expanded);

			// Collapse and expand again, as expanding a folder whose children are loaded already takes another path
			for (let i = 0; i < 2; i++) {
				await app.code.dispatchKeybinding('left', () => waitForTreeRows(app, ROWS, describeRoutesRow, ['routes collapsed focused']));
				await app.code.dispatchKeybinding('right', () => waitForTreeRows(app, ROWS, describeRoutesRow, expanded));
			}
			await app.code.dispatchKeybinding('right', () => waitForTreeRows(app, ROWS, describeRoutesRow, ['routes expanded', '  index.js 1/2 focused', '  users.js 2/2']));

			// Collapsing all folders leaves the rows the Explorer started with, without any stale rows
			await app.workbench.quickaccess.runCommand('workbench.files.action.collapseExplorerFolders');
			await waitForTreeRows(app, ROWS, describeRow, initialRows);
		});
	});
}
