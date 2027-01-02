/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Command, l10n, MarkdownString, Uri, workspace } from 'vscode';
import { fromNow, getCommitShortHash } from './util';
import { emojify } from './emoji';
import type { AvatarQueryCommit } from './api/git';
import { CoAuthor, CommitShortStat } from './git';

export const AVATAR_SIZE = 20;

export function getCommitHover(authorAvatar: string | undefined, authorName: string | undefined, authorEmail: string | undefined, authorDate: Date | number | undefined, message: string, shortStats: CommitShortStat | undefined, commands: Command[][] | undefined, coAuthors?: CoAuthor[]): MarkdownString {
	const markdownString = new MarkdownString('', true);
	markdownString.isTrusted = {
		enabledCommands: commands?.flat().map(c => c.command) ?? []
	};

	// Author, Subject | Message (escape image syntax)
	appendContent(markdownString, authorAvatar, authorName, authorEmail, authorDate, message, coAuthors);

	// Short stats
	if (shortStats) {
		appendShortStats(markdownString, shortStats);
	}

	// Commands
	if (commands && commands.length > 0) {
		appendCommands(markdownString, commands);
	}

	return markdownString;
}

export function getCoAuthorAvatars(commits: readonly AvatarQueryCommit[], commitAvatars: ReadonlyMap<string, string | undefined> | undefined): ReadonlyMap<string, string | undefined> | undefined {
	if (!commitAvatars?.size) {
		return undefined;
	}

	const avatarsByEmail = new Map<string, string | undefined>();
	for (const { hash, authorEmail } of commits) {
		const avatar = commitAvatars.get(hash);
		if (!authorEmail || !avatar) {
			continue;
		}

		if (!avatarsByEmail.has(authorEmail)) {
			avatarsByEmail.set(authorEmail, avatar);
		} else if (avatarsByEmail.get(authorEmail) !== avatar) {
			// Keep conflicting emails ambiguous even if a later commit repeats one of the avatars.
			avatarsByEmail.set(authorEmail, undefined);
		}
	}
	return avatarsByEmail;
}

export function getHistoryItemHover(authorAvatar: string | undefined, authorName: string | undefined, authorEmail: string | undefined, authorDate: Date | number | undefined, message: string, shortStats: CommitShortStat | undefined, commands: Command[][] | undefined, coAuthors?: CoAuthor[], coAuthorAvatars?: ReadonlyMap<string, string | undefined>): MarkdownString[] {
	const hoverContent: MarkdownString[] = [];

	// Author, Subject | Message (escape image syntax)
	const authorMarkdownString = new MarkdownString('', true);
	appendContent(authorMarkdownString, authorAvatar, authorName, authorEmail, authorDate, message, coAuthors, coAuthorAvatars);
	hoverContent.push(authorMarkdownString);

	// Short stats
	if (shortStats) {
		const shortStatsMarkdownString = new MarkdownString('', true);
		shortStatsMarkdownString.supportHtml = true;
		appendShortStats(shortStatsMarkdownString, shortStats);
		hoverContent.push(shortStatsMarkdownString);
	}

	// Commands
	if (commands && commands.length > 0) {
		const commandsMarkdownString = new MarkdownString('', true);
		commandsMarkdownString.isTrusted = {
			enabledCommands: commands?.flat().map(c => c.command) ?? []
		};
		appendCommands(commandsMarkdownString, commands);
		hoverContent.push(commandsMarkdownString);
	}

	return hoverContent;
}

function appendAuthor(markdownString: MarkdownString, name: string, email: string | undefined, avatar: string | undefined): void {
	if (avatar) {
		markdownString.appendMarkdown('![');
		markdownString.appendText(name);
		markdownString.appendMarkdown('](');
		markdownString.appendText(avatar);
		markdownString.appendMarkdown(`|width=${AVATAR_SIZE},height=${AVATAR_SIZE})`);
	} else {
		markdownString.appendMarkdown('$(account)');
	}

	if (email) {
		markdownString.appendMarkdown(' [**');
		markdownString.appendText(name);
		markdownString.appendMarkdown('**](mailto:');
		markdownString.appendText(email);
		markdownString.appendMarkdown(')');
	} else {
		markdownString.appendMarkdown(' **');
		markdownString.appendText(name);
		markdownString.appendMarkdown('**');
	}
}

