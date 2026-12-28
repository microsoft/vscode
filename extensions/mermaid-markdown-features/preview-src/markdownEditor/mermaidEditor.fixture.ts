/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { defineFixture, defineFixtureGroup } from '@vscode/component-explorer';
import { z } from 'zod';
import { mermaidEditorBaseCss } from '../../src/markdownEditor/editorHtml';
import { defaultExtensionConfig } from '../shared';
import { mountMermaidEditor, type MermaidStringEdit } from './mermaidEditorView';

const fixtureInputSchema = z.object({
	theme: z.enum(['dark', 'light']).default('dark'),
	readOnly: z.boolean().default(true),
	showSource: z.boolean().default(false),
});

const THEME_VARS = {
	light: {
		'--vscode-editor-background': '#ffffff',
		'--vscode-editorWidget-background': '#f8f8f8',
		'--vscode-editorWidget-border': '#d4d4d4',
		'--vscode-editor-foreground': '#3b3b3b',
		'--vscode-foreground': '#3b3b3b',
		'--vscode-focusBorder': '#007fd4',
		'--vscode-input-background': '#ffffff',
		'--vscode-input-foreground': '#1f1f1f',
		'--vscode-button-background': '#007fd4',
		'--vscode-button-foreground': '#ffffff',
		'--vscode-toolbar-hoverBackground': 'rgba(184, 184, 184, 0.31)',
		'--vscode-errorForeground': '#f85149',
		'--vscode-font-family': 'system-ui, -apple-system, Segoe UI, sans-serif',
		colorScheme: 'light',
	},
	dark: {
		'--vscode-editor-background': '#1f1f1f',
		'--vscode-editorWidget-background': '#252526',
		'--vscode-editorWidget-border': '#454545',
		'--vscode-editor-foreground': '#cccccc',
		'--vscode-foreground': '#cccccc',
		'--vscode-focusBorder': '#007fd4',
		'--vscode-input-background': '#3c3c3c',
		'--vscode-input-foreground': '#cccccc',
		'--vscode-button-background': '#0e639c',
		'--vscode-button-foreground': '#ffffff',
		'--vscode-toolbar-hoverBackground': 'rgba(90, 93, 94, 0.31)',
		'--vscode-errorForeground': '#f85149',
		'--vscode-font-family': 'system-ui, -apple-system, Segoe UI, sans-serif',
		colorScheme: 'dark',
	},
} as const;

function applyEdits(text: string, edits: readonly MermaidStringEdit[]): string {
	const sorted = [...edits].sort((a, b) => b.offset - a.offset);
	let result = text;
	for (const edit of sorted) {
		result = result.slice(0, edit.offset) + edit.newText + result.slice(edit.offset + edit.length);
	}
	return result;
}

interface MermaidFixtureOptions {
	readonly source: string;
	readonly defaultReadOnly: boolean;
	readonly defaultShowSource?: boolean;
	readonly description: string;
}

