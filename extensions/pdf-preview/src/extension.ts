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

interface SectionSymbol extends vscode.CustomEditorOutlineSymbol {
	readonly children: SectionSymbol[];
}

type WebviewMessage =
	| { readonly type: 'ready' }
	| { readonly type: 'loaded'; readonly load: number; readonly pageCount: number; readonly outline: readonly PdfSection[] }
	| { readonly type: 'view'; readonly page: number; readonly section: number; readonly scale: number }
	| { readonly type: 'password'; readonly incorrect: boolean; readonly load: number }
	| { readonly type: 'findQuery'; readonly query: string }
	| { readonly type: 'error' };

type ExtensionMessage =
	| { readonly type: 'load'; readonly data: Uint8Array }
	| { readonly type: 'message'; readonly text: string; readonly load?: number }
	| { readonly type: 'password'; readonly password: string; readonly load: number }
	| { readonly type: 'zoom'; readonly value: number | string }
	| { readonly type: 'focusPage' }
	| { readonly type: 'goToSection'; readonly index: number; readonly load: number; readonly preserveFocus: boolean }
	| { readonly type: 'find'; readonly query: string; readonly previous?: boolean }
	| { readonly type: 'colors'; readonly inverted: boolean };

const invertColorsSetting = 'pdfPreview.invertColors';

// Quick input shows one prompt at a time, so a new one would close the one shown, e.g. in a diff of
// two encrypted versions
let passwordPrompts: Promise<unknown> = Promise.resolve();
// The last search, which Find shares across previews
let findQuery = '';

