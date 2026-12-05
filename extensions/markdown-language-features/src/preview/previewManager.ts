/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { ILogger } from '../logging';
import { MarkdownContributionProvider } from '../markdownExtensions';
import { Disposable, disposeAll } from '../util/dispose';
import { isMarkdownFile } from '../util/file';
import { MdLinkOpener } from '../util/openDocumentLink';
import { generateUuid } from '../util/uuid';
import { MdDocumentRenderer } from './documentRenderer';
import { findDiffNavigationTarget } from './diffNavigation';
import { MarkdownPreviewLineDiffProvider } from './lineDiff';
import { DynamicMarkdownPreview, IManagedMarkdownPreview, StaticMarkdownPreview } from './preview';
import { MarkdownPreviewConfigurationManager } from './previewConfig';
import { RenderedDiffWarningManager } from './renderedDiffWarning';
import { scrollEditorToLine, StartingScrollFragment, StartingScrollLine, StartingScrollLocation } from './scrolling';
import { getVisibleLine, TopmostLineMonitor } from './topmostLineMonitor';
import type { DiffScrollSyncData, MarkdownPreviewLineChanges } from '../../types/previewMessaging';

/** Tracks the paired previews and current stop for a side-by-side Markdown diff. */
interface DiffNavigationSession {
	readonly lineDiffProvider: Pick<MarkdownPreviewLineDiffProvider, 'getNavigationStops'>;
	readonly originalPreview: Pick<StaticMarkdownPreview, 'revealDiffChange'>;
	readonly modifiedPreview: Pick<StaticMarkdownPreview, 'topLine' | 'revealDiffChange'>;
	lastIndex: number | undefined;
}

/** Reveals the selected diff stop in both previews of a navigation session. */
export async function navigateDiffSession(
	session: DiffNavigationSession | undefined,
	direction: 'next' | 'previous',
	token: vscode.CancellationToken,
): Promise<void> {
	if (!session || token.isCancellationRequested) {
		return;
	}

	const stops = await session.lineDiffProvider.getNavigationStops();
	if (token.isCancellationRequested) {
		return;
	}

	const index = findDiffNavigationTarget(stops, session.modifiedPreview.topLine ?? 0, direction, session.lastIndex);
	const stop = index === undefined ? undefined : stops[index];
	if (!stop || index === undefined) {
		return;
	}

	session.lastIndex = index;
	session.modifiedPreview.revealDiffChange(stop.modifiedLine, stop.modifiedLineCount);
	session.originalPreview.revealDiffChange(stop.originalLine, stop.originalLineCount);
}


export interface DynamicPreviewSettings {
	readonly resourceColumn: vscode.ViewColumn;
	readonly previewColumn: vscode.ViewColumn;
	readonly locked: boolean;
}

class PreviewStore<T extends IManagedMarkdownPreview> extends Disposable {

	readonly #previews = new Set<T>();

	public override dispose(): void {
		super.dispose();
		for (const preview of this.#previews) {
			preview.dispose();
		}
		this.#previews.clear();
	}

	[Symbol.iterator](): Iterator<T> {
		return this.#previews[Symbol.iterator]();
	}

	public get(resource: vscode.Uri, previewSettings: DynamicPreviewSettings): T | undefined {
		const previewColumn = this.#resolvePreviewColumn(previewSettings);
		for (const preview of this.#previews) {
			if (preview.matchesResource(resource, previewColumn, previewSettings.locked)) {
				return preview;
			}
		}
		return undefined;
	}

	public add(preview: T) {
		this.#previews.add(preview);
	}

	public delete(preview: T) {
		this.#previews.delete(preview);
	}

	#resolvePreviewColumn(previewSettings: DynamicPreviewSettings): vscode.ViewColumn | undefined {
		if (previewSettings.previewColumn === vscode.ViewColumn.Active) {
			return vscode.window.tabGroups.activeTabGroup.viewColumn;
		}

		if (previewSettings.previewColumn === vscode.ViewColumn.Beside) {
			return vscode.window.tabGroups.activeTabGroup.viewColumn + 1;
		}

		return previewSettings.previewColumn;
	}
}

