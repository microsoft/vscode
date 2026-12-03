/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

export function getPageColors(classList: Pick<DOMTokenList, 'contains'>, background: string, foreground: string): { background: string; foreground: string } | undefined {
	return classList.contains('vscode-high-contrast') ? { background, foreground } : undefined;
}
