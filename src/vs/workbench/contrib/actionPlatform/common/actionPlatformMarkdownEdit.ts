/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

export type MarkdownAction = 'heading' | 'bold' | 'italic' | 'code' | 'codeBlock' | 'link' | 'bulletList' | 'numberedList' | 'quote' | 'taskList';

export interface IMarkdownEdit {
	readonly text: string;
	readonly selectionStart: number;
	readonly selectionEnd: number;
}

const INLINE: Partial<Record<MarkdownAction, { readonly mark: string; readonly placeholder: string }>> = {
	bold: { mark: '**', placeholder: 'bold text' },
	italic: { mark: '_', placeholder: 'italic text' },
	code: { mark: '`', placeholder: 'code' },
};

interface ILinePrefix {
	readonly pattern: RegExp;
	make(index: number): string;
}

const LINE: Partial<Record<MarkdownAction, ILinePrefix>> = {
	heading: { pattern: /^### /, make: () => '### ' },
	bulletList: { pattern: /^- (?!\[[ xX]\] )/, make: () => '- ' },
	numberedList: { pattern: /^\d+\. /, make: index => `${index + 1}. ` },
	quote: { pattern: /^> /, make: () => '> ' },
	taskList: { pattern: /^- \[[ xX]\] /, make: () => '- [ ] ' },
};

function inline(mark: string, placeholder: string, text: string, start: number, end: number): IMarkdownEdit {
	const before = text.slice(0, start);
	const selected = text.slice(start, end);
	const after = text.slice(end);

	if (before.endsWith(mark) && after.startsWith(mark) && selected) {
		return { text: before.slice(0, -mark.length) + selected + after.slice(mark.length), selectionStart: start - mark.length, selectionEnd: end - mark.length };
	}

	const body = selected || placeholder;

	return { text: before + mark + body + mark + after, selectionStart: start + mark.length, selectionEnd: start + mark.length + body.length };
}

function link(text: string, start: number, end: number): IMarkdownEdit {
	const selected = text.slice(start, end);
	const label = selected || 'text';
	const url = 'https://';
	const head = text.slice(0, start) + `[${label}](`;

	if (selected) {
		return { text: head + url + ')' + text.slice(end), selectionStart: head.length, selectionEnd: head.length + url.length };
	}

	return { text: head + url + ')' + text.slice(end), selectionStart: start + 1, selectionEnd: start + 1 + label.length };
}

function codeBlock(text: string, start: number, end: number): IMarkdownEdit {
	const lead = start > 0 && text[start - 1] !== '\n' ? '\n' : '';
	const trail = end < text.length && text[end] !== '\n' ? '\n' : '';
	const head = text.slice(0, start) + lead + '```\n';
	const body = text.slice(start, end);

	return { text: head + body + '\n```' + trail + text.slice(end), selectionStart: head.length, selectionEnd: head.length + body.length };
}

function lines(prefix: ILinePrefix, text: string, start: number, end: number): IMarkdownEdit {
	const from = start === 0 ? 0 : text.lastIndexOf('\n', start - 1) + 1;
	const stop = text.indexOf('\n', end > start && text[end - 1] === '\n' ? end - 1 : end);
	const to = stop === -1 ? text.length : stop;
	const block = text.slice(from, to).split('\n');
	const toggledOff = block.every(line => prefix.pattern.test(line));
	const edited = block.map((line, index) => {
		const bare = line.replace(/^(?:### |- \[[ xX]\] |- |\d+\. |> )/, '');

		return toggledOff ? line.replace(prefix.pattern, '') : prefix.make(index) + bare;
	}).join('\n');

	return { text: text.slice(0, from) + edited + text.slice(to), selectionStart: from, selectionEnd: from + edited.length };
}

/**
 * Applies a toolbar action to the text around a selection and returns the new text and selection.
 */
export function applyMarkdownAction(action: MarkdownAction, text: string, start: number, end: number): IMarkdownEdit {
	const wrap = INLINE[action];

	if (wrap) {
		return inline(wrap.mark, wrap.placeholder, text, start, end);
	}

	if (action === 'link') {
		return link(text, start, end);
	}

	if (action === 'codeBlock') {
		return codeBlock(text, start, end);
	}

	return lines(LINE[action]!, text, start, end);
}
