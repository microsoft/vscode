/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'assert';
import 'mocha';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import { HubRpcConnection } from '@vscode/hubrpc';
import { WebEditorClient } from '@vscode/web-editors';
import { MarkdownContributions } from '../markdownExtensions';
import { MarkdownEditorProvider } from '../preview/markdownEditorProvider';
import { markdownEditorHost, markdownEditorRenderer, type MarkdownEditorHost, type MarkdownEditorRenderer } from '../preview/markdownEditorProtocol';
import { MarkdownEditorRpcTransport } from '../preview/markdownEditorRpc';
import { MdLinkOpener } from '../util/openDocumentLink';

suite('Markdown editor bridge', () => {
	test('syncs the document changed before ready and maps navigation and selection offsets', async () => {
		const document = await vscode.workspace.openTextDocument({ language: 'markdown', content: 'initial\r\ncontent' });
		const panel = new TestPanel();
		const state = new TestMemento();
		const provider = createProvider(state);
		const cancellation = new vscode.CancellationTokenSource();
		let connection: ReturnType<typeof connectRenderer> | undefined;
		try {
			await provider.resolveCustomTextEditor(document, panel, cancellation.token);
			const secret = /name="vscode-markdown-editor-message-secret" content="([^"]+)"/.exec(panel.webview.html)?.[1];
			assert.ok(secret);
			await replaceDocument(document, 'changed\r\nbefore-ready');
			const navigation = provider.resolveCustomTextEditorNavigation(document, panel, cancellation.token);
			const navigationBeforeReady = navigation.revealRange(new vscode.Range(1, 0, 1, 6), { preserveFocus: true }, cancellation.token);
			assert.strictEqual(panel.webview.sent.length, 0, 'do not start requests before the renderer is listening');
			connection = connectRenderer(panel, secret);
			const { host, client, reveals } = connection;
			await host.ready({});
			await until(() => client.getContent() === 'changed\r\nbefore-ready', () => client.getContent());
			await navigationBeforeReady;
			assert.deepStrictEqual(reveals, [{ start: 9, endExclusive: 15, version: client.version, revision: 0, preserveFocus: true }]);

			// The editor inserts the document's line break.
			type(client, 0, '\r\n');
			type(client, 2, 'x');
			await until(() => document.getText() === '\r\nxchanged\r\nbefore-ready', () => [document.getText(), client.getContent()]);
			await host.selectionChanged({ version: client.version, selection: { anchor: 2, active: 10 } });
			assert.deepStrictEqual(navigation.selection, new vscode.Selection(1, 0, 1, 8));

			await replaceDocument(document, 'external\r\n');
			await until(() => client.getContent() === 'external\r\n', () => [document.getText(), client.getContent()]);
			await host.setReadonly({ readonly: false });
			assert.deepStrictEqual(Array.from(state.values), [['markdown.editor.readonly', false]]);
		} finally {
			panel.dispose();
			connection?.dispose();
			provider.dispose();
			cancellation.dispose();
		}
	});

	test('keeps typing and external edits that happen at the same time', async () => {
		const document = await vscode.workspace.openTextDocument({ language: 'markdown', content: 'one\r\ntwo' });
		const panel = new TestPanel();
		const provider = createProvider(new TestMemento());
		const cancellation = new vscode.CancellationTokenSource();
		let connection: ReturnType<typeof connectRenderer> | undefined;
		try {
			await provider.resolveCustomTextEditor(document, panel, cancellation.token);
			const secret = /name="vscode-markdown-editor-message-secret" content="([^"]+)"/.exec(panel.webview.html)?.[1];
			assert.ok(secret);
			connection = connectRenderer(panel, secret);
			const { host, client } = connection;
			await host.ready({});
			await until(() => client.getContent() === 'one\r\ntwo');

			// The external edit lands while the typing is on its way, so writing the typing is rejected and rebased.
			const external = new vscode.WorkspaceEdit();
			external.insert(document.uri, new vscode.Position(0, 0), '# ');
			external.insert(document.uri, new vscode.Position(1, 3), ' external');
			const applied = vscode.workspace.applyEdit(external);
			type(client, 3, ' typed');
			type(client, 0, 'a\r\nb');
			assert.ok(await applied);
			type(client, String(client.getContent()).length, '!');

			// Both sides converge, and neither the typing nor the external edit is lost.
			await until(() => document.getText().includes('!') && client.getContent() === document.getText(), () => [client.getContent(), document.getText()]);
			const text = document.getText();
			assert.deepStrictEqual(['# ', ' external', ' typed', 'a\r\nb', '!'].filter(part => !text.includes(part)), []);
		} finally {
			panel.dispose();
			connection?.dispose();
			provider.dispose();
			cancellation.dispose();
		}
	});

	test('gives the editor the line breaks VS Code converted its writes to', async () => {
		const document = await vscode.workspace.openTextDocument({ language: 'markdown', content: 'a\r\nb' });
		const panel = new TestPanel();
		const provider = createProvider(new TestMemento());
		const cancellation = new vscode.CancellationTokenSource();
		let connection: ReturnType<typeof connectRenderer> | undefined;
		try {
			await provider.resolveCustomTextEditor(document, panel, cancellation.token);
			const secret = /name="vscode-markdown-editor-message-secret" content="([^"]+)"/.exec(panel.webview.html)?.[1];
			assert.ok(secret);
			assert.match(decodeURIComponent(/id="vscode-markdown-editor-initial-state" content="([^"]+)"/.exec(panel.webview.html)?.[1] ?? ''), /"lineBreak":"\\r\\n"/);
			connection = connectRenderer(panel, secret);
			const { host, client } = connection;
			await host.ready({});
			await until(() => client.getContent() === 'a\r\nb');

			type(client, 1, '\nc');
			await until(() => document.getText() === 'a\r\nc\r\nb' && client.getContent() === document.getText(), () => [client.getContent(), document.getText()]);
		} finally {
			panel.dispose();
			connection?.dispose();
			provider.dispose();
			cancellation.dispose();
		}
	});

	test('keeps accepting edits across saves without resynchronizing the renderer', async () => {
		const file = vscode.Uri.file(path.join(os.tmpdir(), `markdown-editor-save-${Date.now()}.md`));
		await vscode.workspace.fs.writeFile(file, new TextEncoder().encode('initial'));
		const document = await vscode.workspace.openTextDocument(file);
		const panel = new TestPanel();
		const provider = createProvider(new TestMemento());
		const cancellation = new vscode.CancellationTokenSource();
		let connection: ReturnType<typeof connectRenderer> | undefined;
		try {
			await provider.resolveCustomTextEditor(document, panel, cancellation.token);
			const secret = /name="vscode-markdown-editor-message-secret" content="([^"]+)"/.exec(panel.webview.html)?.[1];
			assert.ok(secret);
			connection = connectRenderer(panel, secret);
			const { host, client } = connection;
			await host.ready({});
			await until(() => client.getContent() === 'initial');
			const hostChanges: unknown[] = [];
			client.onDidApplyHostEdits(({ edits }) => hostChanges.push(edits));

			// Saving flips the dirty state, which fires a change event without content changes.
			type(client, 7, ' a');
			await until(() => document.getText() === 'initial a');
			assert.ok(await document.save());
			type(client, 9, 'b');
			await until(() => document.getText() === 'initial ab');
			assert.ok(await document.save());

			assert.deepStrictEqual({ content: client.getContent(), hostChanges }, { content: 'initial ab', hostChanges: [] });
		} finally {
			panel.dispose();
			connection?.dispose();
			provider.dispose();
			cancellation.dispose();
			await vscode.workspace.fs.delete(file);
		}
	});

	test('groups contiguous typing into word-level undo steps', async () => {
		const document = await vscode.workspace.openTextDocument({ language: 'markdown', content: '' });
		await vscode.window.showTextDocument(document);
		const panel = new TestPanel();
		const provider = createProvider(new TestMemento());
		const cancellation = new vscode.CancellationTokenSource();
		let connection: ReturnType<typeof connectRenderer> | undefined;
		try {
			await provider.resolveCustomTextEditor(document, panel, cancellation.token);
			const secret = /name="vscode-markdown-editor-message-secret" content="([^"]+)"/.exec(panel.webview.html)?.[1];
			assert.ok(secret);
			connection = connectRenderer(panel, secret);
			const { host, client } = connection;
			await host.ready({});
			await until(() => client.getContent() === '');

			// Type "hello world" one character at a time, waiting for each write to land
			// so every character becomes a separate workspace.applyEdit call.
			const phrase = 'hello world';
			for (let i = 0; i < phrase.length; i++) {
				type(client, i, phrase[i]);
				await until(() => document.getText() === phrase.slice(0, i + 1), () => document.getText());
			}

			// First undo removes " world" as a single step rather than just "d"
			await runEditorHistoryCommand(document, 'undo');
			await until(() => document.getText() === 'hello', () => document.getText());
			assert.strictEqual(document.getText(), 'hello');

			// Second undo removes "hello" as a single step
			await runEditorHistoryCommand(document, 'undo');
			await until(() => document.getText() === '', () => document.getText());
			assert.strictEqual(document.getText(), '');

			// Redo restores word chunks cleanly
			await runEditorHistoryCommand(document, 'redo');
			await until(() => document.getText() === 'hello', () => document.getText());
			await runEditorHistoryCommand(document, 'redo');
			await until(() => document.getText() === 'hello world', () => document.getText());
		} finally {
			panel.dispose();
			connection?.dispose();
			provider.dispose();
			cancellation.dispose();
			await revertAndCloseDocument(document);
		}
	});

	test('preserves word-level undo boundaries during burst typing without awaiting each write', async () => {
		const document = await vscode.workspace.openTextDocument({ language: 'markdown', content: '' });
		await vscode.window.showTextDocument(document, { preview: false, preserveFocus: false });
		const panel = new TestPanel();
		const provider = createProvider(new TestMemento());
		const cancellation = new vscode.CancellationTokenSource();
		let connection: ReturnType<typeof connectRenderer> | undefined;
		try {
			await provider.resolveCustomTextEditor(document, panel, cancellation.token);
			const secret = /name="vscode-markdown-editor-message-secret" content="([^"]+)"/.exec(panel.webview.html)?.[1];
			assert.ok(secret);
			connection = connectRenderer(panel, secret);
			const { host, client } = connection;
			await host.ready({});
			await until(() => client.getContent() === '');

			// Send all characters rapidly without awaiting document writes so TextDocumentSync
			// batches keystrokes across the space boundary (e.g. "o " + "world").
			const phrase = 'hello world';
			for (let i = 0; i < phrase.length; i++) {
				type(client, i, phrase[i]);
			}
			await until(() => document.getText() === phrase && client.getContent() === phrase, () => [document.getText(), client.getContent()]);

			// Undo must still remove " world" first and then "hello"
			await runEditorHistoryCommand(document, 'undo');
			await until(() => document.getText() === 'hello', () => document.getText());
			assert.strictEqual(document.getText(), 'hello');

			await runEditorHistoryCommand(document, 'undo');
			await until(() => document.getText() === '', () => document.getText());
			assert.strictEqual(document.getText(), '');
		} finally {
			panel.dispose();
			connection?.dispose();
			provider.dispose();
			cancellation.dispose();
			await revertAndCloseDocument(document);
		}
	});

	test('does not stall or drop keystrokes when an external edit races a multi-segment batch', async () => {
		const document = await vscode.workspace.openTextDocument({ language: 'markdown', content: '' });
		const panel = new TestPanel();
		const provider = createProvider(new TestMemento());
		const cancellation = new vscode.CancellationTokenSource();
		let connection: ReturnType<typeof connectRenderer> | undefined;
		try {
			await provider.resolveCustomTextEditor(document, panel, cancellation.token);
			const secret = /name="vscode-markdown-editor-message-secret" content="([^"]+)"/.exec(panel.webview.html)?.[1];
			assert.ok(secret);
			connection = connectRenderer(panel, secret);
			const { host, client } = connection;
			await host.ready({});
			await until(() => client.getContent() === '');

			// Fire a competing external edit at the same time as a multi-segment burst write ("one two")
			const external = new vscode.WorkspaceEdit();
			external.insert(document.uri, new vscode.Position(0, 0), '# ');
			const externalApplied = vscode.workspace.applyEdit(external);
			type(client, 0, 'one two');
			if (!await externalApplied) {
				// If the editor's atomic sequence won the IPC race, apply the external edit now
				// and verify both sides still converge without stalling or dropping edits.
				const retryExternal = new vscode.WorkspaceEdit();
				retryExternal.insert(document.uri, new vscode.Position(0, 0), '# ');
				assert.ok(await vscode.workspace.applyEdit(retryExternal));
			}

			// Must converge without stalling and without dropping " two"
			await until(() => document.getText().includes('# ') && document.getText().includes('one two') && client.getContent() === document.getText(), () => [document.getText(), client.getContent()]);
			assert.strictEqual(document.getText().includes('one two'), true);
		} finally {
			panel.dispose();
			connection?.dispose();
			provider.dispose();
			cancellation.dispose();
		}
	});

	test('does not isolate adjacent typing when a short paste is queued behind an in-flight write', async () => {
		const document = await vscode.workspace.openTextDocument({ language: 'markdown', content: '' });
		await vscode.window.showTextDocument(document);
		const panel = new TestPanel();
		const provider = createProvider(new TestMemento());
		const cancellation = new vscode.CancellationTokenSource();
		let connection: ReturnType<typeof connectRenderer> | undefined;
		try {
			await provider.resolveCustomTextEditor(document, panel, cancellation.token);
			const secret = /name="vscode-markdown-editor-message-secret" content="([^"]+)"/.exec(panel.webview.html)?.[1];
			assert.ok(secret);
			connection = connectRenderer(panel, secret);
			const { host, client } = connection;
			await host.ready({});
			await until(() => client.getContent() === '');

			// Start an in-flight write with "a"
			type(client, 0, 'a');
			// Queue typing "b", then a short paste "bar", then typing "!" before "a" finishes writing
			type(client, 1, 'b');
			host.undoEditHint({ kind: 'isolated', version: client.version, offset: 2, length: 3 });
			type(client, 2, 'bar');
			type(client, 5, '!');

			await until(() => document.getText() === 'abbar!' && client.getContent() === 'abbar!', () => [document.getText(), client.getContent()]);

			// Undo 1: removes "!" (typed after paste)
			await runEditorHistoryCommand(document, 'undo');
			await until(() => document.getText() === 'abbar', () => document.getText());
			assert.strictEqual(document.getText(), 'abbar');

			// Undo 2: removes "bar" (the short paste) without removing "b"
			await runEditorHistoryCommand(document, 'undo');
			await until(() => document.getText() === 'ab', () => document.getText());
			assert.strictEqual(document.getText(), 'ab');

			// Undo 3: removes "ab" together
			await runEditorHistoryCommand(document, 'undo');
			await until(() => document.getText() === '', () => document.getText());
			assert.strictEqual(document.getText(), '');
		} finally {
			panel.dispose();
			connection?.dispose();
			provider.dispose();
			cancellation.dispose();
			await revertAndCloseDocument(document);
		}
	});

	test('cancels navigation waiting for renderer readiness and releases it when the panel is disposed', async () => {
		const document = await vscode.workspace.openTextDocument({ language: 'markdown', content: '# Heading' });
		const panel = new TestPanel();
		const provider = createProvider(new TestMemento());
		const cancellation = new vscode.CancellationTokenSource();
		try {
			await provider.resolveCustomTextEditor(document, panel, cancellation.token);
			const navigation = provider.resolveCustomTextEditorNavigation(document, panel, cancellation.token);
			const reveal = navigation.revealRange(new vscode.Range(0, 0, 0, 9), {}, cancellation.token);
			cancellation.cancel();
			await assert.rejects(Promise.resolve(reveal), vscode.CancellationError);
			const captured = navigation.captureViewState();
			panel.dispose();
			await assert.rejects(Promise.resolve(captured), vscode.CancellationError);
			assert.strictEqual(panel.webview.sent.length, 0);
			assert.throws(() => provider.resolveCustomTextEditorNavigation(document, panel, cancellation.token), vscode.CancellationError);
		} finally {
			panel.dispose();
			provider.dispose();
			cancellation.dispose();
		}
	});
	test('propagates document read-only state, blocks edits, and updates on change', async () => {
		const fileName = `markdown-editor-readonly-${Date.now()}.md`;
		const file = vscode.Uri.file(path.join(os.tmpdir(), fileName));
		await vscode.workspace.fs.writeFile(file, new TextEncoder().encode('# Staged'));
		const filesConfig = vscode.workspace.getConfiguration('files');
		const previousReadonlyInclude = filesConfig.inspect<Record<string, boolean>>('readonlyInclude')?.globalValue;
		await filesConfig.update('readonlyInclude', { ...(previousReadonlyInclude ?? {}), [`**/${fileName}`]: true }, vscode.ConfigurationTarget.Global);
		const document = await vscode.workspace.openTextDocument(file);
		const panel = new TestPanel();
		const state = new TestMemento();
		const provider = createProvider(state);
		const cancellation = new vscode.CancellationTokenSource();
		const configurations: Parameters<MarkdownEditorRenderer['configurationChanged']>[0][] = [];
		try {
			await until(() => document.isReadonly);
			await provider.resolveCustomTextEditor(document, panel, cancellation.token);
			const initialStateMatch = /<meta id="vscode-markdown-editor-initial-state" content="([^"]+)"/.exec(panel.webview.html);
			assert.ok(initialStateMatch);
			const initialState = JSON.parse(decodeURIComponent(initialStateMatch[1]));
			assert.strictEqual(initialState.documentReadonly, true);

			const secretMatch = /<meta name="vscode-markdown-editor-message-secret" content="([^"]+)"/.exec(panel.webview.html);
			assert.ok(secretMatch);
			const renderer = connectRenderer(panel, secretMatch[1], configuration => configurations.push(configuration));
			try {
				await renderer.host.ready({});
				await until(() => configurations.length === 1);
				assert.strictEqual(configurations[0].documentReadonly, true);

				// Ignoring setReadonly while document is read-only preserves the user's global preference.
				await renderer.host.setReadonly({ readonly: false });
				assert.strictEqual(state.values.has('markdown.editor.readonly'), false);

				// Edits from the webview must be rejected while the document is read-only.
				renderer.client.applyEdits([{ kind: 'stringEdits', path: [], stringEdits: [{ offset: 8, length: 0, newText: ' edited' }] }]);
				await new Promise(resolve => setTimeout(resolve, 50));
				assert.strictEqual(document.getText(), '# Staged');

				// Making the document writable pushes updated configuration to the webview.
				await filesConfig.update('readonlyInclude', previousReadonlyInclude, vscode.ConfigurationTarget.Global);
				await until(() => configurations.length >= 2 && configurations[configurations.length - 1].documentReadonly === false);
				assert.strictEqual(document.isReadonly, false);

				await renderer.host.setReadonly({ readonly: false });
				assert.strictEqual(state.values.get('markdown.editor.readonly'), false);
			} finally {
				renderer.dispose();
			}
		} finally {
			await filesConfig.update('readonlyInclude', previousReadonlyInclude, vscode.ConfigurationTarget.Global);
			panel.dispose();
			provider.dispose();
			cancellation.dispose();
			await vscode.workspace.fs.delete(file);
		}
	});
});

