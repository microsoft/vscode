/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { stripVTControlCharacters } from 'util';
import type { IGitErrorData } from './git';

export function isGitHubFileSizeLimitError(stderr: string | undefined): boolean {
	return /^remote: error: (?:GH001: Large files detected\b|File .+; this exceeds GitHub's file size limit\b)/im.test(stripVTControlCharacters(stderr ?? ''));
}

export function getGitErrorHint(commandId: string, error: IGitErrorData): string | undefined {
	// Git forwards all hook output to stderr, including checks that passed before a failure.
	if (error.stderr && !error.stdout && commandId.startsWith('git.commit') && !commandId.startsWith('git.commitMessage')) {
		const lines = stripVTControlCharacters(error.stderr).split(/[\r\n]/);
		const failure = lines.find(line => /^\s*(?:fail(?:ed)?\b|error:\s*\S)/i.test(line) || /\.\.failed\b/i.test(line))
			?? lines.find(line => /^\s*(?:-\s*)?exit code:?\s+[1-9]\d*\b/i.test(line));
		if (failure) {
			return failure.replace(/^error: /i, '');
		}
	}

	const hintLines = (error.stderr || error.stdout || error.message || String(error))
		.replace(/^error: /mi, '')
		.replace(/^> husky.*$/mi, '')
		.split(/[\r\n]/)
		.filter(line => !!line);

	return error.stdout ? hintLines.at(-1) : hintLines[0];
}

/** Selects trusted, link-free fallback text when a plain notification could contain a link or command URI. */
export function getSafeNotificationMessage(message: string, fallbackMessage: string): string {
	return /\]\(|command:/i.test(message) ? fallbackMessage : message;
}