function appendContent(markdownString: MarkdownString, authorAvatar: string | undefined, authorName: string | undefined, authorEmail: string | undefined, authorDate: Date | number | undefined, message: string, coAuthors?: CoAuthor[], coAuthorAvatars?: ReadonlyMap<string, string | undefined>): void {
	// Author
	if (authorName) {
		appendAuthor(markdownString, authorName, authorEmail, authorAvatar);

		// Date
		if (authorDate && !isNaN(new Date(authorDate).getTime())) {
			const config = workspace.getConfiguration('git');
			let options: Intl.DateTimeFormatOptions = {};
			switch (config.get<string>('blame.dateFormat')) {
				case 'date-short':
					options = { year: '2-digit', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' };
					break;
				case 'date-long':
					options = { year: 'numeric', month: 'long', day: '2-digit', hour: '2-digit', minute: '2-digit' };
					break;
				case 'locale':
					// leave empty to use locale default
					break;
				default:
					break;
			}
			switch (config.get<string>('blame.timeFormat')) {
				case 'locale':
					// Use system's default time format (hour12 not set)
					break;
				case '12hour':
					options.hour12 = true;
					break;
				case '24hour':
					options.hour12 = false;
					break;
				default:
					break;
			}
			const dateString = new Date(authorDate).toLocaleString(undefined, options);

			markdownString.appendMarkdown(', $(history)');
			markdownString.appendText(` ${fromNow(authorDate, true, true)} (${dateString})`);
		}

		markdownString.appendMarkdown('\n\n');
	}

	// Co-authors
	if (coAuthors && coAuthors.length > 0) {
		for (const coAuthor of coAuthors) {
			appendAuthor(markdownString, coAuthor.name, coAuthor.email, coAuthorAvatars?.get(coAuthor.email));
			markdownString.appendMarkdown(` _(${l10n.t('Co-author')})_`);
			markdownString.appendMarkdown('\n\n');
		}
	}

	// Subject | Message (escape image syntax, HTML tags)
	markdownString.appendMarkdown(emojify(formatCommitMessage(message)));
	markdownString.appendMarkdown(`\n\n---\n\n`);
}

/**
 * Escapes `<` characters that would start an HTML tag (ex: `<div>`, `Foo<T>`) so that they
 * are rendered literally instead of being dropped by the markdown renderer. Code spans, code
 * blocks, and autolinks are left untouched as they are already rendered as expected.
 */
export function escapeHtmlTags(message: string): string {
	return escapeHtmlTagsInLines(message).map(({ line }) => line).join('\n');
}

/**
 * Formats a commit message as markdown, preserving line and paragraph breaks and escaping
 * HTML tags and image syntax.
 */
export function formatCommitMessage(message: string): string {
	let formatted = '';
	let previousKind: CommitMessageLineKind | undefined;
	const blankLines: string[] = [];

	for (const { line, kind } of escapeHtmlTagsInLines(message)) {
		if (kind === 'blank') {
			blankLines.push(line);
			continue;
		}

		if (previousKind !== undefined) {
			if (blankLines.length > 0 && previousKind === 'indentedCode' && kind === 'indentedCode') {
				formatted += `\n${blankLines.join('\n')}\n`;
			} else if (blankLines.length > 0) {
				// The first blank line separates paragraphs. Markdown collapses any additional ones.
				formatted += '\n\n' + '&nbsp;\n\n'.repeat(blankLines.length - 1);
			} else if (previousKind === 'text' && kind === 'text') {
				// Use a Markdown hard break without starting a new paragraph or loosening a list.
				formatted += '  \n';
			} else {
				// Indented code cannot interrupt a paragraph.
				formatted += previousKind === 'text' && kind === 'indentedCode' ? '\n\n' : '\n';
			}
		}

		formatted += line;
		previousKind = kind;
		blankLines.length = 0;
	}

	return formatted.replace(/!\[/g, '&#33;&#91;');
}

type CommitMessageLineKind = 'text' | 'blank' | 'fencedCode' | 'indentedCode';

function escapeHtmlTagsInLines(message: string): { line: string; kind: CommitMessageLineKind }[] {
	let fence: string | undefined;
	const listIndents = [0];

	return message.split(/\r\n|\r|\n/).map((line): { line: string; kind: CommitMessageLineKind } => {
		if (line.trim() === '') {
			return { line, kind: fence !== undefined ? 'fencedCode' : 'blank' };
		}

		// Markdown measures code indentation relative to the enclosing list item's content.
		const expandedLine = line.replace(/^ *\t+/, prefix => prefix.replace(/\t/g, '    '));
		const indent = expandedLine.search(/[^ ]/);
		while (listIndents[listIndents.length - 1] > indent) {
			listIndents.pop();
		}
		const listIndent = listIndents[listIndents.length - 1];
		const content = expandedLine.slice(listIndent);

		// Fenced code block (a closing fence can only be followed by whitespace)
		const fenceMatch = (fence !== undefined ? /^ {0,3}(`{3,}|~{3,})[ \t]*$/ : /^ {0,3}(`{3,}|~{3,})/).exec(content);
		if (fence !== undefined) {
			if (fenceMatch && fenceMatch[1][0] === fence[0] && fenceMatch[1].length >= fence.length) {
				fence = undefined;
			}
			return { line, kind: 'fencedCode' };
		}
		if (fenceMatch) {
			fence = fenceMatch[1];
			return { line, kind: 'fencedCode' };
		}

		// Indented code block
		if (indent >= listIndent + 4) {
			return { line, kind: 'indentedCode' };
		}

		const listMarker = /^ {0,3}(?:[*+-]|\d{1,9}[.)])(?: {1,4}(?=\S)|[ \t])/.exec(content);
		if (listMarker) {
			listIndents.push(listIndent + listMarker[0].length);
		}

		// Skip backslash escapes (ex: \<div>), code spans, and autolinks (ex: <https://example.com>, <user@example.com>)
		return {
			line: line.replace(/\\[\s\S]|(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)|<(?=[a-zA-Z/!?])(?![a-zA-Z][a-zA-Z0-9+.-]{1,31}:[^\s<>]*>|[^\s<>@]+@[^\s<>]+>)/g,
				match => match === '<' ? '&lt;' : match),
			kind: 'text'
		};
	});
}

function appendShortStats(markdownString: MarkdownString, shortStats: { files: number; insertions: number; deletions: number }): void {
	// Short stats
	markdownString.appendMarkdown(`<span>${shortStats.files === 1 ?
		l10n.t('{0} file changed', shortStats.files) :
		l10n.t('{0} files changed', shortStats.files)}</span>`);

	if (shortStats.insertions) {
		markdownString.appendMarkdown(`,&nbsp;<span style="color:var(--vscode-scmGraph-historyItemHoverAdditionsForeground);">${shortStats.insertions === 1 ?
			l10n.t('{0} insertion{1}', shortStats.insertions, '(+)') :
			l10n.t('{0} insertions{1}', shortStats.insertions, '(+)')}</span>`);
	}

	if (shortStats.deletions) {
		markdownString.appendMarkdown(`,&nbsp;<span style="color:var(--vscode-scmGraph-historyItemHoverDeletionsForeground);">${shortStats.deletions === 1 ?
			l10n.t('{0} deletion{1}', shortStats.deletions, '(-)') :
			l10n.t('{0} deletions{1}', shortStats.deletions, '(-)')}</span>`);
	}

	markdownString.appendMarkdown(`\n\n---\n\n`);
}

function appendCommands(markdownString: MarkdownString, commands: Command[][]): void {
	for (let index = 0; index < commands.length; index++) {
		if (index !== 0) {
			markdownString.appendMarkdown('&nbsp;&nbsp;|&nbsp;&nbsp;');
		}

		const commandsMarkdown = commands[index]
			.map(command => `[${command.title}](command:${command.command}?${encodeURIComponent(JSON.stringify(command.arguments))} "${command.tooltip}")`);
		markdownString.appendMarkdown(commandsMarkdown.join('&nbsp;'));
	}
}

export function getHoverCommitHashCommands(documentUri: Uri, hash: string): Command[] {
	return [{
		title: `$(git-commit) ${getCommitShortHash(documentUri, hash)}`,
		tooltip: l10n.t('Open Commit'),
		command: 'git.viewCommit',
		arguments: [documentUri, hash, documentUri]
	}, {
		title: `$(copy)`,
		tooltip: l10n.t('Copy Commit Hash'),
		command: 'git.copyContentToClipboard',
		arguments: [hash]
	}] satisfies Command[];
}

export function processHoverRemoteCommands(commands: Command[], hash: string): Command[] {
	return commands.map(command => ({
		...command,
		arguments: [...command.arguments ?? [], hash]
	} satisfies Command));
}