/** The zoom levels of the Select Zoom Level command and of the toolbar of the preview. */
function getZoomLevels() {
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
	private readonly _previews = new WeakMap<vscode.WebviewPanel, PdfPreview>();
	private _hasOutline = false;

	constructor(private readonly _extensionRoot: vscode.Uri, subscriptions: vscode.Disposable[]) {
		this._pageEntry.name = vscode.l10n.t("PDF Page");
		this._pageEntry.tooltip = vscode.l10n.t("Go to Page");
		this._pageEntry.command = 'pdfPreview.goToPage';
		this._zoomEntry.name = vscode.l10n.t("PDF Zoom");
		this._zoomEntry.tooltip = vscode.l10n.t("Select Zoom Level");
		this._zoomEntry.command = 'pdfPreview.selectZoom';

		const commands: Record<string, (preview: PdfPreview) => unknown> = {
			'pdfPreview.zoomIn': preview => preview.post({ type: 'zoom', value: 1 }),
			'pdfPreview.zoomOut': preview => preview.post({ type: 'zoom', value: -1 }),
			'pdfPreview.selectZoom': preview => this._selectZoom(preview),
			'pdfPreview.goToPage': async preview => {
				// The webview needs the focus first, e.g. after a click on the status bar
				await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
				preview.post({ type: 'focusPage' });
			},
			// Go to Symbol lists the turns of a chat that has the focus, e.g. when this runs from the Command Palette
			'pdfPreview.goToSection': async () => {
				await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
				await vscode.commands.executeCommand('workbench.action.gotoSymbol');
			},
			'pdfPreview.find': preview => preview.post({ type: 'find', query: findQuery }),
			'pdfPreview.findNext': preview => preview.post({ type: 'find', query: findQuery, previous: false }),
			'pdfPreview.findPrevious': preview => preview.post({ type: 'find', query: findQuery, previous: true }),
			'pdfPreview.invertColors': () => setInvertColors(true),
			'pdfPreview.restoreColors': () => setInvertColors(false),
		};
		const updateHighContrast = () => {
			const kind = vscode.window.activeColorTheme.kind;
			void vscode.commands.executeCommand('setContext', 'pdfPreview.highContrast', kind === vscode.ColorThemeKind.HighContrast || kind === vscode.ColorThemeKind.HighContrastLight);
		};
		updateHighContrast();
		subscriptions.push(
			this._pageEntry,
			this._zoomEntry,
			vscode.window.onDidChangeActiveColorTheme(updateHighContrast),
			vscode.window.registerCustomEditorProvider('vscode.pdfPreview', this, { supportsMultipleEditorsPerDocument: true }),
			...Object.entries(commands).map(([id, run]) => vscode.commands.registerCommand(id, () => this._active && run(this._active))),
		);
	}

	public openCustomDocument(uri: vscode.Uri): vscode.CustomDocument {
		return { uri, dispose: () => { } };
	}

	public resolveCustomEditor(document: vscode.CustomDocument, panel: vscode.WebviewPanel): void {
		const preview: PdfPreview = new PdfPreview(this._extensionRoot, document.uri, panel, () => this._update(preview));
		this._previews.set(panel, preview);
		this._update(preview);
	}

	public resolveCustomEditorOutline(_document: vscode.CustomDocument, panel: vscode.WebviewPanel): vscode.CustomEditorOutline | undefined {
		return this._previews.get(panel);
	}

	private _update(preview: PdfPreview): void {
		const active = preview.isActive ? preview : this._active === preview ? undefined : this._active;
		this._active = active;
		if (this._hasOutline !== !!active?.symbols.length) {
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
	}

	private async _selectZoom(preview: PdfPreview): Promise<void> {
		const pick = await vscode.window.showQuickPick(getZoomLevels(), { placeHolder: vscode.l10n.t("Select zoom level") });
		if (pick) {
			preview.post({ type: 'zoom', value: pick.value });
		}
	}
}

/**
 * Shows a PDF file in a webview with pdf.js, and reloads it when the file changes. The sections of its
 * outline are its symbols, with the section at the top of the view as the active one.
 */
class PdfPreview implements vscode.CustomEditorOutline {

	public pageCount = 0;
	public symbols: readonly vscode.CustomEditorOutlineSymbol[] = [];
	public activeSymbol: vscode.CustomEditorOutlineSymbol | undefined;
	public page = 1;
	public scale = 1;

	private readonly _onDidChangeOutline = new vscode.EventEmitter<void>();
	public readonly onDidChange = this._onDidChangeOutline.event;
	private readonly _disposables: vscode.Disposable[] = [this._onDidChangeOutline];
	/** The symbols of the sections, in the order of the outline, and the load of the document in the webview that they come from. */
	private _sections: readonly vscode.CustomEditorOutlineSymbol[] = [];
	private _sectionsLoad = 0;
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
			vscode.workspace.onDidChangeConfiguration(event => event.affectsConfiguration(invertColorsSetting) && this._postColors()),
			_panel.webview.onDidReceiveMessage((message: WebviewMessage) => this._onMessage(message)),
			_panel.onDidChangeViewState(() => _onDidChange()),
			_panel.onDidDispose(() => this._dispose()),
		);
	}

	public get isActive(): boolean {
		return !this._isDisposed && this._panel.active;
	}

	public post(message: ExtensionMessage): void {
		if (!this._isDisposed) {
			void this._panel.webview.postMessage(message);
		}
	}

	public revealSymbol(symbol: vscode.CustomEditorOutlineSymbol, { preserveFocus }: { readonly preserveFocus: boolean }): void {
		this.post({ type: 'goToSection', index: this._sections.indexOf(symbol), load: this._sectionsLoad, preserveFocus });
	}

	private async _onMessage(message: WebviewMessage): Promise<void> {
		switch (message.type) {
			case 'ready':
				// A new webview, e.g. after the editor was hidden, shows no document yet. Send the
				// colors first, so that the pages are rendered in them from the start.
				this._clear();
				this._postColors();
				void this._load();
				break;
			case 'loaded': {
				({ pageCount: this.pageCount, load: this._sectionsLoad } = message);
				// A section contains the sections that follow it with a deeper level
				const symbols: SectionSymbol[] = [];
				const parents: SectionSymbol[] = [];
				this._sections = message.outline.map(({ title, level, page }) => {
					const symbol: SectionSymbol = { name: title, detail: page ? vscode.l10n.t("Page {0}", page) : undefined, kind: vscode.SymbolKind.String, children: [] };
					parents.length = Math.min(parents.length, level);
					(parents.at(-1)?.children ?? symbols).push(symbol);
					parents.push(symbol);
					return symbol;
				});
				this.symbols = symbols;
				break;
			}
			case 'view':
				({ page: this.page, scale: this.scale } = message);
				this.activeSymbol = this._sections[message.section];
				break;
			case 'findQuery':
				findQuery = message.query;
				return;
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
		this._onDidChangeOutline.fire();
	}

	private _clear(): void {
		this.pageCount = 0;
		this.symbols = this._sections = [];
	}

	private _postColors(): void {
		this.post({ type: 'colors', inverted: !!vscode.workspace.getConfiguration().get<boolean>(invertColorsSetting) });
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

/**
 * Updates the invert colors setting where its current value comes from, so that a workspace value
 * doesn't override the change.
 */
async function setInvertColors(inverted: boolean): Promise<void> {
	const configuration = vscode.workspace.getConfiguration();
	const inspected = configuration.inspect<boolean>(invertColorsSetting);
	const target = inspected?.workspaceFolderValue !== undefined ? vscode.ConfigurationTarget.WorkspaceFolder
		: inspected?.workspaceValue !== undefined ? vscode.ConfigurationTarget.Workspace
			: vscode.ConfigurationTarget.Global;
	await configuration.update(invertColorsSetting, inverted, target);
}

function basename(resource: vscode.Uri): string {
	return resource.path.slice(resource.path.lastIndexOf('/') + 1);
}

function getHtml(webview: vscode.Webview, root: vscode.Uri): string {
	const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
	const rootUri = webview.asWebviewUri(root).toString();
	const zoomOptions = getZoomLevels().map(({ label, value }) => `<option value="${value}">${escapeHtml(label)}</option>`).join('');
	const find = escapeHtml(vscode.l10n.t("Find"));
	const button = (id: string, label: string, path: string) => `<button id="${id}" type="button" title="${escapeHtml(label)}" aria-label="${escapeHtml(label)}"><svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${path}"/></svg></button>`;
	// In the page count templates, the webview fills in {0} with the page number and {1} with the number of pages,
	// and in the match count, the number of the current match and the number of matches
	return `<!DOCTYPE html>
<html lang="${vscode.env.language}">
<head>
	<meta charset="UTF-8">
	<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-${nonce}'; worker-src blob:; connect-src ${webview.cspSource}; img-src ${webview.cspSource} blob: data:; style-src ${webview.cspSource}; font-src data:">
	<link rel="stylesheet" href="${rootUri}/index.css">
</head>
<body>
	<div id="viewerContainer" tabindex="0"><div class="pdfViewer"></div></div>
	<div id="toolbar" role="group" inert aria-label="${escapeHtml(vscode.l10n.t("Page and Zoom"))}" data-page-count="${escapeHtml(vscode.l10n.t("of {0}", '{1}'))}" data-page-of-pages="${escapeHtml(vscode.l10n.t("({0} of {1})", '{0}', '{1}'))}" data-no-page="${escapeHtml(vscode.l10n.t("This document has no page {0}.", '{0}'))}">
		<div id="pageError" role="alert"></div>
		<input id="pageInput" spellcheck="false" aria-describedby="pageCount" aria-label="${escapeHtml(vscode.l10n.t("Page"))}">
		<span id="pageCount"></span>
		<button id="zoomOut" title="${escapeHtml(vscode.l10n.t("Zoom Out"))}" aria-label="${escapeHtml(vscode.l10n.t("Zoom Out"))}">&minus;</button>
		<select id="zoomSelect" title="${escapeHtml(vscode.l10n.t("Zoom"))}" aria-label="${escapeHtml(vscode.l10n.t("Zoom"))}"><option value="" hidden disabled></option>${zoomOptions}</select>
		<button id="zoomIn" title="${escapeHtml(vscode.l10n.t("Zoom In"))}" aria-label="${escapeHtml(vscode.l10n.t("Zoom In"))}">+</button>
	</div>
	<div id="message" role="alert"></div>
	<div id="findWidget" role="dialog" aria-label="${find}" hidden data-matches="${escapeHtml(vscode.l10n.t("{0} of {1}", '{0}', '{1}'))}" data-no-results="${escapeHtml(vscode.l10n.t("No results"))}">
		<input id="findInput" type="text" autocomplete="off" spellcheck="false" placeholder="${find}" aria-label="${find}" aria-describedby="findCount">
		<span id="findCount"></span>
		${button('findPrevious', vscode.l10n.t("Previous Match"), 'M8 13V3.5M3.5 8 8 3.5 12.5 8')}
		${button('findNext', vscode.l10n.t("Next Match"), 'M8 3v9.5M3.5 8 8 12.5 12.5 8')}
		${button('findClose', vscode.l10n.t("Close"), 'M4 4l8 8M12 4l-8 8')}
	</div>
	<div id="findStatus" role="status"></div>
	<svg id="filters" width="0" height="0" aria-hidden="true" focusable="false">
		<!-- Inverts the lightness of the pages but keeps the hue and saturation of their colors -->
		<filter id="invertLightness" color-interpolation-filters="sRGB">
			<feColorMatrix in="SourceGraphic" type="matrix" values="-1 0 0 0 1  0 -1 0 0 1  0 0 -1 0 1  0 0 0 1 0" result="inverted" />
			<feBlend in="SourceGraphic" in2="inverted" mode="color" />
		</filter>
	</svg>
	<script type="module" src="${rootUri}/index.js" nonce="${nonce}"></script>
</body>
</html>`;
}

function escapeHtml(text: string): string {
	return text.replace(/[&<>"']/g, character => `&#${character.charCodeAt(0)};`);
}
