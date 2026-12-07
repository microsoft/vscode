/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';

interface PdfSection {
	readonly title: string;
	readonly level: number;
	readonly page: number | undefined;
}

type WebviewMessage =
	| { readonly type: 'ready' }
	| { readonly type: 'loaded'; readonly pageCount: number; readonly outline: readonly PdfSection[] }
	| { readonly type: 'view'; readonly page: number; readonly scale: number }
	| { readonly type: 'find'; readonly current: number; readonly total: number }
	| { readonly type: 'password'; readonly incorrect: boolean; readonly load: number }
	| { readonly type: 'error' };

type ExtensionMessage =
	| { readonly type: 'load'; readonly data: Uint8Array }
	| { readonly type: 'message'; readonly text: string; readonly load?: number }
	| { readonly type: 'password'; readonly password: string; readonly load: number }
	| { readonly type: 'zoom'; readonly value: number | string }
	| { readonly type: 'focusPage' }
	| { readonly type: 'goToSection'; readonly index: number }
	| { readonly type: 'find'; readonly query: string; readonly again: boolean; readonly previous: boolean }
	| { readonly type: 'findClose' };

// Quick input shows one prompt at a time, so a new one would close the one shown, e.g. in a diff of
// two encrypted versions
let passwordPrompts: Promise<unknown> = Promise.resolve();

/**
 * The zoom levels of the Select Zoom Level command and of the toolbar of the preview.
 */
function getZoomLevels(): { readonly label: string; readonly value: string }[] {
	return [
		{ label: vscode.l10n.t("Fit Width"), value: 'page-width' },
		{ label: vscode.l10n.t("Fit Page"), value: 'page-fit' },
		...[0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4].map(scale => ({ label: `${scale * 100}%`, value: String(scale) })),
	];
}

export function activate(context: vscode.ExtensionContext): void {
	new PdfPreviewManager(context.extensionUri, context.subscriptions);
}

/**
 * Opens PDF files in {@link PdfPreview previews}, and runs the commands and shows the status of the
 * preview that is active.
 */
class PdfPreviewManager implements vscode.CustomReadonlyEditorProvider {

	private readonly _pageEntry = vscode.window.createStatusBarItem('status.pdfPreview.page', vscode.StatusBarAlignment.Right, 102);
	private readonly _zoomEntry = vscode.window.createStatusBarItem('status.pdfPreview.zoom', vscode.StatusBarAlignment.Right, 101);
	private _active: PdfPreview | undefined;
	private _findInput: vscode.InputBox | undefined;
	private _findQuery = '';
	private _hasOutline = false;

	constructor(private readonly _extensionRoot: vscode.Uri, subscriptions: vscode.Disposable[]) {
		this._pageEntry.name = vscode.l10n.t("PDF Page");
		this._pageEntry.tooltip = vscode.l10n.t("Go to Page");
		this._pageEntry.command = 'pdfPreview.goToPage';
		this._zoomEntry.name = vscode.l10n.t("PDF Zoom");
		this._zoomEntry.tooltip = vscode.l10n.t("Select Zoom Level");
		this._zoomEntry.command = 'pdfPreview.selectZoom';

		const findAgain = (preview: PdfPreview, previous: boolean) => this._findQuery ? preview.post({ type: 'find', query: this._findQuery, again: true, previous }) : this._find(preview);
		const commands: Record<string, (preview: PdfPreview) => unknown> = {
			'pdfPreview.zoomIn': preview => preview.post({ type: 'zoom', value: 1 }),
			'pdfPreview.zoomOut': preview => preview.post({ type: 'zoom', value: -1 }),
			'pdfPreview.selectZoom': preview => this._selectZoom(preview),
			'pdfPreview.goToPage': preview => preview.focusPage(),
			'pdfPreview.goToSection': preview => this._goToSection(preview),
			'pdfPreview.find': preview => this._find(preview),
			'pdfPreview.findNext': preview => findAgain(preview, false),
			'pdfPreview.findPrevious': preview => findAgain(preview, true),
			'pdfPreview.saveAs': () => vscode.commands.executeCommand('workbench.action.files.saveAs'),
		};
		subscriptions.push(
			this._pageEntry,
			this._zoomEntry,
			vscode.window.registerCustomEditorProvider('vscode.pdfPreview', this, { supportsMultipleEditorsPerDocument: true }),
			...Object.entries(commands).map(([id, run]) => vscode.commands.registerCommand(id, () => this._active && run(this._active))),
		);
	}

