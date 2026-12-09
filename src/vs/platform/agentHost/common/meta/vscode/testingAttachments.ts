/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { isObject, isString } from '../../../../../base/common/types.js';
import { MessageAttachmentKind, type MessageAttachment, type SimpleMessageAttachment } from '../../state/protocol/state.js';

export const TestResultAttachmentDisplayKind = 'test-result';
export const TestResultOutputAttachmentDisplayKind = 'test-result-output';

export const TestResultAttachmentMetadataKey = 'vscode.agentHost.testResult';

export interface ITestResultAttachmentMetadata {
	readonly id?: string;
	readonly resultId: string;
	readonly testExtId?: string;
	readonly testLabel: string;
	readonly passedCount?: number;
	readonly failedCount?: number;
	readonly skippedCount?: number;
	readonly state?: string;
	readonly hasOutput?: boolean;
}

export function toTestResultAttachmentMeta(metadata: ITestResultAttachmentMetadata): Record<string, ITestResultAttachmentMetadata> {
	return {
		[TestResultAttachmentMetadataKey]: {
			...(metadata.id !== undefined ? { id: metadata.id } : {}),
			resultId: metadata.resultId,
			...(metadata.testExtId !== undefined ? { testExtId: metadata.testExtId } : {}),
			testLabel: metadata.testLabel,
			...(metadata.passedCount !== undefined ? { passedCount: metadata.passedCount } : {}),
			...(metadata.failedCount !== undefined ? { failedCount: metadata.failedCount } : {}),
			...(metadata.skippedCount !== undefined ? { skippedCount: metadata.skippedCount } : {}),
			...(metadata.state !== undefined ? { state: metadata.state } : {}),
			...(metadata.hasOutput !== undefined ? { hasOutput: metadata.hasOutput } : {}),
		},
	};
}

export function isTestResultAttachment(attachment: MessageAttachment): attachment is SimpleMessageAttachment {
	return attachment.type === MessageAttachmentKind.Simple && attachment.displayKind === TestResultAttachmentDisplayKind;
}

export function isTestResultOutputAttachment(attachment: { readonly displayKind?: string }): boolean {
	return attachment.displayKind === TestResultOutputAttachmentDisplayKind;
}

export function getTestResultAttachmentMetadata(attachment: { readonly _meta?: Record<string, unknown> }): ITestResultAttachmentMetadata | undefined {
	const rawMetadata = attachment._meta?.[TestResultAttachmentMetadataKey];
	if (!isObject(rawMetadata)) {
		return undefined;
	}
	const metadata = rawMetadata as Record<string, unknown>;
	if (!isString(metadata.resultId) || !isString(metadata.testLabel)) {
		return undefined;
	}
	if (metadata.id !== undefined && !isString(metadata.id)) {
		return undefined;
	}
	if (metadata.testExtId !== undefined && !isString(metadata.testExtId)) {
		return undefined;
	}
	if (metadata.passedCount !== undefined && !isFiniteNumber(metadata.passedCount)) {
		return undefined;
	}
	if (metadata.failedCount !== undefined && !isFiniteNumber(metadata.failedCount)) {
		return undefined;
	}
	if (metadata.skippedCount !== undefined && !isFiniteNumber(metadata.skippedCount)) {
		return undefined;
	}
	if (metadata.state !== undefined && !isString(metadata.state)) {
		return undefined;
	}
	if (metadata.hasOutput !== undefined && typeof metadata.hasOutput !== 'boolean') {
		return undefined;
	}
	return {
		...(metadata.id !== undefined ? { id: metadata.id } : {}),
		resultId: metadata.resultId,
		...(metadata.testExtId !== undefined ? { testExtId: metadata.testExtId } : {}),
		testLabel: metadata.testLabel,
		...(metadata.passedCount !== undefined ? { passedCount: metadata.passedCount } : {}),
		...(metadata.failedCount !== undefined ? { failedCount: metadata.failedCount } : {}),
		...(metadata.skippedCount !== undefined ? { skippedCount: metadata.skippedCount } : {}),
		...(metadata.state !== undefined ? { state: metadata.state } : {}),
		...(metadata.hasOutput !== undefined ? { hasOutput: metadata.hasOutput } : {}),
	};
}

function isFiniteNumber(value: unknown): value is number {
	return typeof value === 'number' && Number.isFinite(value);
}
