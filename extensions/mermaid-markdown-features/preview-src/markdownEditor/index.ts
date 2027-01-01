/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import { WebEditorClient } from '@vscode/web-editors';
import { createMermaidErrorElement, loadExtensionConfig } from '../shared';
import { applyThemeKind, mountMermaidEditor } from './mermaidEditorView';

// Renders one `mermaid` code block inside the Markdown editor, like the Markdown preview renders it.

const root = document.querySelector('main')!;
const extensionConfig = loadExtensionConfig();

async function main(): Promise<void> {
	applyThemeKind();
	const client = await WebEditorClient.connect({ connection: 'windowParent' });

	const editor = mountMermaidEditor({
		root,
		extensionConfig,
		client: {
			getContent: () => client.getContent(),
			getReadOnly: () => client.getReadOnly(),
			onDidChangeContent: listener => client.onDidChangeContent(listener),
			onDidChangeReadOnly: listener => client.onDidChangeReadOnly(listener),
			applyStringEdits: edits => {
				if (edits.length > 0) {
					// `@vscode/web-editors` applies `stringEdits` sequentially in array order; sort descending by
					// offset so non-overlapping original-document edits never shift later offsets.
					const ordered = [...edits].sort((a, b) => b.offset - a.offset);
					client.applyEdits([{ kind: 'stringEdits', path: [], stringEdits: ordered }]);
				}
			},
			reportSize: height => client.reportSize(height),
		},
	});

	window.addEventListener('pagehide', () => {
		editor.dispose();
		client.dispose();
	}, { once: true });

	await editor.ready;
}

void main().catch(error => {
	console.error('Mermaid code block editor failed', error);
	const message = createMermaidErrorElement(error);
	message.setAttribute('role', 'alert');
	root.replaceChildren(message);
	root.setAttribute('aria-busy', 'false');
});