	public openCustomDocument(uri: vscode.Uri): vscode.CustomDocument {
		return { uri, dispose: () => { } };
	}

	public resolveCustomEditor(document: vscode.CustomDocument, panel: vscode.WebviewPanel): void {
		const preview: PdfPreview = new PdfPreview(this._extensionRoot, document.uri, panel, () => this._update(preview));
		this._update(preview);
	}

	private _update(preview: PdfPreview): void {
		const active = preview.isActive ? preview : this._active === preview ? undefined : this._active;
		if (active !== this._active) {
			this._active = active;
			this._findInput?.hide();
		}
		if (this._hasOutline !== !!active?.outline.length) {
			this._hasOutline = !this._hasOutline;
			void vscode.commands.executeCommand('setContext', 'pdfPreview.hasOutline', this._hasOutline);
		}
		if (active?.pageCount) {
			this._pageEntry.text = vscode.l10n.t("Page {0} of {1}", active.page, active.pageCount);
			this._zoomEntry.text = `${Math.round(active.scale * 100)}%`;
			this._pageEntry.show();
			this._zoomEntry.show();
		} else {
			this._pageEntry.hide();
			this._zoomEntry.hide();
		}
		if (this._findInput && active?.findResult) {
			const { current, total } = active.findResult;
			this._findInput.prompt = !this._findInput.value ? undefined : total ? vscode.l10n.t("{0} of {1}", current, total) : vscode.l10n.t("No results");
		}
	}

	private async _selectZoom(preview: PdfPreview): Promise<void> {
		const pick = await vscode.window.showQuickPick(getZoomLevels(), { placeHolder: vscode.l10n.t("Select zoom level") });
		if (pick) {
			preview.post({ type: 'zoom', value: pick.value });
		}
	}

	private async _goToSection(preview: PdfPreview): Promise<void> {
		const pick = await vscode.window.showQuickPick(preview.outline.map((section, index) => ({
			label: '\u00a0'.repeat(section.level * 4) + section.title,
			description: section.page ? vscode.l10n.t("Page {0}", section.page) : undefined,
			index,
		})), { placeHolder: vscode.l10n.t("Go to a section of the document") });
		if (pick) {
			preview.post({ type: 'goToSection', index: pick.index });
		}
	}

	private _find(preview: PdfPreview): void {
		this._findInput?.dispose();
		const input = this._findInput = vscode.window.createInputBox();
		const previousButton: vscode.QuickInputButton = { iconPath: new vscode.ThemeIcon('arrow-up'), tooltip: vscode.l10n.t("Previous Match") };
		const nextButton: vscode.QuickInputButton = { iconPath: new vscode.ThemeIcon('arrow-down'), tooltip: vscode.l10n.t("Next Match") };
		const find = (again: boolean, previous: boolean) => preview.post({ type: 'find', query: this._findQuery = input.value, again, previous });
		input.title = vscode.l10n.t("Find in PDF");
		input.placeholder = vscode.l10n.t("Find");
		input.buttons = [previousButton, nextButton];
		input.value = this._findQuery;
		input.onDidChangeValue(() => find(false, false));
		input.onDidAccept(() => find(true, false));
		input.onDidTriggerButton(button => find(true, button === previousButton));
		input.onDidHide(() => {
			preview.post({ type: 'findClose' });
			input.dispose();
			if (this._findInput === input) {
				this._findInput = undefined;
			}
		});
		input.show();
		if (input.value) {
			find(false, false);
		}
	}
}

