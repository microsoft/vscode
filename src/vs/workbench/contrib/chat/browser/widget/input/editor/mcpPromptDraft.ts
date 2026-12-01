/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { decodeBase64 } from '../../../../../../../base/common/buffer.js';
import { basename } from '../../../../../../../base/common/resources.js';
import { hasKey } from '../../../../../../../base/common/types.js';
import { URI } from '../../../../../../../base/common/uri.js';
import { generateUuid } from '../../../../../../../base/common/uuid.js';
import { localize } from '../../../../../../../nls.js';
import type { IMcpPromptMessage } from '../../../../../mcp/common/mcpTypes.js';
import type { IChatRequestVariableEntry } from '../../../../common/attachments/chatVariableEntries.js';
import { getAttachableImageExtension } from '../../../../common/model/chatModel.js';
import { resizeImage } from '../../../chatImageUtils.js';

export async function collectMcpPromptDraft(
	messages: readonly IMcpPromptMessage[],
	resolveResource: (uri: string) => Promise<URI | undefined>,
	addImage?: (image: IChatRequestVariableEntry) => void,
): Promise<{ input: string; attachments: IChatRequestVariableEntry[] }> {
	const attachments: IChatRequestVariableEntry[] = [];
	const attachBlob = async (mimeType: string | undefined, contents: string, uri?: string, isText = false) => {
		const resource = uri ? await resolveResource(uri) : undefined;
		if (!isText && mimeType && getAttachableImageExtension(mimeType)) {
			const name = localize('mcp.prompt.image', 'Prompt Image');
			const value = await resizeImage(contents).catch(() => decodeBase64(contents).buffer);
			const image: IChatRequestVariableEntry = {
				id: generateUuid(),
				name,
				fullName: name,
				value,
				kind: 'image',
				references: resource && [{ reference: resource, kind: 'reference' }],
			};
			if (addImage) {
				addImage(image);
			} else {
				attachments.push(image);
			}
		} else if (resource) {
			attachments.push({ id: generateUuid(), kind: 'file', value: resource, name: basename(resource) });
		} else if (isText) {
			attachments.push({ id: generateUuid(), kind: 'generic', value: contents, name: localize('mcp.prompt.resource', 'Prompt Resource') });
		}
	};

	const hasMultipleRoles = messages.some(m => m.role !== messages[0].role);
	let input = '';
	for (const { role, content } of messages) {
		switch (content.type) {
			case 'text':
				if (input) {
					input += '\n\n';
				}
				if (hasMultipleRoles) {
					input += `--${role.toUpperCase()}\n`;
				}
				input += content.text;
				break;
			case 'resource':
				if (hasKey(content.resource, { text: true })) {
					await attachBlob(content.resource.mimeType, content.resource.text, content.resource.uri, true);
				} else {
					await attachBlob(content.resource.mimeType, content.resource.blob, content.resource.uri);
				}
				break;
			case 'image':
			case 'audio':
				await attachBlob(content.mimeType, content.data);
				break;
		}
	}
	return { input, attachments };
}
