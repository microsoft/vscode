/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import mermaid from 'mermaid';
import { buildMermaidConfig, createMermaidErrorElement, registerMermaidAddons, renderMermaidBlocksInElement } from '../shared';
import type { MermaidExtensionConfig } from '../shared/config';
import { placeSubgraphTitlesIn } from '../shared/subgraphTitles';
import { VsCodeMermaidThemeTracker } from '../shared/vsCodeTheme';
import { InteractiveFlowchartController } from './interactiveFlowchart';

export interface MermaidStringEdit {
	readonly offset: number;
	readonly length: number;
	readonly newText: string;
}

export interface MermaidEditorDisposable {
	dispose(): void;
}

export interface MermaidEditorClient {
	getContent(): unknown;
	getReadOnly(): boolean;
	onDidChangeContent(listener: (event?: { force?: boolean }) => void): MermaidEditorDisposable;
	onDidChangeReadOnly(listener: (event: { readOnly: boolean }) => void): MermaidEditorDisposable;
	applyStringEdits(edits: readonly MermaidStringEdit[]): void;
	reportSize(height: number): void;
}

export interface MermaidEditorMountOptions {
	readonly root: HTMLElement;
	readonly client: MermaidEditorClient;
	readonly extensionConfig: MermaidExtensionConfig;
	readonly observeThemeHead?: boolean;
}

export interface MermaidEditorMount extends MermaidEditorDisposable {
	readonly ready: Promise<void>;
	rerender(): Promise<void>;
}

let addonsPromise: Promise<void> | undefined;
function ensureMermaidAddons(): Promise<void> {
	addonsPromise ??= registerMermaidAddons();
	return addonsPromise;
}

/**
 * The Markdown editor injects the VS Code theme as CSS variables and a `color-scheme`, but not VS Code's
 * body classes, from which the theme tracker reads whether the theme is dark.
 */
export function applyThemeKind(): void {
	const dark = getComputedStyle(document.documentElement).colorScheme.split(/\s+/)[0] === 'dark';
	document.body.classList.toggle('vscode-dark', dark);
	document.body.classList.toggle('vscode-light', !dark);
}

/**
 * Mounts the Mermaid code block editor into `root`, wired to `client`.
 * Used both by the real VS Code Markdown editor webview (`index.ts`) and Component Explorer fixtures.
 */
export function mountMermaidEditor(options: MermaidEditorMountOptions): MermaidEditorMount {
	const { root, client, extensionConfig, observeThemeHead = true } = options;
	const themeTracker = new VsCodeMermaidThemeTracker();

	let reportedHeight: number | undefined;
	/**
	 * Reports the diagram's natural height, which depends on the frame width but not on its height. Measured at the
	 * full frame width: a scrollbar would narrow the diagram and shrink the height, so the frame would keep it.
	 */
	const reportSize = () => {
		const diagram = root.firstElementChild;
		if (!diagram) {
			return;
		}
		const svg = diagram.querySelector('svg');
		const viewBox = svg?.viewBox.baseVal;
		const height = Math.ceil(Math.round(100 * (svg && viewBox && viewBox.width > 0
			? Math.min(parseFloat(svg.style.maxWidth) || viewBox.width, document.documentElement.clientWidth) * viewBox.height / viewBox.width
			: diagram.getBoundingClientRect().height)) / 100);
		if (height > 0 && height !== reportedHeight) {
			reportedHeight = height;
			client.reportSize(height);
		}
	};
	const sizeObserver = new ResizeObserver(reportSize);
	sizeObserver.observe(document.documentElement);

	let currentRender: AbortController | undefined;
	let lastDiagram: HTMLElement | undefined;
	let lastSource: string | undefined;
	let disposed = false;

	const interactive = new InteractiveFlowchartController({
		applyEdits: edits => {
			// Guard against stale SVG controls writing offsets computed from an older source snapshot.
			if (typeof lastSource !== 'string' || client.getContent() !== lastSource || client.getReadOnly()) {
				return;
			}
			client.applyStringEdits(edits);
		},
		isReadOnly: () => client.getReadOnly(),
	});

	const syncInteractive = () => {
		if (!extensionConfig.interactiveEditing || client.getReadOnly() || !lastDiagram || typeof lastSource !== 'string' || client.getContent() !== lastSource || lastDiagram.querySelector('.mermaid-error')) {
			interactive.detach();
			return;
		}
		interactive.attach(lastDiagram, lastSource);
	};

	const render = async (): Promise<void> => {
		await ensureMermaidAddons();
		if (disposed) {
			return;
		}
		currentRender?.abort();
		const abort = currentRender = new AbortController();
		const content = client.getContent();
		themeTracker.refresh();
		mermaid.initialize({ ...buildMermaidConfig(extensionConfig, themeTracker), maxTextSize: extensionConfig.maxTextSize });

		// Render detached and swap in the result, so the previous diagram stays visible while rendering.
		const diagram = document.createElement('div');
		diagram.className = 'mermaid';
		diagram.textContent = typeof content === 'string' ? content : '';
		const staging = document.createElement('div');
		staging.append(diagram);
		root.setAttribute('aria-busy', 'true');
		try {
			await renderMermaidBlocksInElement(staging, (element, html, _contentHash, isError) => {
				element.innerHTML = html;
				if (!isError) {
					placeSubgraphTitlesIn(element);
				}
			}, abort.signal);
		} catch (error) {
			if (abort.signal.aborted) {
				return;
			}
			if (!diagram.hasChildNodes()) {
				diagram.replaceChildren(createMermaidErrorElement(error));
			}
		}
		if (abort.signal.aborted || disposed) {
			return;
		}
		// Like the preview: natural width (at most the frame width), height following the aspect ratio.
		diagram.querySelector('svg')?.removeAttribute('height');
		diagram.querySelector('.mermaid-error')?.setAttribute('role', 'alert');
		root.replaceChildren(diagram);
		root.setAttribute('aria-busy', 'false');
		reportSize();
		if (typeof content === 'string' && client.getContent() === content) {
			lastDiagram = diagram;
			lastSource = content;
		} else {
			lastDiagram = undefined;
			lastSource = undefined;
		}
		syncInteractive();
	};

	const contentListener = client.onDidChangeContent(event => {
		// Invalidate interactive controls synchronously so stale SVG offsets cannot write against newer source.
		lastDiagram = undefined;
		lastSource = undefined;
		if (event?.force) {
			// Frame was reused for a newly bound logical editor: clear selection and re-report height.
			interactive.detach();
			reportedHeight = undefined;
		} else {
			// Same-document update (e.g. local drag-to-connect/create): suspend bindings without discarding selection.
			interactive.suspend();
		}
		void render();
	});
	const readOnlyListener = client.onDidChangeReadOnly(() => { syncInteractive(); });

	let themeObserver: MutationObserver | undefined;
	if (observeThemeHead) {
		themeObserver = new MutationObserver(() => {
			applyThemeKind();
			if (themeTracker.refresh()) {
				void render();
			}
		});
		themeObserver.observe(document.head, { subtree: true, childList: true, characterData: true });
	}

	const ready = render();

	return {
		ready,
		rerender: render,
		dispose: () => {
			disposed = true;
			currentRender?.abort();
			interactive.dispose();
			contentListener.dispose();
			readOnlyListener.dispose();
			themeObserver?.disconnect();
			sizeObserver.disconnect();
		},
	};
}