/**
 * Shows a PDF file in a webview with pdf.js, and reloads it when the file changes.
 */
class PdfPreview {

	public pageCount = 0;
	public outline: readonly PdfSection[] = [];
	public page = 1;
	public scale = 1;
	public findResult: { readonly current: number; readonly total: number } | undefined;

	private readonly _disposables: vscode.Disposable[] = [];
	private _reloadTimer: ReturnType<typeof setTimeout> | undefined;
	private _passwordPrompt: vscode.CancellationTokenSource | undefined;
	private _loads = 0;
	private _isDisposed = false;

	constructor(
		extensionRoot: vscode.Uri,
		private readonly _resource: vscode.Uri,
		private readonly _panel: vscode.WebviewPanel,
		private readonly _onDidChange: () => void,
	) {
		const root = vscode.Uri.joinPath(extensionRoot, 'preview-out');
		_panel.webview.options = { enableScripts: true, localResourceRoots: [root] };
		_panel.webview.html = getHtml(_panel.webview, root);

		const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(_resource, '*'));
		this._disposables.push(
			watcher,
			watcher.onDidChange(() => this._scheduleReload()),
			watcher.onDidCreate(() => this._scheduleReload()),
			_panel.webview.onDidReceiveMessage((message: WebviewMessage) => this._onMessage(message)),
			_panel.onDidChangeViewState(() => _onDidChange()),
			_panel.onDidDispose(() => this._dispose()),
		);
	}

	public get isActive(): boolean {
		return !this._isDisposed && this._panel.active;
	}

	/**
	 * Moves the focus to the page number in the toolbar of the preview, where the user types the
	 * page to go to.
	 */
	public async focusPage(): Promise<void> {
		// The webview needs the focus first, e.g. when the page in the status bar is clicked. Revealing
		// the panel would open it again, e.g. in a modal editor, so focus the group that shows it.
		await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
		this.post({ type: 'focusPage' });
	}

	public post(message: ExtensionMessage): void {
		if (!this._isDisposed) {
			void this._panel.webview.postMessage(message);
		}
	}

	private async _onMessage(message: WebviewMessage): Promise<void> {
		switch (message.type) {
			case 'ready':
				// A new webview, e.g. after the editor was hidden, shows no document yet
				this._clear();
				void this._load();
				break;
			case 'loaded':
				({ pageCount: this.pageCount, outline: this.outline } = message);
				break;
			case 'view':
				({ page: this.page, scale: this.scale } = message);
				break;
			case 'find':
				this.findResult = message;
				break;
			case 'password': {
				this._passwordPrompt?.cancel();
				const prompt = this._passwordPrompt = new vscode.CancellationTokenSource();
				const answer = passwordPrompts.then(() => prompt.token.isCancellationRequested ? undefined : vscode.window.showInputBox({
					password: true,
					ignoreFocusOut: true,
					prompt: message.incorrect
						? vscode.l10n.t("The password is incorrect. Enter the password of {0}.", basename(this._resource))
						: vscode.l10n.t("Enter the password of {0}.", basename(this._resource)),
				}, prompt.token));
				passwordPrompts = answer.catch(() => undefined);
				const password = await answer;
				prompt.dispose();
				// The load tells the webview whether the answer is for the document it shows
				return this.post(password === undefined
					? { type: 'message', text: vscode.l10n.t("The PDF is protected with a password."), load: message.load }
					: { type: 'password', password, load: message.load });
			}
			case 'error':
				this._clear();
				this.post({ type: 'message', text: vscode.l10n.t("The file is not a valid PDF document.") });
				break;
		}
		this._onDidChange();
	}

	private _clear(): void {
		this.pageCount = 0;
		this.outline = [];
		this.findResult = undefined;
	}

	private async _load(): Promise<void> {
		const load = ++this._loads;
		const data = await vscode.workspace.fs.readFile(this._resource).then(undefined, () => new Uint8Array());
		if (load !== this._loads) {
			return; // A newer read started meanwhile
		}
		if (this.pageCount && !isCompletePdf(data)) {
			return; // Keep showing the document while the file is being written
		}
		// A prompt for the password of the previous version is no longer needed
		this._passwordPrompt?.cancel();
		// Send a copy: a Node.js buffer would be sent as JSON, and a view would send all of the
		// buffer it is part of
		this.post({ type: 'load', data: new Uint8Array(data) });
	}

	private _scheduleReload(): void {
		clearTimeout(this._reloadTimer);
		// A hidden preview reads the file when it is shown again
		if (this._panel.visible) {
			this._reloadTimer = setTimeout(() => void this._load(), 100);
		}
	}

	private _dispose(): void {
		this._isDisposed = true;
		clearTimeout(this._reloadTimer);
		this._passwordPrompt?.cancel();
		vscode.Disposable.from(...this._disposables).dispose();
		this._onDidChange();
	}
}

