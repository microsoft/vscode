/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { distinct } from '../../../base/common/arrays.js';
import { getMarkdownLinkEnd } from '../../../base/common/htmlContent.js';
import { escapeRegExpCharacters } from '../../../base/common/strings.js';
import { AgentHostElementAttachmentDisplayKind, getElementAttachmentFullName } from './meta/agentElementAttachments.js';
import { MessageAttachmentKind, type MessageAttachment } from './state/sessionState.js';
import { textRangeToOffsetRange } from './textRange.js';

/** A part of a prompt, as offsets into it. */
interface IPromptRange {
	readonly start: number;
	readonly endExclusive: number;
}

/** A mention that is marked as one, such as `#attachment:<name>`. */
interface IMarkedMention extends IPromptRange {
	readonly name: string;
}

/**
 * The text of a prompt to derive a title from. Attachments that the prompt starts with are left out,
 * unless there is nothing else, and attachments that it mentions later read as their names.
 *
 * @param attachmentNames The names of the prompt's attachments, which it mentions as `#attachment:<name>`, `#file:<name>`, `#<name>` or `[<name>](<location>)`.
 * @param attachmentRanges Where the prompt is known to mention attachments, whatever it says there.
 * @param unmarkedNames The names of attachments that the prompt may mention by only their name, once each.
 */
export function getPromptTitleText(prompt: string, attachmentNames: readonly string[], attachmentRanges: readonly IPromptRange[] = [], unmarkedNames: readonly string[] = []): string {
	// A file that was picked with `@` is named `@index.ts`, but linked as `index.ts`.
	const names = toMentionTexts(attachmentNames.flatMap(name => [name, name.replace(/^[#@]?(?:(?:attachment|file|session|chat):)?/, '')]));
	if (!names.length) {
		return prompt;
	}

	const mentions = findMarkedMentions(prompt, names);
	const remainingNames = toMentionTexts(unmarkedNames);
	const isSeparator = (offset: number) => offset === prompt.length || /\s/.test(prompt.charAt(offset));
	const skipWhitespace = (offset: number) => {
		while (offset < prompt.length && isSeparator(offset)) {
			offset++;
		}
		return offset;
	};
	const getLeadingMentionEnd = (start: number): number | undefined => {
		const range = attachmentRanges.find(range => range.start === start && range.endExclusive > start && isSeparator(range.endExclusive));
		if (range) {
			return range.endExclusive;
		}
		const mention = mentions.find(mention => mention.start === start && isSeparator(mention.endExclusive));
		const name = mention?.name ?? remainingNames.find(name => prompt.startsWith(name, start) && isSeparator(start + name.length));
		if (name === undefined) {
			return undefined;
		}
		const index = remainingNames.indexOf(name);
		if (index !== -1) {
			remainingNames.splice(index, 1);
		}
		return mention?.endExclusive ?? start + name.length;
	};

	const promptStart = skipWhitespace(0);
	let titleStart = promptStart;
	for (let end = getLeadingMentionEnd(titleStart); end !== undefined; end = getLeadingMentionEnd(titleStart)) {
		titleStart = skipWhitespace(end);
	}
	if (titleStart === prompt.length) {
		titleStart = promptStart;
	}

	let title = '';
	let copiedUntil = titleStart;
	for (const mention of mentions) {
		if (mention.start >= copiedUntil) {
			title += prompt.slice(copiedUntil, mention.start) + mention.name;
			copiedUntil = mention.endExclusive;
		}
	}
	return (title + prompt.slice(copiedUntil)).trimEnd();
}

/** The text to derive a title from for a message to an agent, see {@link getPromptTitleText}. */
export function getMessageTitleText(text: string, attachments: readonly MessageAttachment[]): string {
	const ranges: IPromptRange[] = [];
	const unmarkedNames: string[] = [];
	for (const attachment of attachments) {
		const { displayKind, label } = attachment;
		if (displayKind === 'skill' || displayKind === 'command') {
			continue;
		}
		if (attachment.range) {
			const range = textRangeToOffsetRange(text, attachment.range);
			if (range) {
				ranges.push(range);
			}
		} else if (attachment.type === MessageAttachmentKind.Simple && displayKind === AgentHostElementAttachmentDisplayKind) {
			// Images and elements can have no location to link to. The name of anything else is what the user typed.
			unmarkedNames.push(getElementAttachmentFullName(attachment.modelRepresentation) ?? label);
		} else if (displayKind === 'image') {
			unmarkedNames.push(label);
		}
	}
	return getPromptTitleText(text, attachments.map(attachment => attachment.label), ranges, unmarkedNames);
}

/** The mentions in a prompt that are marked as ones, in order. */
function findMarkedMentions(prompt: string, names: readonly string[]): IMarkedMention[] {
	const referenceNames = distinct(names).map(escapeRegExpCharacters).join('|');
	const linkLabels = distinct(names).map(name => escapeRegExpCharacters(name.replace(/[\\[\]]/g, '\\$&'))).join('|');
	const mentionStart = new RegExp(`(?<!\\S)(?:[#@](?:(?:attachment|file|session|chat):)?(?<name>${referenceNames})(?![\\p{L}\\p{N}_-])|\\[(?<label>${linkLabels})\\]\\()`, 'gu');
	const mentions: IMarkedMention[] = [];
	for (const match of prompt.matchAll(mentionStart)) {
		const end = match.index + match[0].length;
		const name = match.groups?.name;
		const endExclusive = name === undefined ? getMarkdownLinkEnd(prompt, end) : end;
		if (endExclusive !== undefined) {
			mentions.push({ start: match.index, endExclusive, name: name ?? match.groups?.label.replace(/\\(?<character>[\\[\]])/g, '$<character>') ?? '' });
		}
	}
	return mentions;
}

/** Mentions are on a single line, and the longest comes first, since one can start with another. */
function toMentionTexts(values: readonly string[]): string[] {
	return values.map(value => value.replace(/\r\n|\r|\n/g, ' ').trim()).filter(value => !!value).sort((a, b) => b.length - a.length);
}
