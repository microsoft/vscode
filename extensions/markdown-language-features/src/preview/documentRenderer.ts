/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import type MarkdownIt from 'markdown-it';
import * as vscode from 'vscode';
import * as uri from 'vscode-uri';
import { ILogger } from '../logging';
import { MarkdownItEngine } from '../markdownEngine';
import { MarkdownContributionProvider } from '../markdownExtensions';
import { escapeAttribute, escapeHtml } from '../util/dom';
import { WebviewResourceProvider } from '../util/resources';
import { generateUuid } from '../util/uuid';
import { MarkdownPreviewConfiguration, MarkdownPreviewConfigurationManager } from './previewConfig';
import { ContentSecurityPolicyArbiter, MarkdownPreviewSecurityLevel } from './security';
import type { DiffScrollSyncData, MarkdownPreviewInnerChange, MarkdownPreviewLineChanges } from '../../types/previewMessaging';


/**
 * Strings used inside the markdown preview.
 *
 * Stored here and then injected in the preview so that they
 * can be localized using our normal localization process.
 */
const previewStrings = {
	cspAlertMessageText: vscode.l10n.t("Some content has been disabled in this document"),

	cspAlertMessageTitle: vscode.l10n.t("Potentially unsafe or insecure content has been disabled in the Markdown preview. Change the Markdown preview security setting to allow insecure content or enable scripts"),

	cspAlertMessageLabel: vscode.l10n.t("Content Disabled Security Warning"),
};

export interface MarkdownContentProviderOutput {
	html: string;
	containingImages: Set<string>;
}

export interface ImageInfo {
	readonly id: string;
	readonly width: number;
	readonly height: number;
}

export class MdDocumentRenderer {

	readonly #engine: MarkdownItEngine;
	readonly #context: Pick<vscode.ExtensionContext, 'extensionUri'>;
	readonly #cspArbiter: ContentSecurityPolicyArbiter;
	readonly #contributionProvider: MarkdownContributionProvider;
	readonly #logger: ILogger;

