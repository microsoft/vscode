/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../../nls.js';
import { getNumberedDefaultName } from '../../../../common/appearanceCustomization/appearanceValue.js';

/** The name a new workspace has until the user names it: New Workspace 01, or the next number not in use. */
export function getDefaultWorkspaceName(existingNames: Iterable<string>): string {
	return getNumberedDefaultName(existingNames, number => localize({ key: 'workspaceDefaultName', comment: ['{0} is a two-digit number, such as 01, that makes the name unique'] }, "New Workspace {0}", number));
}

/** The name a new group has until the user names it: New Group 01, or the next number not in use. */
export function getDefaultGroupName(existingNames: Iterable<string>): string {
	return getNumberedDefaultName(existingNames, number => localize({ key: 'workspaceEditor.newGroupDefaultName', comment: ['{0} is a two-digit number, such as 01, that makes the name unique'] }, "New Group {0}", number));
}
