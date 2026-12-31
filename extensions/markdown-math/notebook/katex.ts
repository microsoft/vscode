/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import markdownItKatex from '@vscode/markdown-it-katex';
import { ParseError, renderToString, type KatexOptions } from 'katex';
import type MarkdownIt from 'markdown-it';
import type { RendererContext } from 'vscode-notebook-renderer';

interface MarkdownItRenderer {
	extendMarkdownIt(fn: (md: MarkdownIt) => void): void;
}

const styleHref = import.meta.url.replace(/katex.js$/, 'katex.min.css');

export async function activate(ctx: RendererContext<void>) {
	const markdownItRenderer = await ctx.getRenderer('vscode.markdown-it-renderer') as MarkdownItRenderer | undefined;
	if (!markdownItRenderer) {
		throw new Error(`Could not load 'vscode.markdown-it-renderer'`);
	}

	// Add katex styles to be copied to shadow dom
	const link = document.createElement('link');
	link.rel = 'stylesheet';
	link.classList.add('markdown-style');
	link.href = styleHref;

	// Add same katex style to root document.
	// This is needed for the font to be loaded correctly inside the shadow dom.
	//
	// Seems like https://bugs.chromium.org/p/chromium/issues/detail?id=336876
	const linkHead = document.createElement('link');
	linkHead.rel = 'stylesheet';
	linkHead.href = styleHref;
	document.head.appendChild(linkHead);

	const style = document.createElement('style');
	style.textContent = `
		.katex-error {
			color: var(--vscode-editorError-foreground);
		}
		.katex-block {
			counter-reset: katexEqnNo mmlEqnNo;
		}
	`;

	// Put Everything into a template
	const styleTemplate = document.createElement('template');
	styleTemplate.classList.add('markdown-style');
	styleTemplate.content.appendChild(style);
	styleTemplate.content.appendChild(link);
	document.head.appendChild(styleTemplate);

	const katexOptions = {
		globalGroup: true,
		enableBareBlocks: true,
		enableFencedBlocks: true,
		enableMathInlineInHtml: true,
		enableMathBlockInHtml: true,
		macros: {},
	};
	markdownItRenderer.extendMarkdownIt(md => {
		md.use(markdownItKatex, katexOptions);

		const renderMarkdown = md.render;
		md.render = function (source, env) {
			if (env?.outputItem?.mime === 'text/latex') {
				const math = renderBareLatex(source.trim(), katexOptions);
				if (math !== undefined) {
					return math;
				}
			}
			return renderMarkdown.call(this, source, env);
		};
	});
}

function renderBareLatex(source: string, options: KatexOptions): string | undefined {
	if (!isStandaloneLeftRightPair(source)) {
		return undefined;
	}
	// Publish definitions to markdown-it only after the optional parse succeeds.
	const macros = { ...options.macros };
	try {
		const html = renderToString(source, { ...options, macros });
		options.macros = macros;
		return `<p>${html}</p>\n`;
	} catch (error) {
		if (!(error instanceof ParseError) && !(error instanceof RangeError)) {
			console.error('Error rendering bare LaTeX', error);
		}
		return undefined;
	}
}

function isStandaloneLeftRightPair(source: string): boolean {
	// %%latex also emits prose with embedded math. Match just one outer pair,
	// not separate pairs with prose between them; let KaTeX validate the math.
	const tokens = source.matchAll(/\\(?:[a-zA-Z@]+|.)|%[^\n]*|\S/gs);
	if (tokens.next().value?.[0] !== '\\left') {
		return false;
	}
	let depth = 1;
	let hasClosingDelimiter = false;
	for (const [token] of tokens) {
		if (token.startsWith('%')) {
			continue;
		}
		// Verbatim arguments can quote delimiter commands. Leave them to explicit math.
		if (hasClosingDelimiter || token === '$' || token === '\\verb') {
			return false;
		}
		if (depth === 0) {
			hasClosingDelimiter = true;
		} else if (token === '\\left') {
			depth++;
		} else if (token === '\\right') {
			depth--;
		}
	}
	return hasClosingDelimiter;
}
