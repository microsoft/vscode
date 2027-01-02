/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../../../base/common/buffer.js';
import { isValidBasename } from '../../../../../base/common/extpath.js';
import { Schemas } from '../../../../../base/common/network.js';
import { normalizePath } from '../../../../../base/common/resources.js';
import { isString } from '../../../../../base/common/types.js';
import { URI } from '../../../../../base/common/uri.js';
import { MessageAttachmentKind, type MessageAttachment } from '../../state/protocol/state.js';

export const ChatFileSnapshotMetadata = {
	FileName: 'vscode.chat.attachment.fileName',
	/** Preserves explicit-file sendability when its content is snapshotted as text. */
	FileSnapshot: 'vscode.chat.attachment.fileSnapshot',
} as const;

/** The host may use Windows naming rules or limit a path component to 255 UTF-8 bytes. */
export function isValidSnapshotFileName(fileName: string): boolean {
	return isValidBasename(fileName, true) && VSBuffer.byteLength(fileName) <= 255;
}

/** A suggested basename for a client-supplied snapshot, distinct from its display label. */
export function readFileSnapshotName(attachment: MessageAttachment): string | undefined {
	if (attachment._meta?.[ChatFileSnapshotMetadata.FileSnapshot] !== true) {
		return undefined;
	}
	const fileName = attachment._meta[ChatFileSnapshotMetadata.FileName];
	return isString(fileName) && isValidSnapshotFileName(fileName) ? fileName : undefined;
}

/**
 * Namespaced `_meta` slot recording the host-space `file:` URI that an embedded attachment (such
 * as an attached disk image or a dirty saved editor buffer) originated from. The host preserves
 * this slot when snapshotting the attachment so sandbox path policy (`readonlyPaths`,
 * `deniedPaths`) applies to the backing file path just like ordinary file attachments (#353150).
 */
export const AttachmentSourceUriMetadataKey = 'vscode.agentHost.attachmentSourceUri';
const AttachmentSecondarySourceUriMetadataKey = 'vscode.agentHost.attachmentSecondarySourceUri';

/** Keep the single-source format for older hosts, including for Git revisions of the same file. */
export function toAttachmentSourceUriMeta(sourceUri: URI, secondarySourceUri?: URI): Record<string, string> {
	return {
		[AttachmentSourceUriMetadataKey]: sourceUri.toString(),
		...(secondarySourceUri && { [AttachmentSecondarySourceUriMetadataKey]: secondarySourceUri.toString() }),
	};
}

export function readAttachmentSourceUris(attachment: { readonly _meta?: Record<string, unknown> }): URI[] {
	const sources: URI[] = [];
	for (const key of [AttachmentSourceUriMetadataKey, AttachmentSecondarySourceUriMetadataKey]) {
		const uri = parseAttachmentSourceUri(attachment._meta?.[key]);
		if (uri) {
			sources.push(uri);
		}
	}
	return sources;
}

function parseAttachmentSourceUri(value: unknown): URI | undefined {
	if (!isString(value) || value.length === 0) {
		return undefined;
	}
	try {
		const parsed = URI.parse(value);
		return parsed.scheme === Schemas.file && parsed.path.length > 1 ? normalizePath(parsed) : undefined;
	} catch {
		return undefined;
	}
}

/**
 * Namespaced `_meta` slot marking a {@link MessageAttachmentKind.Resource} attachment as a
 * host-created snapshot: an on-disk copy the agent host wrote under the session attachments
 * directory to carry client-resident or derived content (pasted text/images, unsaved editors,
 * read-only `git:` diff views) that cannot be referenced as a real workspace file.
 *
 * Such snapshots are **read-only context** — the model should consume their content, not edit
 * the copy. Providers use {@link isHostSnapshotAttachment} / {@link readHostSnapshotAttachmentMeta}
 * to signal read-only: Copilot still sends the file path (so the model can read it on demand) but
 * conveys the read-only intent out-of-band on the prompt (an `additionalContext` / `<reminder>`
 * note), while Codex/Claude annotate the path reference inline as read-only. The `contentType` is
 * preserved because the on-disk `Resource` no longer carries the original MIME type.
 */
export const HostSnapshotAttachmentMetadataKey = 'vscode.agentHost.snapshotAttachment';

export interface IHostSnapshotAttachmentMetadata {
	/** Always `true`; marks the attachment as a host-created read-only snapshot. */
	readonly isSnapshot: true;
	/** The original content MIME type, preserved so consumers can inline without re-sniffing. */
	readonly contentType?: string;
}

export function toHostSnapshotAttachmentMeta(contentType: string | undefined): Record<string, IHostSnapshotAttachmentMetadata> {
	return {
		[HostSnapshotAttachmentMetadataKey]: contentType ? { isSnapshot: true, contentType } : { isSnapshot: true }
	};
}

export function readHostSnapshotAttachmentMeta(attachment: { readonly _meta?: Record<string, unknown> }): IHostSnapshotAttachmentMetadata | undefined {
	const metadata = attachment._meta?.[HostSnapshotAttachmentMetadataKey];
	if (!isRecord(metadata) || metadata.isSnapshot !== true) {
		return undefined;
	}
	const contentType = isString(metadata.contentType) ? metadata.contentType : undefined;
	return contentType ? { isSnapshot: true, contentType } : { isSnapshot: true };
}

export function isHostSnapshotAttachment(attachment: MessageAttachment): boolean {
	return attachment.type === MessageAttachmentKind.Resource && readHostSnapshotAttachmentMeta(attachment) !== undefined;
}

/**
 * Returns `attachment` without {@link HostSnapshotAttachmentMetadataKey}, preserving any other
 * `_meta` entries. Used to reject spoofed snapshot metadata on untrusted URIs outside the host's
 * session attachments directories.
 */
export function withoutHostSnapshotAttachmentMeta<T extends MessageAttachment>(attachment: T): T {
	if (!attachment._meta || !Object.hasOwn(attachment._meta, HostSnapshotAttachmentMetadataKey)) {
		return attachment;
	}
	const { [HostSnapshotAttachmentMetadataKey]: _, ...rest } = attachment._meta;
	if (Object.keys(rest).length > 0) {
		return { ...attachment, _meta: rest };
	}
	const { _meta: _removed, ...withoutMeta } = attachment;
	return withoutMeta as T;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null;
}
