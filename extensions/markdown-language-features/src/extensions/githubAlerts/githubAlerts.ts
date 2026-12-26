/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type MarkdownIt from 'markdown-it';
import * as vscode from 'vscode';

/**
 * The markdown-it option that turns GitHub style alerts on.
 *
 * It is read while parsing so that the setting can change without recreating the engine.
 */
export interface GithubAlertsOptions {
	readonly githubAlerts?: boolean;
}

const alertTypes = ['note', 'tip', 'important', 'warning', 'caution'] as const;
type AlertType = typeof alertTypes[number];

function getAlertTitle(type: AlertType): string {
	switch (type) {
		case 'note': return vscode.l10n.t("Note");
		case 'tip': return vscode.l10n.t("Tip");
		case 'important': return vscode.l10n.t("Important");
		case 'warning': return vscode.l10n.t("Warning");
		case 'caution': return vscode.l10n.t("Caution");
	}
}

/**
 * Matches the marker on the first line of a blockquote, e.g. `[!NOTE]`.
 *
 * Like on GitHub, the marker has to be alone on its line.
 */
const alertMarker = /^\[!(note|tip|important|warning|caution)\][ \t]*(?:\r?\n|$)/i;

/**
 * Renders GitHub style alerts (`> [!NOTE]`) as alert boxes.
 *
 * This is GitHub Flavored Markdown syntax that other renderers show as a plain
 * blockquote, so it only applies when the `githubAlerts` option is set.
 */
export const pluginGithubAlerts: MarkdownIt.PluginSimple = (md): void => {
	md.core.ruler.after('block', 'github_alerts', state => {
		if (!(state.md.options as GithubAlertsOptions).githubAlerts) {
			return;
		}

		const tokens = state.tokens;
		for (let i = 0; i < tokens.length - 2; i++) {
			if (tokens[i].type !== 'blockquote_open') {
				continue;
			}

			const paragraphOpen = tokens[i + 1];
			const inline = tokens[i + 2];
			if (paragraphOpen.type !== 'paragraph_open' || inline.type !== 'inline') {
				continue;
			}

			// Block parsing can skip lines without emitting a token (e.g. a link reference definition),
			// so the paragraph has to start on the first line of the blockquote.
			const quoteLine = tokens[i].map?.[0];
			if (quoteLine === undefined || paragraphOpen.map?.[0] !== quoteLine) {
				continue;
			}

			const match = alertMarker.exec(inline.content);
			if (!match) {
				continue;
			}

			const type = match[1].toLowerCase() as AlertType;
			tokens[i].attrJoin('class', `markdown-alert markdown-alert-${type}`);

			// The marker is replaced by a title. What is left of the paragraph is the alert's body.
			inline.content = inline.content.slice(match[0].length);

			const markerLine = paragraphOpen.map?.[0];
			const markerLineCount = match[0].split('\n').length - 1;

			const titleOpen = new state.Token('paragraph_open', 'p', 1);
			titleOpen.attrSet('class', 'markdown-alert-title');
			titleOpen.block = true;
			if (markerLine !== undefined) {
				// Points at the marker line so that scroll sync and navigation keep working on the title
				titleOpen.map = [markerLine, markerLine + 1];
			}

			const title = new state.Token('inline', '', 0);
			title.content = getAlertTitle(type);
			title.children = [];
			title.block = true;

			const titleClose = new state.Token('paragraph_close', 'p', -1);
			titleClose.block = true;

			if (inline.content.length > 0) {
				// The body starts after the marker, so its source map has to skip the marker lines
				for (const token of [paragraphOpen, inline]) {
					if (token.map) {
						token.map = [token.map[0] + markerLineCount, token.map[1]];
					}
				}
				tokens.splice(i + 1, 0, titleOpen, title, titleClose);
			} else {
				// `> [!NOTE]` with nothing after it: the title replaces the emptied paragraph.
				tokens.splice(i + 1, 3, titleOpen, title, titleClose);
			}
			i += 3;
		}
	});
};
