/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { LanguageModelCache, getLanguageModelCache } from '../languageModelCache.js';
import { DocumentSymbol, Stylesheet, LanguageService as CSSLanguageService } from 'vscode-css-languageservice';
import { LanguageMode, Workspace, Color, TextDocument, Position, Range, CompletionList, DocumentContext, Diagnostic } from './languageModes.js';
import { HTMLDocumentRegions, CSS_STYLE_RULE } from './embeddedSupport.js';
import { isEOL } from '../utils/strings.js';

/** Skip blank lines and closing tag indentation, preserving significant spaces on the last CSS line. */
function getStyleContentEnd(content: string): number {
	let end = content.length;
	for (let i = end - 1; i >= 0; i--) {
		if (isEOL(content, i)) {
			end = i;
		} else if (content[i] !== ' ' && content[i] !== '\t') {
			break;
		}
	}
	return end;
}

/** Collect only parsed keyframe headers, including those nested in at-rules such as @media. */
function collectKeyframes(css: TextDocument, symbols: DocumentSymbol[], start: number, keyframes: Map<number, string>) {
	for (const symbol of symbols) {
		const offset = css.offsetAt(symbol.range.start);
		if (css.getText()[offset] === '@') {
			const header = css.getText(Range.create(symbol.range.start, symbol.selectionRange.end));
			if (/^@(?:-\w+-)?keyframes\b/i.test(header)) {
				keyframes.set(start + offset, header);
			}
		}
		if (symbol.children) {
			collectKeyframes(css, symbol.children, start, keyframes);
		}
	}
}

function isPrefixDiagnostic(diagnostic: Diagnostic) {
	return diagnostic.code === 'vendorPrefix' || diagnostic.code === 'compatibleVendorPrefixes';
}

export function getCSSMode(cssLanguageService: CSSLanguageService, documentRegions: LanguageModelCache<HTMLDocumentRegions>, workspace: Workspace): LanguageMode {
	const embeddedCSSDocuments = getLanguageModelCache<TextDocument>(10, 60, document => documentRegions.get(document).getEmbeddedDocument('css'));
	const cssStylesheets = getLanguageModelCache<Stylesheet>(10, 60, document => cssLanguageService.parseStylesheet(document));

	return {
		getId() {
			return 'css';
		},
		async doValidation(document: TextDocument, settings = workspace.settings) {
			// Parse each region separately so a missing brace cannot consume later styles or the HTML padding.
			const diagnostics: Diagnostic[] = [];
			const regions = documentRegions.get(document).getEmbeddedRegions('css');
			const keyframes = new Map<number, string>();
			for (const region of regions) {
				const { prefix, content, suffix } = region;
				const css = TextDocument.create(document.uri, 'css', document.version, prefix + content + suffix);
				const stylesheet = cssLanguageService.parseStylesheet(css);
				const contentEnd = !suffix && region.end < document.getText().length ? getStyleContentEnd(content) : content.length;
				if (regions.length > 1 && !prefix && /keyframes/i.test(content)) {
					collectKeyframes(css, cssLanguageService.findDocumentSymbols2(css, stylesheet), region.start, keyframes);
				}
				const positionInHTML = (position: Position) => {
					// The selector and braces added for style attributes have no corresponding HTML text.
					const offset = css.offsetAt(position) - prefix.length;
					return document.positionAt(region.start + Math.max(0, Math.min(offset, contentEnd)));
				};
				for (const diagnostic of cssLanguageService.doValidation(css, stylesheet, settings?.css)) {
					const { start, end } = diagnostic.range;
					diagnostics.push({ ...diagnostic, range: Range.create(positionInHTML(start), positionInHTML(end)) });
				}
			}
			// Only keyframe prefix checks span style elements. Lint the parsed headers together
			// without letting a broken rule or comment in one region swallow the next.
			const isKeyframePrefix = (d: Diagnostic) => isPrefixDiagnostic(d) && keyframes.has(document.offsetAt(d.range.start));
			if (keyframes.size > 1 && diagnostics.some(isKeyframePrefix)) {
				const offsets = new Map<number, number>();
				let text = '';
				for (const [offset, header] of keyframes) {
					offsets.set(text.length, offset);
					text += header + ' {}\n';
				}
				const css = TextDocument.create(document.uri, 'css', document.version, text);
				const result = diagnostics.filter(d => !isKeyframePrefix(d));
				for (const diagnostic of cssLanguageService.doValidation(css, cssLanguageService.parseStylesheet(css), settings?.css)) {
					const start = css.offsetAt(diagnostic.range.start);
					const offset = offsets.get(start);
					if (offset !== undefined && isPrefixDiagnostic(diagnostic)) {
						const end = offset + css.offsetAt(diagnostic.range.end) - start;
						result.push({ ...diagnostic, range: Range.create(document.positionAt(offset), document.positionAt(end)) });
					}
				}
				return result;
			}
			return diagnostics;
		},
		async doComplete(document: TextDocument, position: Position, documentContext: DocumentContext, _settings = workspace.settings) {
			const embedded = embeddedCSSDocuments.get(document);
			const stylesheet = cssStylesheets.get(embedded);
			return cssLanguageService.doComplete2(embedded, position, stylesheet, documentContext, _settings?.css?.completion) || CompletionList.create();
		},
		async doHover(document: TextDocument, position: Position, settings = workspace.settings) {
			const embedded = embeddedCSSDocuments.get(document);
			return cssLanguageService.doHover(embedded, position, cssStylesheets.get(embedded), settings?.css?.hover);
		},
		async findDocumentHighlight(document: TextDocument, position: Position) {
			const embedded = embeddedCSSDocuments.get(document);
			return cssLanguageService.findDocumentHighlights(embedded, position, cssStylesheets.get(embedded));
		},
		async findDocumentSymbols(document: TextDocument) {
			const embedded = embeddedCSSDocuments.get(document);
			return cssLanguageService.findDocumentSymbols(embedded, cssStylesheets.get(embedded)).filter(s => s.name !== CSS_STYLE_RULE);
		},
		async findDefinition(document: TextDocument, position: Position) {
			const embedded = embeddedCSSDocuments.get(document);
			return cssLanguageService.findDefinition(embedded, position, cssStylesheets.get(embedded));
		},
		async findReferences(document: TextDocument, position: Position) {
			const embedded = embeddedCSSDocuments.get(document);
			return cssLanguageService.findReferences(embedded, position, cssStylesheets.get(embedded));
		},
		async findDocumentColors(document: TextDocument) {
			const embedded = embeddedCSSDocuments.get(document);
			return cssLanguageService.findDocumentColors(embedded, cssStylesheets.get(embedded));
		},
		async getColorPresentations(document: TextDocument, color: Color, range: Range) {
			const embedded = embeddedCSSDocuments.get(document);
			return cssLanguageService.getColorPresentations(embedded, cssStylesheets.get(embedded), color, range);
		},
		async getFoldingRanges(document: TextDocument) {
			const embedded = embeddedCSSDocuments.get(document);
			return cssLanguageService.getFoldingRanges(embedded, {});
		},
		async getSelectionRange(document: TextDocument, position: Position) {
			const embedded = embeddedCSSDocuments.get(document);
			return cssLanguageService.getSelectionRanges(embedded, [position], cssStylesheets.get(embedded))[0];
		},
		onDocumentRemoved(document: TextDocument) {
			embeddedCSSDocuments.onDocumentRemoved(document);
			cssStylesheets.onDocumentRemoved(document);
		},
		dispose() {
			embeddedCSSDocuments.dispose();
			cssStylesheets.dispose();
		}
	};
}