function createMermaidFixture(options: MermaidFixtureOptions) {
	const schema = z.object({
		theme: z.enum(['dark', 'light']).default('dark'),
		readOnly: z.boolean().default(options.defaultReadOnly),
		showSource: z.boolean().default(options.defaultShowSource ?? false),
	});

	return defineFixture({
		inputSchema: schema,
		labels: ['mermaid', options.defaultReadOnly ? 'readonly' : 'interactive'],
		expectedVisualDescriptions: [options.description],
		render(container, context) {
			const { addDisposable, input } = context;
			const vars = THEME_VARS[input.theme];

			document.body.classList.toggle('vscode-dark', input.theme === 'dark');
			document.body.classList.toggle('vscode-light', input.theme === 'light');
			for (const [k, v] of Object.entries(vars)) {
				if (k === 'colorScheme') {
					document.documentElement.style.colorScheme = v;
				} else {
					document.documentElement.style.setProperty(k, v);
				}
			}

			if (!document.getElementById('mme-fixture-base-styles')) {
				const baseStyle = document.createElement('style');
				baseStyle.id = 'mme-fixture-base-styles';
				baseStyle.textContent = mermaidEditorBaseCss;
				document.head.appendChild(baseStyle);
			}

			container.style.boxSizing = 'border-box';
			container.style.width = '820px';
			container.style.padding = '16px';
			container.style.background = 'var(--vscode-editor-background)';
			container.style.color = 'var(--vscode-editor-foreground)';
			container.style.fontFamily = 'var(--vscode-font-family)';

			const wrapper = document.createElement('div');
			wrapper.style.display = 'flex';
			wrapper.style.flexDirection = 'column';
			wrapper.style.gap = '12px';

			const diagramHost = document.createElement('main');
			diagramHost.style.display = 'flex';
			diagramHost.style.minHeight = '120px';
			diagramHost.style.width = '100%';
			wrapper.appendChild(diagramHost);

			const sourceArea = document.createElement('textarea');
			sourceArea.value = options.source;
			sourceArea.spellcheck = false;
			sourceArea.rows = Math.max(5, options.source.split('\n').length + 1);
			sourceArea.style.display = input.showSource ? 'block' : 'none';
			sourceArea.style.width = '100%';
			sourceArea.style.boxSizing = 'border-box';
			sourceArea.style.padding = '10px 12px';
			sourceArea.style.borderRadius = '6px';
			sourceArea.style.border = '1px solid var(--vscode-editorWidget-border)';
			sourceArea.style.background = 'var(--vscode-editorWidget-background)';
			sourceArea.style.color = 'var(--vscode-editor-foreground)';
			sourceArea.style.fontFamily = 'ui-monospace, SFMono-Regular, Consolas, monospace';
			sourceArea.style.fontSize = '12.5px';
			sourceArea.style.lineHeight = '1.5';
			wrapper.appendChild(sourceArea);

			container.appendChild(wrapper);

			let currentSource = options.source;
			const currentReadOnly = input.readOnly;
			const contentListeners = new Set<() => void>();
			const readOnlyListeners = new Set<(e: { readOnly: boolean }) => void>();

			const mounted = mountMermaidEditor({
				root: diagramHost,
				extensionConfig: {
					...defaultExtensionConfig,
					interactiveEditing: !options.defaultReadOnly,
				},
				observeThemeHead: false,
				client: {
					getContent: () => currentSource,
					getReadOnly: () => currentReadOnly,
					onDidChangeContent: listener => {
						contentListeners.add(listener);
						return { dispose: () => contentListeners.delete(listener) };
					},
					onDidChangeReadOnly: listener => {
						readOnlyListeners.add(listener);
						return { dispose: () => readOnlyListeners.delete(listener) };
					},
					applyStringEdits: edits => {
						if (currentReadOnly || edits.length === 0) {
							return;
						}
						currentSource = applyEdits(currentSource, edits);
						sourceArea.value = currentSource;
						for (const listener of contentListeners) {
							listener();
						}
					},
					reportSize: () => { },
				},
			});
			addDisposable(mounted);

			const onSourceInput = () => {
				currentSource = sourceArea.value;
				for (const listener of contentListeners) {
					listener();
				}
			};
			sourceArea.addEventListener('input', onSourceInput);
			addDisposable({
				dispose: () => {
					sourceArea.removeEventListener('input', onSourceInput);
				},
			});

			return { ready: mounted.ready };
		},
	});
}

const FLOWCHART_BASIC = [
	'flowchart LR',
	'  Source[Markdown Source] --> Parse[Parse AST]',
	'  Parse -->|valid| Render[Render SVG]',
	'  Parse -.->|error| Error[Show Error]',
	'',
].join('\n');

const FLOWCHART_SUBGRAPHS = [
	'flowchart TD',
	'  Input[User Gesture] --> Overlay[Interactive Overlay]',
	'  subgraph Patcher[Surgical Source Patcher]',
	'    Overlay --> Ast[Flowchart AST]',
	'    Ast -->|StringEdit| Sync[WebEditorClient]',
	'  end',
	'  Sync ==> Doc[Markdown Document]',
	'',
].join('\n');

const SEQUENCE_DIAGRAM = [
	'sequenceDiagram',
	'  participant User',
	'  participant Editor',
	'  User->>Editor: Double-click node',
	'  Editor-->>User: Inline label input',
	'',
].join('\n');

const INVALID_DIAGRAM = 'not a valid mermaid diagram\n';

export default defineFixtureGroup({
	path: 'mermaid/editor',
	inputSchema: fixtureInputSchema,
	expectedVisualDescriptions: 'Mermaid code block editor fixtures covering read-only and edit modes.',
}, {
	'Read-only: Basic flowchart': createMermaidFixture({
		source: FLOWCHART_BASIC,
		defaultReadOnly: true,
		description: 'Read-only left-to-right flowchart rendered identically to baseline.',
	}),
	'Read-only: Flowchart with subgraph': createMermaidFixture({
		source: FLOWCHART_SUBGRAPHS,
		defaultReadOnly: true,
		description: 'Read-only top-down flowchart with a subgraph rendered identically to baseline.',
	}),
	'Read-only: Sequence diagram': createMermaidFixture({
		source: SEQUENCE_DIAGRAM,
		defaultReadOnly: true,
		description: 'Read-only sequence diagram rendered identically to baseline.',
	}),
	'Read-only: Syntax error': createMermaidFixture({
		source: INVALID_DIAGRAM,
		defaultReadOnly: true,
		description: 'Read-only invalid diagram showing the Mermaid error message.',
	}),
	'Edit mode: Basic flowchart': createMermaidFixture({
		source: FLOWCHART_BASIC,
		defaultReadOnly: false,
		defaultShowSource: true,
		description: 'Edit-mode left-to-right flowchart with live Mermaid source textarea.',
	}),
	'Edit mode: Flowchart with subgraph': createMermaidFixture({
		source: FLOWCHART_SUBGRAPHS,
		defaultReadOnly: false,
		defaultShowSource: true,
		description: 'Edit-mode top-down flowchart with subgraph and live Mermaid source textarea.',
	}),
});