	constructor(
		engine: MarkdownItEngine,
		context: Pick<vscode.ExtensionContext, 'extensionUri'>,
		cspArbiter: ContentSecurityPolicyArbiter,
		contributionProvider: MarkdownContributionProvider,
		logger: ILogger
	) {
		this.#engine = engine;
		this.#context = context;
		this.#cspArbiter = cspArbiter;
		this.#contributionProvider = contributionProvider;
		this.#logger = logger;
		this.iconPath = {
			dark: vscode.Uri.joinPath(this.#context.extensionUri, 'media', 'preview-dark.svg'),
			light: vscode.Uri.joinPath(this.#context.extensionUri, 'media', 'preview-light.svg'),
		};
	}

	public readonly iconPath: { light: vscode.Uri; dark: vscode.Uri };

	public async renderDocument(
		markdownDocument: vscode.TextDocument,
		resourceProvider: WebviewResourceProvider,
		previewConfigurations: MarkdownPreviewConfigurationManager,
		initialLine: number | undefined,
		selectedLine: number | undefined,
		state: any | undefined,
		imageInfo: readonly ImageInfo[],
		lineChanges: MarkdownPreviewLineChanges | undefined,
		diffScrollSync: DiffScrollSyncData | undefined,
		token: vscode.CancellationToken
	): Promise<MarkdownContentProviderOutput> {
		const sourceUri = markdownDocument.uri;
		const config = previewConfigurations.loadAndCacheConfiguration(sourceUri);
		const initialData = {
			source: sourceUri.toString(),
			fragment: state?.fragment || markdownDocument.uri.fragment || undefined,
			line: initialLine,
			selectedLine,
			lineChanges,
			diffScrollSync,
			scrollPreviewWithEditor: config.scrollPreviewWithEditor,
			scrollEditorWithPreview: config.scrollEditorWithPreview,
			doubleClickToSwitchToEditor: config.doubleClickToSwitchToEditor,
			disableSecurityWarnings: this.#cspArbiter.shouldDisableSecurityWarnings(),
			webviewResourceRoot: resourceProvider.asWebviewUri(markdownDocument.uri).toString(),
		};

		this.#logger.trace('DocumentRenderer', `provideTextDocumentContent - ${markdownDocument.uri}`, initialData);

		// Content Security Policy
		const nonce = generateUuid();
		const csp = this.#getCsp(resourceProvider, sourceUri, nonce);

		const body = await this.renderBody(markdownDocument, resourceProvider, lineChanges);
		if (token.isCancellationRequested) {
			return { html: '', containingImages: new Set() };
		}

		const html = `<!DOCTYPE html>
			<html style="${escapeAttribute(this.#getSettingsOverrideStyles(config))}">
			<head>
				<meta http-equiv="Content-type" content="text/html;charset=UTF-8">
				<meta http-equiv="Content-Security-Policy" content="${escapeAttribute(csp)}">
				<meta id="vscode-markdown-preview-data"
					data-settings="${escapeAttribute(JSON.stringify(initialData))}"
					data-strings="${escapeAttribute(JSON.stringify(previewStrings))}"
					data-state="${escapeAttribute(JSON.stringify(state || {}))}"
					data-initial-md-content="${escapeAttribute(body.html)}">
				<script src="${this.#extensionResourcePath(resourceProvider, 'pre.js')}" nonce="${nonce}"></script>
				${this.#getStyles(resourceProvider, sourceUri, config, imageInfo)}
				<base href="${resourceProvider.asWebviewUri(markdownDocument.uri)}">
			</head>
			<body class="vscode-body ${config.scrollBeyondLastLine ? 'scrollBeyondLastLine' : ''} ${config.wordWrap ? 'wordWrap' : ''} ${config.markEditorSelection ? 'showEditorSelection' : ''}">
				${this.#getScripts(resourceProvider, nonce)}
			</body>
			</html>`;
		return {
			html,
			containingImages: body.containingImages,
		};
	}

	public async renderBody(
		markdownDocument: vscode.TextDocument,
		resourceProvider: WebviewResourceProvider,
		lineChanges?: MarkdownPreviewLineChanges,
	): Promise<MarkdownContentProviderOutput> {
		const innerChanges = lineChanges?.innerChanges;
		let input: vscode.TextDocument | string = markdownDocument;
		if (innerChanges?.length) {
			// The webview uses the CSS Custom Highlight API to highlight between each pair of markers.
			const tokens = await this.#engine.tokenize(markdownDocument);
			input = injectInnerChangeMarkers(markdownDocument.getText(), innerChanges, tokens);
		}

		const rendered = await this.#engine.render(input, resourceProvider);
		// The webview sets `dir="auto"` on the root after parsing: parsing content under a `dir="auto"`
		// ancestor is quadratic in Chromium and takes many seconds for large documents.
		const html = `<div class="markdown-body">${rendered.html}<div class="code-line" data-line="${markdownDocument.lineCount}"></div></div>`;
		return {
			html,
			containingImages: rendered.containingImages
		};
	}

	public renderFileNotFoundDocument(resource: vscode.Uri): string {
		const resourcePath = uri.Utils.basename(resource);
		const body = vscode.l10n.t('{0} cannot be found', resourcePath);
		return `<!DOCTYPE html>
			<html>
			<body class="vscode-body">
				${escapeHtml(body)}
			</body>
			</html>`;
	}

	#extensionResourcePath(resourceProvider: WebviewResourceProvider, mediaFile: string): string {
		const webviewResource = resourceProvider.asWebviewUri(
			vscode.Uri.joinPath(this.#context.extensionUri, 'media', mediaFile));
		return webviewResource.toString();
	}

	#fixHref(resourceProvider: WebviewResourceProvider, resource: vscode.Uri, href: string): string {
		if (!href) {
			return href;
		}

		if (href.startsWith('http:') || href.startsWith('https:') || href.startsWith('file:')) {
			return href;
		}

		// Assume it must be a local file
		if (href.startsWith('/') || /^[a-z]:\\/i.test(href)) {
			return resourceProvider.asWebviewUri(vscode.Uri.file(href)).toString();
		}

		// Use a workspace relative path if there is a workspace
		const root = vscode.workspace.getWorkspaceFolder(resource);
		if (root) {
			return resourceProvider.asWebviewUri(vscode.Uri.joinPath(root.uri, href)).toString();
		}

		// Otherwise look relative to the markdown file
		return resourceProvider.asWebviewUri(vscode.Uri.joinPath(uri.Utils.dirname(resource), href)).toString();
	}

	#computeCustomStyleSheetIncludes(resourceProvider: WebviewResourceProvider, resource: vscode.Uri, config: MarkdownPreviewConfiguration): string {
		if (!Array.isArray(config.styles)) {
			return '';
		}
		const out: string[] = [];
		for (const style of config.styles) {
			out.push(`<link rel="stylesheet" class="code-user-style" data-source="${escapeAttribute(style)}" href="${escapeAttribute(this.#fixHref(resourceProvider, resource, style))}" type="text/css" media="screen">`);
		}
		return out.join('\n');
	}

	#getSettingsOverrideStyles(config: MarkdownPreviewConfiguration): string {
		return [
			config.fontFamily ? `--markdown-font-family: ${config.fontFamily};` : '',
			isNaN(config.fontSize) ? '' : `--markdown-font-size: ${config.fontSize}px;`,
			isNaN(config.lineHeight) ? '' : `--markdown-line-height: ${config.lineHeight};`,
		].join(' ');
	}

