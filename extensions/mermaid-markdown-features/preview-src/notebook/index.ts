/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import type MarkdownIt from 'markdown-it';
import mermaid from 'mermaid';
import type { RendererContext } from 'vscode-notebook-renderer';
import { extendMarkdownItWithMermaid } from '../../src/markdownMermaid/markdownIt';
import { buildMermaidConfig, loadExtensionConfig, registerMermaidAddons, renderMermaidBlocksInElement } from '../shared';
import { DiagramManager } from '../shared/diagramManager';
import { IDisposable } from '../shared/disposable';
import { placeSubgraphTitlesIn } from '../shared/subgraphTitles';
import { VsCodeMermaidThemeTracker } from '../shared/vsCodeTheme';

interface MarkdownItRenderer {
	extendMarkdownIt(fn: (md: MarkdownIt) => void): void;
}

export async function activate(ctx: RendererContext<void>) {
	const markdownItRenderer = await ctx.getRenderer('vscode.markdown-it-renderer') as MarkdownItRenderer | undefined;
	if (!markdownItRenderer) {
		throw new Error(`Could not load 'vscode.markdown-it-renderer'`);
	}

	const themeTracker = new VsCodeMermaidThemeTracker();
	mermaid.initialize(buildMermaidConfig(loadExtensionConfig(), themeTracker));
	await registerMermaidAddons();

	markdownItRenderer.extendMarkdownIt((md: MarkdownIt) => {
		extendMarkdownItWithMermaid(md, { languageIds: () => ['mermaid'] });

		const diagramManager = new DiagramManager(loadExtensionConfig());

		/** The diagrams of each rendered cell or output, by the id of its element. */
		const diagramsByElementId = new Map<string, IDisposable[]>();

		const render = md.renderer.render;
		md.renderer.render = function (tokens, options, env) {
			const result = render.call(this, tokens, options, env);
			const elementId = env?.outputItem.id;
			const shadowRoot = document.getElementById(elementId)?.shadowRoot;

			// This render replaces the diagrams of its element. Also clean up after elements that were removed.
			for (const [id, diagrams] of diagramsByElementId) {
				if (id === elementId || !document.getElementById(id)) {
					diagrams.forEach(diagram => diagram.dispose());
					diagramsByElementId.delete(id);
				}
			}

			// The active VS Code theme may have changed since the last render, so re-resolve
			// the theme variables before reinitializing mermaid for this batch of diagrams.
			const extensionConfig = loadExtensionConfig();
			themeTracker.refresh();
			mermaid.initialize(buildMermaidConfig(extensionConfig, themeTracker));
			diagramManager.updateConfig(extensionConfig);

			const temp = new DOMParser().parseFromString(result, 'text/html').body;
			renderMermaidBlocksInElement(temp, (mermaidContainer, content, _contentHash, isError) => {
				const liveEl = shadowRoot?.getElementById(mermaidContainer.id);
				if (liveEl) {
					liveEl.dataset.vscodeContext = mermaidContainer.dataset.vscodeContext ?? '';
					liveEl.innerHTML = content;
					if (!isError) {
						placeSubgraphTitlesIn(liveEl);
						const diagrams = diagramsByElementId.get(elementId) ?? [];
						diagrams.push(diagramManager.setup(liveEl.id, liveEl));
						diagramsByElementId.set(elementId, diagrams);
					}
				} else {
					console.warn('Could not find live element to render mermaid to');
				}
			}, new AbortController().signal);
			return temp.innerHTML;
		};
		return md;
	});
}
