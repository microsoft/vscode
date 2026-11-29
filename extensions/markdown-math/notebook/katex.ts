/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import { ParseError, renderToString, type KatexOptions } from 'katex';
import type * as markdownIt from 'markdown-it';
import type { RendererContext } from 'vscode-notebook-renderer';

const styleHref = import.meta.url.replace(/katex.js$/, 'katex.min.css');

export async function activate(ctx: RendererContext<void>) {
	const markdownItRenderer = (await ctx.getRenderer('vscode.markdown-it-renderer')) as undefined | any;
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

	const katex = require('@vscode/markdown-it-katex').default;
	const macros = {};
	markdownItRenderer.extendMarkdownIt((md: markdownIt.MarkdownIt) => {
		md.use(katex, {
			globalGroup: true,
			enableBareBlocks: true,
			enableFencedBlocks: true,
			macros,
		});

		const renderMarkdown = md.render;
		md.render = function (source, env) {
			if (env?.outputItem?.mime === 'text/latex') {
				const math = renderBareLatex(source.trim(), macros);
				if (math !== undefined) {
					return math;
				}
			}
			return renderMarkdown.call(this, source, env);
		};
	});
}

function renderBareLatex(source: string, macros: KatexOptions['macros']): string | undefined {
	// IPython's Latex can emit a standalone \left ... \right pair, but %%latex
	// also emits prose with embedded math. Don't consume prose between two pairs.
	const pair = /^\\left\b[^$]*?\\right\b\s*(?:\\[a-zA-Z]+|\\?\S)/.exec(source);
	if (pair?.[0] !== source) {
		return undefined;
	}
	try {
		// A failed parse must not change the macros seen by subsequent outputs.
		return `<p>${renderToString(source, { macros: { ...macros } })}</p>\n`;
	} catch (error) {
		if (!(error instanceof ParseError) && !(error instanceof RangeError)) {
			throw error;
		}
		return undefined;
	}
}
