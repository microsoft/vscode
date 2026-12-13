/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

export type { ITestResultAttachmentMetadata } from './vscode/testingAttachments.js';
export {
	TestResultAttachmentDisplayKind,
	TestResultAttachmentMetadataKey,
	TestResultOutputAttachmentDisplayKind,
	getTestResultAttachmentMetadata,
	isTestResultAttachment,
	isTestResultOutputAttachment,
	toTestResultAttachmentMeta,
} from './vscode/testingAttachments.js';