function createProvider(state: vscode.Memento): MarkdownEditorProvider {
	const extensionUri = vscode.extensions.getExtension('vscode.markdown-language-features')!.extensionUri;
	return new MarkdownEditorProvider(
		extensionUri, state,
		new MdLinkOpener({ resolveLinkTarget: async () => undefined }),
		{
			extensionUri,
			contributions: MarkdownContributions.Empty,
			onContributionsChanged: () => new vscode.Disposable(() => { }),
			dispose: () => { },
		},
		{ trace: () => { } },
		async () => false,
		{ sendTelemetryEvent: () => { }, dispose: () => { } },
	);
}

function connectRenderer(
	panel: TestPanel,
	secret: string,
	onConfigurationChanged?: (configuration: Parameters<MarkdownEditorRenderer['configurationChanged']>[0]) => void,
) {
	const renderer = HubRpcConnection.fromTransport(new MarkdownEditorRpcTransport(
		secret,
		message => panel.webview.incoming.fire(message),
		listener => panel.webview.outgoing.event(listener),
	));
	const reveals: Parameters<MarkdownEditorRenderer['revealRange']>[0][] = [];
	const client = new WebEditorClient({ connection: renderer });
	renderer.register(markdownEditorRenderer, {
		readClipboardMedia: () => ({ base64: '' }),
		diagnosticsChanged: () => { },
		codeBlockEditorProviders: () => { },
		codeBlockEditorHostTransportMessage: () => { },
		gutterMarkers: () => { },
		comments: () => { },
		revealComment: () => { },
		revealLinkTarget: () => { },
		captureNavigationState: () => ({ version: client.version, revision: 0, scrollTop: 0 }),
		revealRange: request => { reveals.push(request); },
		restoreNavigationState: () => { },
		command: () => { },
		highlightThemeChanged: () => { },
		configurationChanged: configuration => { onConfigurationChanged?.(configuration); },
		richLinkPresentations: () => { },
	});
	const host = renderer.get(markdownEditorHost);
	// Like the editor, announce readiness only once the client applied the host's content.
	const ready: MarkdownEditorHost['ready'] = async params => {
		await client.onDidConnect;
		return host.ready(params);
	};
	return {
		host: new Proxy(host, { get: (target, key) => key === 'ready' ? ready : Reflect.get(target, key) }),
		client,
		reveals,
		dispose: () => { client.dispose(); renderer.close(); },
	};
}

