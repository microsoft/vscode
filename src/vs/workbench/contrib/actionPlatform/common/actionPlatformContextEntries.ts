/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

export interface IActionPlatformContextEntry {
	readonly id: string;
	readonly title: string;
	readonly body: string;
	readonly tags: readonly string[];
	readonly updated_at: string;
}

export interface IActionPlatformContextEntries {
	readonly items: readonly IActionPlatformContextEntry[];
	readonly can_write?: boolean;
	readonly can_delete?: boolean;
}

export function contextDocument(entry: IActionPlatformContextEntry): string {
	const tags = entry.tags.length ? `\n\n${entry.tags.map(tag => `\`${tag}\``).join(' ')}` : '';

	return `# ${entry.title}${tags}\n\n${entry.body.trim()}\n`;
}