	#getImageStabilizerStyles(imageInfo: readonly ImageInfo[]): string {
		if (!imageInfo.length) {
			return '';
		}

		let ret = '<style>\n';
		for (const imgInfo of imageInfo) {
			ret += `#${imgInfo.id}.loading {
					height: ${imgInfo.height}px;
					width: ${imgInfo.width}px;
				}\n`;
		}
		ret += '</style>\n';

		return ret;
	}

	#getStyles(resourceProvider: WebviewResourceProvider, resource: vscode.Uri, config: MarkdownPreviewConfiguration, imageInfo: readonly ImageInfo[]): string {
		const baseStyles: string[] = [];
		for (const resource of this.#contributionProvider.contributions.previewStyles) {
			baseStyles.push(`<link rel="stylesheet" type="text/css" href="${escapeAttribute(resourceProvider.asWebviewUri(resource))}">`);
		}

		return `${baseStyles.join('\n')}
			${this.#computeCustomStyleSheetIncludes(resourceProvider, resource, config)}
			${this.#getImageStabilizerStyles(imageInfo)}`;
	}

	#getScripts(resourceProvider: WebviewResourceProvider, nonce: string): string {
		const out: string[] = [];
		for (const script of this.#contributionProvider.contributions.previewScripts) {
			const type = script.type ? ` type="${escapeAttribute(script.type)}"` : '';
			out.push(`<script async${type}
				src="${escapeAttribute(resourceProvider.asWebviewUri(script.resource))}"
				nonce="${nonce}"
				charset="UTF-8"></script>`);
		}
		return out.join('\n');
	}

	#getCsp(
		provider: WebviewResourceProvider,
		resource: vscode.Uri,
		nonce: string
	): string {
		const rule = provider.cspSource.split(';')[0];
		switch (this.#cspArbiter.getSecurityLevelForResource(resource)) {
			case MarkdownPreviewSecurityLevel.AllowInsecureContent:
				return `default-src 'none'; img-src 'self' ${rule} http: https: data:; media-src 'self' ${rule} http: https: data:; script-src 'nonce-${nonce}'; style-src 'self' ${rule} 'unsafe-inline' http: https: data:; font-src 'self' ${rule} http: https: data:;`;

			case MarkdownPreviewSecurityLevel.AllowInsecureLocalContent:
				return `default-src 'none'; img-src 'self' ${rule} https: data: http://localhost:* http://127.0.0.1:*; media-src 'self' ${rule} https: data: http://localhost:* http://127.0.0.1:*; script-src 'nonce-${nonce}'; style-src 'self' ${rule} 'unsafe-inline' https: data: http://localhost:* http://127.0.0.1:*; font-src 'self' ${rule} https: data: http://localhost:* http://127.0.0.1:*;`;

			case MarkdownPreviewSecurityLevel.AllowScriptsAndAllContent:
				return ``;

			case MarkdownPreviewSecurityLevel.Strict:
			default:
				return `default-src 'none'; img-src 'self' ${rule} https: data:; media-src 'self' ${rule} https: data:; script-src 'nonce-${nonce}'; style-src 'self' ${rule} 'unsafe-inline' https: data:; font-src 'self' ${rule} https: data:;`;
		}
	}
}

/**
 * An odd run of backslashes would escape the opening `<` of a marker.
 */
function hasOddTrailingBackslashes(line: string, column: number): boolean {
	let start = column;
	while (line[start - 1] === '\\') {
		start--;
	}
	return (column - start) % 2 === 1;
}

/**
 * Uses the original block parse to locate text without changing the recognition of block syntax.
 */