function type(client: WebEditorClient, offset: number, text: string): void {
	client.applyEdits([{ kind: 'stringEdits', path: [], stringEdits: [{ offset, length: 0, newText: text }] }]);
}

async function runEditorHistoryCommand(document: vscode.TextDocument, command: 'undo' | 'redo'): Promise<void> {
	// Undo and redo go to the focused input, and a background panel (e.g. Chat initializing in remote integration tests)
	// can take focus after the text editor got it. The document's change arrives before the command completes, so while
	// the document is unchanged the command went elsewhere: re-focus the text editor and run it again.
	const version = document.version;
	for (let attempt = 0; attempt < 5 && document.version === version; attempt++) {
		await vscode.window.showTextDocument(document, { preview: false, preserveFocus: false });
		await vscode.commands.executeCommand(command);
	}
}

async function revertAndCloseDocument(document: vscode.TextDocument): Promise<void> {
	try {
		await vscode.window.showTextDocument(document, { preview: false, preserveFocus: false });
		await vscode.commands.executeCommand('workbench.action.revertAndCloseEditor');
	} catch {
		// Ignore cleanup errors if the editor was already closed.
	}
}

async function until(condition: () => boolean, state?: () => unknown): Promise<void> {
	for (let attempt = 0; !condition(); attempt++) {
		if (attempt === 500) {
			throw new Error(`Timed out waiting for the Markdown editor to sync: ${JSON.stringify(state?.())}`);
		}
		await new Promise(resolve => setTimeout(resolve, 10));
	}
}