export class MarkdownPreviewManager extends Disposable implements vscode.WebviewPanelSerializer, vscode.CustomTextEditorProvider {

	readonly #topmostLineMonitor = new TopmostLineMonitor();
	readonly #previewConfigurations = new MarkdownPreviewConfigurationManager();

	readonly #dynamicPreviews = this._register(new PreviewStore<DynamicMarkdownPreview>());
	readonly #staticPreviews = this._register(new PreviewStore<StaticMarkdownPreview>());
	readonly #diffSessions = new Map<vscode.WebviewPanel, DiffNavigationSession>();

	#activePreview: IManagedMarkdownPreview | undefined = undefined;

	readonly #contentProvider: MdDocumentRenderer;
	readonly #logger: ILogger;
	readonly #contributions: MarkdownContributionProvider;
	readonly #opener: MdLinkOpener;
	readonly #renderedDiffWarning: RenderedDiffWarningManager;

	public constructor(
		contentProvider: MdDocumentRenderer,
		logger: ILogger,
		contributions: MarkdownContributionProvider,
		opener: MdLinkOpener,
		workspaceState: vscode.Memento,
	) {
		super();

		this.#contentProvider = contentProvider;
		this.#logger = logger;
		this.#contributions = contributions;
		this.#opener = opener;
		this.#renderedDiffWarning = this._register(new RenderedDiffWarningManager(workspaceState));

		this._register(vscode.window.registerWebviewPanelSerializer(DynamicMarkdownPreview.viewType, this));

		this._register(vscode.window.registerCustomEditorProvider(StaticMarkdownPreview.customEditorViewType, this, {
			webviewOptions: { enableFindWidget: true }
		}));

		this._register(vscode.window.onDidChangeActiveTextEditor(textEditor => {
			// When at a markdown file, apply existing scroll settings
			if (textEditor?.document && isMarkdownFile(textEditor.document)) {
				const line = this.#topmostLineMonitor.getPreviousStaticEditorLineByUri(textEditor.document.uri);
				if (typeof line === 'number') {
					scrollEditorToLine(line, textEditor);
				}
			}
		}));
	}

	public refresh() {
		for (const preview of this.#dynamicPreviews) {
			preview.refresh();
		}
		for (const preview of this.#staticPreviews) {
			preview.refresh();
		}
	}

	public updateConfiguration() {
		for (const preview of this.#dynamicPreviews) {
			preview.updateConfiguration();
		}
		for (const preview of this.#staticPreviews) {
			preview.updateConfiguration();
		}
	}

	public openDynamicPreview(
		resource: vscode.Uri,
		settings: DynamicPreviewSettings
	): void {
		const scrollLocation = resource.fragment ? new StartingScrollFragment(resource.fragment) : this.#getActiveTextEditorScrollLocation(resource);
		let preview = this.#dynamicPreviews.get(resource, settings);
		if (preview) {
			preview.reveal(settings.previewColumn);
		} else {
			preview = this.#createNewDynamicPreview(resource, settings, scrollLocation);
		}

		preview.update(
			resource,
			scrollLocation
		);
	}

	public get activePreviewResource() {
		return this.#activePreview?.resource;
	}

	public get activePreviewResourceColumn() {
		return this.#activePreview?.resourceColumn;
	}

