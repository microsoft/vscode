/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { isString } from '../../../../../base/common/types.js';
import { MessageAttachmentKind, type MessageAttachment, type SimpleMessageAttachment } from '../../state/protocol/state.js';

export const DebugSessionAttachmentDisplayKind = 'debug-session';
export const DebugSessionConsoleAttachmentDisplayKind = 'debug-session-console';
export const DebugVariableAttachmentDisplayKind = 'debug-variable';
export const DebugPausedLocationNoteDisplayKind = 'debug-paused-location-note';

export const DebugSessionAttachmentMetadataKey = 'vscode.agentHost.debugSession';
export const DebugVariableAttachmentMetadataKey = 'vscode.agentHost.debugVariable';

export interface IDebugSessionAttachmentMetadata {
	readonly debugSessionId: string;
	readonly sessionType: string;
	readonly sessionState: string;
	readonly requestType?: string;
	readonly hasConsoleOutput?: boolean;
}

export interface IDebugVariableAttachmentMetadata {
	readonly id?: string;
	readonly expression: string;
	readonly value: string;
	readonly type?: string;
}

export function toDebugSessionAttachmentMeta(metadata: IDebugSessionAttachmentMetadata): Record<string, IDebugSessionAttachmentMetadata> {
	return {
		[DebugSessionAttachmentMetadataKey]: {
			debugSessionId: metadata.debugSessionId,
			sessionType: metadata.sessionType,
			sessionState: metadata.sessionState,
			...(metadata.requestType !== undefined ? { requestType: metadata.requestType } : {}),
			...(metadata.hasConsoleOutput !== undefined ? { hasConsoleOutput: metadata.hasConsoleOutput } : {}),
		},
	};
}

export function isDebugSessionAttachment(attachment: MessageAttachment): attachment is SimpleMessageAttachment {
	return attachment.type === MessageAttachmentKind.Simple && attachment.displayKind === DebugSessionAttachmentDisplayKind;
}

export function isDebugSessionConsoleAttachment(attachment: { readonly displayKind?: string }): boolean {
	return attachment.displayKind === DebugSessionConsoleAttachmentDisplayKind;
}

export function getDebugSessionAttachmentMetadata(attachment: { readonly _meta?: Record<string, unknown> }): IDebugSessionAttachmentMetadata | undefined {
	const metadata = attachment._meta?.[DebugSessionAttachmentMetadataKey];
	if (!isRecord(metadata) || !isString(metadata.debugSessionId) || !isString(metadata.sessionType) || !isString(metadata.sessionState)) {
		return undefined;
	}
	if (metadata.requestType !== undefined && !isString(metadata.requestType)) {
		return undefined;
	}
	if (metadata.hasConsoleOutput !== undefined && typeof metadata.hasConsoleOutput !== 'boolean') {
		return undefined;
	}
	return {
		debugSessionId: metadata.debugSessionId,
		sessionType: metadata.sessionType,
		sessionState: metadata.sessionState,
		...(metadata.requestType !== undefined ? { requestType: metadata.requestType } : {}),
		...(metadata.hasConsoleOutput !== undefined ? { hasConsoleOutput: metadata.hasConsoleOutput } : {}),
	};
}

export function toDebugVariableAttachmentMeta(metadata: IDebugVariableAttachmentMetadata): Record<string, IDebugVariableAttachmentMetadata> {
	return {
		[DebugVariableAttachmentMetadataKey]: {
			...(metadata.id !== undefined ? { id: metadata.id } : {}),
			expression: metadata.expression,
			value: metadata.value,
			...(metadata.type !== undefined ? { type: metadata.type } : {}),
		},
	};
}

export function isDebugVariableAttachment(attachment: MessageAttachment): attachment is SimpleMessageAttachment {
	return attachment.type === MessageAttachmentKind.Simple && attachment.displayKind === DebugVariableAttachmentDisplayKind;
}

export function getDebugVariableAttachmentMetadata(attachment: { readonly _meta?: Record<string, unknown> }): IDebugVariableAttachmentMetadata | undefined {
	const metadata = attachment._meta?.[DebugVariableAttachmentMetadataKey];
	if (!isRecord(metadata) || !isString(metadata.expression) || !isString(metadata.value)) {
		return undefined;
	}
	if (metadata.type !== undefined && !isString(metadata.type)) {
		return undefined;
	}
	if (metadata.id !== undefined && !isString(metadata.id)) {
		return undefined;
	}
	return {
		...(metadata.id !== undefined ? { id: metadata.id } : {}),
		expression: metadata.expression,
		value: metadata.value,
		...(metadata.type !== undefined ? { type: metadata.type } : {}),
	};
}

export function isDebugPausedLocationNoteAttachment(attachment: { readonly displayKind?: string }): boolean {
	return attachment.displayKind === DebugPausedLocationNoteDisplayKind;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}
