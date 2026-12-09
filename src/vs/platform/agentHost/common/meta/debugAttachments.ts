/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

export type { IDebugSessionAttachmentMetadata, IDebugVariableAttachmentMetadata } from './vscode/debugAttachments.js';
export {
	DebugPausedLocationNoteDisplayKind,
	DebugSessionAttachmentDisplayKind,
	DebugSessionAttachmentMetadataKey,
	DebugSessionConsoleAttachmentDisplayKind,
	DebugVariableAttachmentDisplayKind,
	DebugVariableAttachmentMetadataKey,
	getDebugSessionAttachmentMetadata,
	getDebugVariableAttachmentMetadata,
	isDebugPausedLocationNoteAttachment,
	isDebugSessionAttachment,
	isDebugSessionConsoleAttachment,
	isDebugVariableAttachment,
	toDebugSessionAttachmentMeta,
	toDebugVariableAttachmentMeta,
} from './vscode/debugAttachments.js';