	public findPreview(resource: vscode.Uri): IManagedMarkdownPreview | undefined {
		for (const preview of [...this.#dynamicPreviews, ...this.#staticPreviews]) {
			if (preview.resource.fsPath === resource.fsPath) {
				return preview;
			}
		}
		return undefined;
	}

	public toggleLock() {
		const preview = this.#activePreview;
		if (preview instanceof DynamicMarkdownPreview) {
			preview.toggleLock();

			// Close any previews that are now redundant, such as having two dynamic previews in the same editor group
			for (const otherPreview of this.#dynamicPreviews) {
				if (otherPreview !== preview && preview.matches(otherPreview)) {
					otherPreview.dispose();
				}
			}
		}
	}

	public openDocumentLink(linkText: string, fromResource: vscode.Uri) {
		const viewColumn = this.findPreview(fromResource)?.resourceColumn;
		return this.#opener.openDocumentLink(linkText, fromResource, viewColumn);
	}

	public async deserializeWebviewPanel(
		webview: vscode.WebviewPanel,
		state: any
	): Promise<void> {
		try {
			const resource = vscode.Uri.parse(state.resource);
			const locked = state.locked;
			const line = state.line;
			const resourceColumn = state.resourceColumn;

			const preview = DynamicMarkdownPreview.revive(
				{ resource, locked, line, resourceColumn },
				webview,
				this.#contentProvider,
				this.#previewConfigurations,
				this.#logger,
				this.#topmostLineMonitor,
				this.#contributions,
				this.#opener);

			this.#registerDynamicPreview(preview);
		} catch (e) {
			console.error(e);

			webview.webview.html = /* html */`<!DOCTYPE html>
			<html lang="en">
			<head>
				<meta charset="UTF-8">

				<!-- Disable pinch zooming -->
				<meta name="viewport"
					content="width=device-width, initial-scale=1.0, maximum-scale=1.0, minimum-scale=1.0, user-scalable=no">

				<title>Markdown Preview</title>

				<style>
					html, body {
						min-height: 100%;
						height: 100%;
					}

					.error-container {
						display: flex;
						justify-content: center;
						align-items: center;
						text-align: center;
					}
				</style>

				<meta http-equiv="Content-Security-Policy" content="default-src 'none';">
			</head>
			<body class="error-container">
				<p>${vscode.l10n.t("An unexpected error occurred while restoring the Markdown preview.")}</p>
			</body>
			</html>`;
		}
	}

	public async resolveCustomTextEditor(
		document: vscode.TextDocument,
		webview: vscode.WebviewPanel
	): Promise<void> {
		this.#resolveCustomTextEditor(document, webview);
	}

	public async resolveCustomTextEditorInlineDiff(
		documents: vscode.CustomEditorDiffDocuments<vscode.TextDocument>,
		webview: vscode.WebviewPanel
	): Promise<void> {
		const lineDiffProvider = new MarkdownPreviewLineDiffProvider(documents.original, documents.modified);
		const preview = this.#resolveCustomTextEditor(documents.modified, webview, () => lineDiffProvider.getModifiedLineChanges());
		this.#refreshPreviewWhenDocumentChanges(preview, documents.original);
	}

	public async resolveCustomTextEditorSideBySideDiff(
		documents: vscode.CustomEditorDiffDocuments<vscode.TextDocument>,
		webviewPanels: vscode.CustomEditorSideBySideDiffWebviewPanels
	): Promise<void> {
		const lineDiffProvider = new MarkdownPreviewLineDiffProvider(documents.original, documents.modified);
		const channelName = `md-diff-scroll-${generateUuid()}`;
		const originalPreview = this.#resolveCustomTextEditor(
			documents.original, webviewPanels.original,
			() => lineDiffProvider.getOriginalLineChanges(),
			async () => ({
				channelName,
				role: 'original' as const,
				lineMappings: [...await lineDiffProvider.getModifiedToOriginalMappings()],
			}));
		const modifiedPreview = this.#resolveCustomTextEditor(
			documents.modified, webviewPanels.modified,
			() => lineDiffProvider.getModifiedLineChanges(),
			async () => ({
				channelName,
				role: 'modified' as const,
				lineMappings: [...await lineDiffProvider.getOriginalToModifiedMappings()],
			}));
		this.#refreshPreviewWhenDocumentChanges(originalPreview, documents.modified);
		this.#refreshPreviewWhenDocumentChanges(modifiedPreview, documents.original);

		const session: DiffNavigationSession = {
			lineDiffProvider,
			originalPreview,
			modifiedPreview,
			lastIndex: undefined,
		};
		this.#diffSessions.set(webviewPanels.modified, session);
		modifiedPreview.onDispose(() => {
			if (this.#diffSessions.get(webviewPanels.modified) === session) {
				this.#diffSessions.delete(webviewPanels.modified);
			}
		});
	}