async function replaceDocument(document: vscode.TextDocument, content: string): Promise<void> {
	const edit = new vscode.WorkspaceEdit();
	edit.replace(document.uri, new vscode.Range(document.positionAt(0), document.positionAt(document.getText().length)), content);
	assert.ok(await vscode.workspace.applyEdit(edit));
}

class TestPanel implements vscode.WebviewPanel {
	readonly viewType = MarkdownEditorProvider.viewType;
	title = 'RPC test';
	readonly webview = new TestWebview();
	readonly options = {};
	readonly viewColumn = undefined;
	readonly active = true;
	readonly visible = true;
	readonly #dispose = new vscode.EventEmitter<void>();
	readonly onDidDispose = this.#dispose.event;
	readonly onDidChangeViewState: vscode.Event<vscode.WebviewPanelOnDidChangeViewStateEvent> = () => new vscode.Disposable(() => { });
	reveal(): void { }
	dispose(): void {
		this.#dispose.fire();
		this.#dispose.dispose();
		this.webview.incoming.dispose();
		this.webview.outgoing.dispose();
	}
}

class TestWebview implements vscode.Webview {
	options: vscode.WebviewOptions = {};
	html = '';
	readonly cspSource = 'test:';
	readonly incoming = new vscode.EventEmitter<unknown>();
	readonly outgoing = new vscode.EventEmitter<unknown>();
	readonly onDidReceiveMessage = this.incoming.event;
	readonly sent: unknown[] = [];
	async postMessage(message: unknown): Promise<boolean> {
		this.sent.push(message);
		this.outgoing.fire(JSON.parse(JSON.stringify(message)));
		return true;
	}
	asWebviewUri(uri: vscode.Uri): vscode.Uri {
		return uri;
	}
}

class TestMemento implements vscode.Memento {
	readonly values = new Map<string, unknown>();
	keys(): readonly string[] { return [...this.values.keys()]; }
	get<T>(key: string): T | undefined;
	get<T>(key: string, defaultValue: T): T;
	get<T>(_key: string, defaultValue?: T): T | undefined { return defaultValue; }
	async update(key: string, value: unknown): Promise<void> {
		this.values.set(key, value);
	}
}
