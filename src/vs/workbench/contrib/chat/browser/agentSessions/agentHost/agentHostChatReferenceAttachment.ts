/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../../../base/common/uri.js';
import { type MessageChatAttachment } from '../../../../../../platform/agentHost/common/state/protocol/state.js';
import { textRangeToOffsetRange } from '../../../../../../platform/agentHost/common/textRange.js';
import { createChatReferenceVariableEntry, type IChatRequestChatReferenceVariableEntry } from '../../../common/attachments/chatVariableEntries.js';

/**
 * Restore a first-class {@link IChatRequestChatReferenceVariableEntry chat-reference entry}
 * from a stored {@link MessageChatAttachment} when replaying a past request from
 * agent-host state.
 *
 * The stored attachment carries the opaque **backend** chat URI, and entries now
 * hold that exact URI, so restore is pure identity: {@link MessageChatAttachment.resource}
 * becomes the entry's `value` verbatim. The client-side chat is resolved lazily
 * (only when the reference chip is clicked), so a chat that was never opened in
 * this window still restores to a working reference and re-sends identically.
 *
 * @param attachment The stored chat attachment to restore.
 * @param messageText The `Message.text` the attachment references, used to map the
 * attachment's stored range back to the entry's offsets, see {@link textRangeToOffsetRange},
 * so the inline `#chat:` highlight survives a draft round-trip. When omitted (e.g. a
 * completed history request that is only displayed) the entry is restored without a range.
 */
export function restoreChatReferenceVariableEntryFromAttachment(attachment: MessageChatAttachment, messageText?: string): IChatRequestChatReferenceVariableEntry {
	const range = messageText !== undefined ? textRangeToOffsetRange(messageText, attachment.range) : undefined;
	return createChatReferenceVariableEntry(URI.parse(attachment.resource), attachment.endTurn, attachment.label, attachment._meta, range);
}