/**
 * Whether `data` has the PDF signature in its first and the end of file marker in its last 1024
 * bytes. A file that is still being written lacks the marker.
 */
function isCompletePdf(data: Uint8Array): boolean {
	const text = (start: number, end?: number) => String.fromCharCode(...data.subarray(start, end));
	return text(0, 1024 + 5).includes('%PDF-') && text(-1024).includes('%%EOF');
}

function basename(resource: vscode.Uri): string {
	return resource.path.slice(resource.path.lastIndexOf('/') + 1);
}

function getHtml(webview: vscode.Webview, root: vscode.Uri): string {
	const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
	const rootUri = webview.asWebviewUri(root).toString();
	// The page count and the error take the number of pages and the typed page in the webview
	const pageCount = escapeHtml(vscode.l10n.t("of {0}", '{0}'));
	const noPage = escapeHtml(vscode.l10n.t("This document has no page {0}.", '{0}'));
	const zoomOptions = getZoomLevels().map(({ label, value }) => `<option value="${value}">${escapeHtml(label)}</option>`).join('');
	return `<!DOCTYPE html>
<html lang="${vscode.env.language}">
<head>
	<meta charset="UTF-8">
	<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; worker-src blob:; connect-src ${webview.cspSource}; img-src ${webview.cspSource} blob: data:; style-src ${webview.cspSource}; font-src data:">
	<link rel="stylesheet" href="${rootUri}/index.css">
</head>
<body>
	<div id="viewerContainer" tabindex="0"><div class="pdfViewer"></div></div>
	<div id="toolbar" role="toolbar" inert aria-label="${escapeHtml(vscode.l10n.t("Page and Zoom"))}" data-page-count="${pageCount}" data-no-page="${noPage}">
		<div id="pageError" role="alert"></div>
		<input id="pageInput" type="text" autocomplete="off" spellcheck="false" aria-label="${escapeHtml(vscode.l10n.t("Page"))}" aria-describedby="pageCount" title="${escapeHtml(vscode.l10n.t("Go to Page"))}">
		<span id="pageCount"></span>
		<span class="separator"></span>
		<button id="zoomOut" type="button" title="${escapeHtml(vscode.l10n.t("Zoom Out"))}" aria-label="${escapeHtml(vscode.l10n.t("Zoom Out"))}"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8h9"/></svg></button>
		<select id="zoomSelect" title="${escapeHtml(vscode.l10n.t("Zoom"))}" aria-label="${escapeHtml(vscode.l10n.t("Zoom"))}"><option id="currentZoom" value="" hidden></option>${zoomOptions}</select>
		<button id="zoomIn" type="button" title="${escapeHtml(vscode.l10n.t("Zoom In"))}" aria-label="${escapeHtml(vscode.l10n.t("Zoom In"))}"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 8h9M8 3.5v9"/></svg></button>
	</div>
	<div id="message" role="alert"></div>
	<script type="module" src="${rootUri}/index.js" nonce="${nonce}"></script>
</body>
</html>`;
}

function escapeHtml(text: string): string {
	return text.replace(/[&<>"']/g, character => `&#${character.charCodeAt(0)};`);
}
