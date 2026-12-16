/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Extracts the distinct `npm audit` commands, such as `npm audit fix` or
 * `npm audit fix --force`, that npm suggests in the output captured by the
 * `ms-vscode.npm-audit` terminal quick fix output matcher.
 */
export function getNpmAuditCommands(matchedText: string): string[] {
	const commands: string[] = [];
	for (const line of matchedText.split('\n')) {
		const match = line.match(/npm\s+audit(?:\s+[^\s]+)*/);
		if (match) {
			const command = match[0].replace(/`/g, '').trim();
			if (command && !commands.includes(command)) {
				commands.push(command);
			}
		}
	}
	return commands;
}
