/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { distinct } from '../../../base/common/arrays.js';
import { escapeRegExpCharacters } from '../../../base/common/strings.js';
import { AgentHostElementAttachmentDisplayKind, getElementAttachmentFullName } from './meta/agentElementAttachments.js';
import { MessageAttachmentKind, type MessageAttachment } from './state/sessionState.js';

/**
 * The text of a prompt to derive a title from. Attachments that the prompt starts with are left out,
 * unless there is nothing else, and attachments that it mentions later read as their names.
 *
 * @param attachmentNames The names of the prompt's attachments, which it mentions as `#attachment:<name>`, `#file:<name>`, `#<name>` or `[<name>](<location>)`.
 * @param plainMentions Other texts that each mention an attachment once at the start of the prompt, such as only its name.
 */
export function getPromptTitleText(prompt: string, attachmentNames: readonly string[], plainMentions: readonly string[] = []): string {
	// A file that was picked with `@` is named `@index.ts`, but linked as `index.ts`.
	const names = toMentionTexts(attachmentNames.flatMap(name => [name, name.replace(/^[#@]?(?:(?:attachment|file|session|chat):)?/, '')]));
	if (!names.length) {
		return prompt;
	}

	const referenceNames = distinct(names).map(escapeRegExpCharacters).join('|');
	const linkLabels = distinct(names).map(name => escapeRegExpCharacters(name.replace(/[\\[\]]/g, '\\$&'))).join('|');
	const mention = `(?<!\\S)(?:[#@](?:(?:attachment|file|session|chat):)?(?<name>${referenceNames})(?!\\w)|\\[(?<label>${linkLabels})\\]\\([^()\\s]*\\))`;
	const getName = (name: string | undefined, label: string | undefined) => name ?? label?.replace(/\\(?<character>[\\[\]])/g, '$<character>') ?? '';

	const leadingMention = new RegExp(`^${mention}(?!\\S)`);
	const remainingMentions = toMentionTexts(plainMentions);
	let text = prompt.trim();
	while (text) {
		const match = leadingMention.exec(text);
		const plainMention = match ? getName(match.groups?.name, match.groups?.label) : remainingMentions.find(mention => text.startsWith(mention) && !/^\S/.test(text.slice(mention.length)));
		if (plainMention === undefined) {
			break;
		}
		const index = remainingMentions.indexOf(plainMention);
		if (index !== -1) {
			remainingMentions.splice(index, 1);
		}
		text = text.slice((match?.[0] ?? plainMention).length).trimStart();
	}
	return (text || prompt.trim()).replace(new RegExp(mention, 'g'), (_mention, name: string | undefined, label: string | undefined) => getName(name, label));
}

/** The text to derive a title from for a message to an agent, see {@link getPromptTitleText}. */
export function getMessageTitleText(text: string, attachments: readonly MessageAttachment[]): string {
	const plainMentions = attachments.flatMap(attachment => {
		const { displayKind, label, range } = attachment;
		if (displayKind === 'skill' || displayKind === 'command') {
			return [];
		}
		if (range) {
			return range.start.line === range.end.line ? text.split(/\r\n|\r|\n/)[range.start.line]?.slice(range.start.character, range.end.character) ?? [] : [];
		}
		// Images and elements can have no location to link to. The name of anything else is what the user typed.
		if (attachment.type === MessageAttachmentKind.Simple && displayKind === AgentHostElementAttachmentDisplayKind) {
			return getElementAttachmentFullName(attachment.modelRepresentation) ?? label;
		}
		return displayKind === 'image' ? label : [];
	});
	return getPromptTitleText(text, attachments.map(attachment => attachment.label), plainMentions);
}

/** Mentions are on a single line, and the longest comes first, since one can start with another. */
function toMentionTexts(values: readonly string[]): string[] {
	return values.map(value => value.replace(/\r\n|\r|\n/g, ' ').trim()).filter(value => !!value).sort((a, b) => b.length - a.length);
}