function getInnerChangeContentColumns(lines: readonly string[], tokens: readonly MarkdownIt.Token[]): Map<number, readonly [start: number, end: number]> {
	const columns = new Map<number, readonly [start: number, end: number]>();
	const atxHeadingLines = new Set<number>();
	const noContent = [0, 0] as const;
	for (let index = 0; index < tokens.length; index++) {
		const { type, map, content, markup } = tokens[index];
		if (!map) {
			continue;
		}
		const [startLine, endLine] = map;
		switch (type) {
			case 'fence':
			case 'code_block':
			case 'hr':
				// Code renderers escape HTML spans, and these delimiters have no rendered text.
				for (let line = startLine; line < endLine; line++) {
					columns.set(line, noContent);
				}
				break;
			case 'heading_open':
				if (markup === '=' || markup === '-') {
					columns.set(endLine - 1, noContent);
				} else if (markup.startsWith('#')) {
					atxHeadingLines.add(startLine);
				}
				break;
			case 'blockquote_open':
				for (let line = startLine; line < endLine; line++) {
					if (/^[> \t]*$/.test(lines[line])) {
						columns.set(line, noContent);
					}
				}
				break;
			case 'list_item_open':
				columns.set(startLine, noContent);
				break;
			case 'inline': {
				const listItem = tokens[index - 2];
				const taskListStart = tokens[index - 1]?.type === 'paragraph_open' && listItem?.type === 'list_item_open' ? listItem.map?.[0] : undefined;
				const contentLines = content.split('\n');
				for (let line = startLine; line < endLine; line++) {
					const inlineLine = contentLines[line - startLine] ?? '';
					let lineContent = inlineLine.trim();
					if (line === taskListStart) {
						lineContent = lineContent.replace(/^\[[ xX]\](?:[ \t]+|$)/, '');
					}
					const sourceLine = atxHeadingLines.has(line) ? lines[line].replace(/[ \t]+#+[ \t]*$/, '') : lines[line];
					// The text can also occur in a block prefix, as in `1. 1`.
					const start = lineContent ? sourceLine.lastIndexOf(lineContent) : -1;
					// Leave the backslash of a hard break attached to the following newline.
					const hardBreak = line - startLine < contentLines.length - 1 && hasOddTrailingBackslashes(inlineLine, inlineLine.length);
					columns.set(line, start < 0 ? noContent : [start, start + lineContent.length - (hardBreak ? 1 : 0)]);
				}
				break;
			}
		}
	}
	return columns;
}

/**
 * Injects empty marker `<span>` elements into the markdown source text at inner change positions.
 */
function injectInnerChangeMarkers(text: string, innerChanges: readonly MarkdownPreviewInnerChange[], tokens: readonly MarkdownIt.Token[]): string {
	const lines = text.split(/\r\n?|\n/);
	const contentColumns = getInnerChangeContentColumns(lines, tokens);

	// Group inner changes by line
	const changesByLine = new Map<number, { index: number; change: MarkdownPreviewInnerChange }[]>();
	for (let i = 0; i < innerChanges.length; i++) {
		const change = innerChanges[i];
		let lineChanges = changesByLine.get(change.line);
		if (!lineChanges) {
			lineChanges = [];
			changesByLine.set(change.line, lineChanges);
		}
		lineChanges.push({ index: i, change });
	}

	for (const [lineNum, changes] of changesByLine) {
		if (lineNum < 0 || lineNum >= lines.length) {
			continue;
		}

		const line = lines[lineNum];
		if (/^[ \t]*$/.test(line)) {
			continue;
		}
		const [contentStart, contentEnd] = contentColumns.get(lineNum) ?? [0, line.length];

		// At a shared boundary, insert the later change's start before inserting the earlier change's end.
		changes.sort((a, b) => b.change.startColumn - a.change.startColumn);
		const markers: { column: number; text: string }[] = [];

		for (const { index, change } of changes) {
			let start = Math.max(change.startColumn, contentStart);
			let end = Math.min(change.endColumn, contentEnd);
			if (start >= end) {
				continue;
			}

			if (hasOddTrailingBackslashes(line, start)) {
				start--;
			}
			const endMarker = `<span data-diff-end="${index}"></span>`;
			let escapedBackslash = '';
			if (hasOddTrailingBackslashes(line, end)) {
				if (/[!-/:-@[-`{-~]/.test(line[end] ?? '')) {
					// Keep the backslash and the escaped punctuation together.
					end++;
				} else {
					// The backslash is literal. Escape it so that the marker doesn't consume it.
					escapedBackslash = '\\';
				}
			}
			markers.push({ column: end, text: escapedBackslash + endMarker }, { column: start, text: `<span data-diff-start="${index}"></span>` });
		}

		// Escapes can expand adjacent changes. Compute every column before modifying the line.
		markers.sort((a, b) => b.column - a.column);
		let markedLine = line;
		for (const { column, text } of markers) {
			markedLine = markedLine.slice(0, column) + text + markedLine.slice(column);
		}
		lines[lineNum] = markedLine;
	}

	return lines.join('\n');
}