	/** Navigates to the next or previous change in a side-by-side Markdown diff. */
	public navigateCustomTextEditorDiffChange(
		webviewPanel: vscode.WebviewPanel,
		direction: vscode.CustomEditorDiffChangeDirection,
		token: vscode.CancellationToken,
	): Promise<void> {
		const navigationDirection = direction === vscode.CustomEditorDiffChangeDirection.Next ? 'next' : 'previous';
		return navigateDiffSession(this.#diffSessions.get(webviewPanel), navigationDirection, token);
	}

	#resolveCustomTextEditor(
		document: vscode.TextDocument,
		webview: vscode.WebviewPanel,
		getLineChanges?: () => MarkdownPreviewLineChanges | Promise<MarkdownPreviewLineChanges | undefined> | undefined,
		getDiffScrollSync?: () => DiffScrollSyncData | Promise<DiffScrollSyncData | undefined> | undefined,
	): StaticMarkdownPreview {
		const lineNumber = this.#topmostLineMonitor.getPreviousTextEditorLineByUri(document.uri);
		const preview = StaticMarkdownPreview.revive(
			document.uri,
			webview,
			this.#contentProvider,
			this.#previewConfigurations,
			this.#topmostLineMonitor,
			this.#logger,
			this.#contributions,
			this.#opener,
			lineNumber,
			getLineChanges,
			getDiffScrollSync
		);
		this.#registerStaticPreview(preview);
		this.#setActivePreview(preview);
		return preview;
	}

	#refreshPreviewWhenDocumentChanges(preview: StaticMarkdownPreview, document: vscode.TextDocument): void {
		const listener = vscode.workspace.onDidChangeTextDocument(event => {
			if (event.document.uri.toString() === document.uri.toString()) {
				preview.refresh();
			}
		});
		preview.onDispose(() => listener.dispose());
	}

	#createNewDynamicPreview(
		resource: vscode.Uri,
		previewSettings: DynamicPreviewSettings,
		scrollLocation: StartingScrollLocation | undefined,
	): DynamicMarkdownPreview {
		const preview = DynamicMarkdownPreview.create(
			{
				resource,
				resourceColumn: previewSettings.resourceColumn,
				locked: previewSettings.locked,
				line: scrollLocation?.type === 'line' ? scrollLocation.line : undefined,
			},
			previewSettings.previewColumn,
			this.#contentProvider,
			this.#previewConfigurations,
			this.#logger,
			this.#topmostLineMonitor,
			this.#contributions,
			this.#opener);

		this.#setActivePreview(preview);
		return this.#registerDynamicPreview(preview);
	}

	#getActiveTextEditorScrollLocation(resource: vscode.Uri): StartingScrollLine | undefined {
		const editor = vscode.window.activeTextEditor;
		if (editor?.document.uri.toString() !== resource.toString()) {
			return undefined;
		}

		const line = getVisibleLine(editor);
		return typeof line === 'number' ? new StartingScrollLine(line) : undefined;
	}

	#registerDynamicPreview(preview: DynamicMarkdownPreview): DynamicMarkdownPreview {
		this.#dynamicPreviews.add(preview);

		preview.onDispose(() => {
			this.#dynamicPreviews.delete(preview);
		});

		this.#trackActive(preview);

		preview.onDidChangeViewState(() => {
			// Remove other dynamic previews in our column
			disposeAll(Array.from(this.#dynamicPreviews).filter(otherPreview => preview !== otherPreview && preview.matches(otherPreview)));
		});
		return preview;
	}

	#registerStaticPreview(preview: StaticMarkdownPreview): StaticMarkdownPreview {
		this.#staticPreviews.add(preview);

		preview.onDispose(() => {
			this.#staticPreviews.delete(preview);
		});

		this.#trackActive(preview);
		return preview;
	}

	#trackActive(preview: IManagedMarkdownPreview): void {
		preview.onDidChangeViewState(({ webviewPanel }) => {
			this.#setActivePreview(webviewPanel.active ? preview : undefined);
		});

		preview.onDispose(() => {
			if (this.#activePreview === preview) {
				this.#setActivePreview(undefined);
			}
		});
	}

	#setActivePreview(preview: IManagedMarkdownPreview | undefined): void {
		this.#activePreview = preview;
		this.#renderedDiffWarning.setActiveDiffPreview(!!preview?.isDiffView);
	}

}
