/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as vscode from 'vscode';
import { HubRpcConnection, type InterfaceHandlers } from '@vscode/hubrpc';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { Disposable, disposeAll } from '../util/dispose';
import { getRangeFromPositionOrRange, MdLinkOpener } from '../util/openDocumentLink';
import { areUrisEqual, getMarkdownLocalResourceRoots } from '../util/resources';
import { ChangedLineRange, MarkdownPreviewLineDiffProvider } from './lineDiff';
import { TextDocumentSync, type DocumentTextChange, type SyncedTextDocument } from '@vscode/web-editors';
import { vsCodeLineBreak, vsCodeTextDocument } from '@vscode/web-editors/vscode';
import { encodeWebviewInitialState } from './webviewInitialState';
import type { ILogger } from '../logging';
import type { ResolvedDocumentLinkTarget } from '../client/protocol';
import {
	codeBlockEditorInsertActionsEqual,
	codeBlockEditorPresentationEqual,
	type MarkdownCodeBlockEditorProvider,
	type MarkdownCodeBlockEditorSandbox,
	type MarkdownContributionProvider,
} from '../markdownExtensions';
import { generateUuid } from '../util/uuid';
import { MarkdownEditorRichLinkController } from './markdownEditorRichLinks';
import { clampMarkdownEditorZoomPercent, codeBlockEditorPresentation, DEFAULT_MARKDOWN_EDITOR_ZOOM_PERCENT, MARKDOWN_EDITOR_ZOOM_STEP_PERCENT, markdownEditorHost, markdownEditorRenderer, mergeCodeBlockEditorPresentation, stepMarkdownEditorZoomDelta, type CodeBlockEditorProviderDefinition, type MarkdownEditorComment, type MarkdownEditorCommentAction, type MarkdownEditorCommentReaction, type MarkdownEditorCommentThread, type MarkdownEditorConfiguration, type ResolvedCodeBlockEditor } from './markdownEditorProtocol';
import { createMarkdownEditorRpcConnection, MarkdownEditorRpcTransport } from './markdownEditorRpc';
import { MarkdownEditorRename, renameApi } from './markdownEditorRename';
import { completionApi, MarkdownEditorLanguageFeatures } from './markdownEditorLanguageFeatures';
import { MarkdownEditorImagePaste } from './markdownEditorImagePaste';
import { MarkdownEditorNavigation } from './markdownEditorNavigation';
import { MarkdownEditorUndoGrouper } from './markdownEditorUndoGrouping';
import { MarkdownEditorSessionTelemetry, type MarkdownEditorViewState } from './markdownEditorTelemetry';
import { MAX_SCANNED_DOCUMENT_LENGTH, scanMarkdownFeatures } from './markdownDocumentFeatures';
import { MarkdownPreviewConfiguration } from './previewConfig';

/** Delay before a new Markdown editor's document is scanned for telemetry, to stay off the open path. */
const FEATURE_SCAN_DELAY_MS = 2_000;
import type { TelemetryReporter } from '../telemetryReporter';

export interface MarkdownCodeBlockEditorApiV1 {
	getProvider(providerId: string): MarkdownCodeBlockEditorProviderApi | undefined;
}

export interface MarkdownCodeBlockEditorApiV2 {
	getProvider(providerId: string): MarkdownCodeBlockEditorProviderApi | undefined;
}

interface MarkdownCodeBlockEditorProviderApi {
	resolve(
		request: {
			readonly providerId: string;
			readonly language: string;
			readonly documentUri: vscode.Uri;
		},
		token: vscode.CancellationToken,
	): vscode.ProviderResult<ProviderResolvedCodeBlockEditor>;
	createHostTransport?(
		transport: MarkdownCodeBlockEditorHostTransport,
		token: vscode.CancellationToken,
	): vscode.ProviderResult<vscode.Disposable>;
	/** Fires when {@link resolve} would return a different descriptor, for example after a setting changed. Open editors resolve again. */
	readonly onDidChange?: vscode.Event<void>;
}

interface ProviderResolvedCodeBlockEditor {
	readonly content:
	| { readonly html: string; readonly baseUri?: vscode.Uri; readonly uri?: undefined }
	| { readonly html?: undefined; readonly uri: vscode.Uri };
	readonly contentType?: 'text' | 'json';
	readonly cacheKey?: string;
	readonly runtimeKey?: string;
	readonly initialHeight?: number;
	readonly presentation?: ResolvedCodeBlockEditor['presentation'];
	readonly sandbox?: MarkdownCodeBlockEditorSandbox;
}

interface MarkdownCodeBlockEditorHostTransport {
	readonly runtimeKey: string;
	readonly onDidReceiveMessage: vscode.Event<unknown>;
	readonly onDidDispose: vscode.Event<void>;
	sendMessage(message: unknown): void;
}

/**
 * Owns the private RPC connection for one webview, replacing it on each HTML reload.
 */
class AuthenticatedWebview implements vscode.Disposable {

	#messageSecret = generateUuid();
	#connection: HubRpcConnection<undefined>;
	#handlers: InterfaceHandlers<typeof markdownEditorHost> | undefined;
	readonly #onReady = new vscode.EventEmitter<void>();
	readonly onReady = this.#onReady.event;
	#ready = false;
	#publishedReady = false;
	#disposed = false;
	readonly #onDidConnect: (connection: HubRpcConnection) => void;

	/** @param onDidConnect Receives each new connection, to sync the editor's content over it. */
	constructor(readonly webview: vscode.Webview, readonly logger: ILogger, onDidConnect: (connection: HubRpcConnection) => void) {
		this.#onDidConnect = onDidConnect;
		this.#connection = this.#connect();
	}

	#connect(): HubRpcConnection<undefined> {
		const connection = createMarkdownEditorRpcConnection(new MarkdownEditorRpcTransport(
			this.#messageSecret,
			message => this.webview.postMessage(message),
			listener => this.webview.onDidReceiveMessage(listener),
		), (operation, error) => {
			if (!this.#disposed) {
				this.logger.trace('Markdown editor RPC', operation, error);
			}
		});
		this.#onDidConnect(connection);
		return connection;
	}

	get renderer() {
		return this.#connection.get(markdownEditorRenderer);
	}

	get ready(): boolean {
		return this.#ready;
	}

	async whenReady(token: vscode.CancellationToken): Promise<void> {
		if (this.#disposed || token.isCancellationRequested) {
			throw new vscode.CancellationError();
		}
		if (this.#publishedReady) {
			return;
		}
		const pending = Promise.withResolvers<void>();
		const ready = this.onReady(() => {
			if (this.#disposed) { pending.reject(new vscode.CancellationError()); } else { pending.resolve(); }
		});
		const cancel = token.onCancellationRequested(() => pending.reject(new vscode.CancellationError()));
		try {
			if (this.#disposed || token.isCancellationRequested) { pending.reject(new vscode.CancellationError()); }
			else if (this.#publishedReady) { pending.resolve(); }
			await pending.promise;
		} finally {
			ready.dispose();
			cancel.dispose();
		}
	}

	setHandlers(handlers: InterfaceHandlers<typeof markdownEditorHost>): void {
		this.#handlers = handlers;
		this.#connection.register(markdownEditorHost, handlers);
	}

	acceptReady(): void {
		this.#ready = true;
	}

	publishReady(): void {
		this.#publishedReady = true;
		this.#onReady.fire();
	}

	reset(): void {
		this.#ready = false;
		this.#publishedReady = false;
		this.#connection.close();
		this.#messageSecret = generateUuid();
		this.#connection = this.#connect();
		if (this.#handlers) {
			this.#connection.register(markdownEditorHost, this.#handlers);
		}
	}

	get messageSecret(): string {
		return this.#messageSecret;
	}

	report(operation: string, request: Promise<void> | void): void {
		void request?.catch(error => {
			if (!this.#disposed) {
				this.logger.trace('Markdown editor RPC', operation, error);
			}
		});
	}

	dispose(): void {
		this.#disposed = true;
		this.#ready = false;
		this.#connection.close();
		this.#onReady.fire();
		this.#onReady.dispose();
	}
}

class CodeBlockEditorHostTransportState implements vscode.Disposable {
	readonly #onDidReceiveMessage = new vscode.EventEmitter<unknown>();
	readonly #onDidDispose = new vscode.EventEmitter<void>();
	readonly #pendingMessages: unknown[] = [];
	#providerDisposable: vscode.Disposable | undefined;
	#ready = false;
	#disposed = false;

	readonly transport: MarkdownCodeBlockEditorHostTransport;

	constructor(runtimeKey: string, sendMessage: (message: unknown) => void) {
		this.transport = Object.freeze({
			runtimeKey,
			onDidReceiveMessage: this.#onDidReceiveMessage.event,
			onDidDispose: this.#onDidDispose.event,
			sendMessage: (message: unknown) => {
				if (this.#disposed) {
					throw new Error('Code block editor host transport is disposed');
				}
				sendMessage(message);
			},
		});
	}

	acceptMessage(message: unknown): void {
		if (this.#disposed) {
			return;
		}
		if (!this.#ready) {
			this.#pendingMessages.push(message);
			return;
		}
		this.#onDidReceiveMessage.fire(message);
	}

	setReady(providerDisposable: vscode.Disposable | undefined): void {
		if (this.#disposed) {
			providerDisposable?.dispose();
			return;
		}
		this.#providerDisposable = providerDisposable;
		this.#ready = true;
		for (const message of this.#pendingMessages.splice(0)) {
			this.#onDidReceiveMessage.fire(message);
		}
	}

	dispose(): void {
		if (this.#disposed) {
			return;
		}
		this.#disposed = true;
		this.#pendingMessages.length = 0;
		this.#onDidDispose.fire();
		this.#providerDisposable?.dispose();
		this.#onDidReceiveMessage.dispose();
		this.#onDidDispose.dispose();
	}
}

/**
 * Experimental hybrid (WYSIWYG) Markdown editor backed by the
 * `@vscode/markdown-editor` component. The {@link vscode.TextDocument} remains
 * the single source of truth, so native undo/redo, dirty state and hot-exit are
 * preserved.
 */
export class MarkdownEditorProvider extends Disposable implements vscode.CustomTextEditorProvider {

	public static readonly viewType = 'vscode.markdown.editor';

	/**
	 * Memento key under which the last chosen edit/read-only mode is remembered.
	 * The value is a single global default shared by every Markdown editor, so
	 * flipping the lock in one editor becomes the initial mode for the next.
	 */
	static readonly #readonlyStateKey = 'markdown.editor.readonly';

	readonly #mediaRoot: vscode.Uri;
	readonly #extensionUri: vscode.Uri;
	readonly #globalState: vscode.Memento;
	readonly #linkOpener: MdLinkOpener;
	readonly #contributions: MarkdownContributionProvider;
	readonly #logger: ILogger;
	readonly #tryOpenLink: (href: string, fromResource: vscode.Uri) => Promise<boolean>;
	readonly #telemetryReporter: TelemetryReporter;
	readonly #telemetrySessions = new Set<MarkdownEditorSessionTelemetry>();
	readonly #webviewPanels = new Map<vscode.WebviewPanel, { webview: AuthenticatedWebview; formatDocument: () => Promise<void> }>();
	readonly #configurationUpdaters = new Map<vscode.WebviewPanel, { readonly document: vscode.TextDocument; readonly post: () => void }>();
	#zoomDelta = 0;
	readonly #navigation = new Map<vscode.WebviewPanel, MarkdownEditorNavigation>();
	readonly #focusedWebviewPanels = new Set<vscode.WebviewPanel>();
	readonly #providerApis = new Map<string, Promise<MarkdownCodeBlockEditorProviderApi | undefined>>();
	readonly #resolvedCodeBlockEditors = new Map<string, Promise<ResolvedCodeBlockEditor | undefined>>();
	readonly #resolvedCodeBlockEditorResources = new Set<string>();
	readonly #providerApiListeners: vscode.Disposable[] = [];
	readonly #onDidChangeCodeBlockEditorProvider = this._register(new vscode.EventEmitter<void>());

	constructor(
		extensionUri: vscode.Uri,
		globalState: vscode.Memento,
		linkOpener: MdLinkOpener,
		contributions: MarkdownContributionProvider,
		logger: ILogger,
		tryOpenLink: (href: string, fromResource: vscode.Uri) => Promise<boolean>,
		telemetryReporter: TelemetryReporter,
	) {
		super();
		this.#extensionUri = extensionUri;
		this.#globalState = globalState;
		this.#linkOpener = linkOpener;
		this.#contributions = contributions;
		this.#logger = logger;
		this.#tryOpenLink = tryOpenLink;
		this.#telemetryReporter = telemetryReporter;
		this.#mediaRoot = vscode.Uri.joinPath(this.#extensionUri, 'markdown-editor-out');
		// Editors still open when the extension deactivates (window closed or reloaded) end here.
		this._register(new vscode.Disposable(() => this.endTelemetrySessions()));
		this._register(new vscode.Disposable(() => {
			void vscode.commands.executeCommand('setContext', 'markdownEditorFocus', false);
			void vscode.commands.executeCommand('setContext', 'markdownEditorEditable', false);
		}));
		this._register(new vscode.Disposable(() => disposeAll(this.#providerApiListeners.splice(0))));
	}

	public async resolveCustomTextEditor(
		document: vscode.TextDocument,
		webviewPanel: vscode.WebviewPanel,
		token: vscode.CancellationToken,
		openContext?: vscode.CustomTextEditorOpenContext,
	): Promise<void> {
		// Opening a new plain text file in the Markdown editor turns it into a Markdown scratchpad
		if (document.uri.scheme === 'untitled' && document.languageId === 'plaintext') {
			document = await vscode.languages.setTextDocumentLanguage(document, 'markdown');
		}
		await this.#resolveEditor(document, webviewPanel, token, undefined, openContext?.initialMode);
	}

	public async resolveCustomTextEditorInlineDiff(
		documents: vscode.CustomEditorDiffDocuments<vscode.TextDocument>,
		webviewPanel: vscode.WebviewPanel,
		token: vscode.CancellationToken,
	): Promise<void> {
		await this.#resolveEditor(documents.modified, webviewPanel, token, documents.original);
	}

	public resolveCustomTextEditorNavigation(
		_document: vscode.TextDocument,
		webviewPanel: vscode.WebviewPanel,
		token: vscode.CancellationToken,
	): vscode.CustomTextEditorNavigation {
		const navigation = this.#navigation.get(webviewPanel);
		if (!navigation || token.isCancellationRequested) {
			throw new vscode.CancellationError();
		}
		return navigation;
	}

	async #resolveEditor(document: vscode.TextDocument, webviewPanel: vscode.WebviewPanel, token: vscode.CancellationToken, originalDocument?: vscode.TextDocument, initialMode?: vscode.CustomTextEditorInitialMode): Promise<void> {
		if (!vscode.workspace.isTrusted) {
			const cancel = { title: vscode.l10n.t("Cancel"), isCloseAffordance: true };
			const openAnyway = { title: vscode.l10n.t("Open Anyway") };
			const choice = await vscode.window.showWarningMessage(
				vscode.l10n.t("This Markdown file is in an untrusted workspace. Do you want to open it anyway?"),
				{
					modal: true,
					detail: vscode.l10n.t("For your security, only continue if you trust the source of this Markdown file."),
				},
				cancel,
				openAnyway,
			);
			if (choice !== openAnyway || token.isCancellationRequested) {
				webviewPanel.dispose();
				return;
			}
		}

		if (token.isCancellationRequested) {
			return;
		}
		const vsCodeDocument = vsCodeTextDocument(document);
		const undoGrouper = new MarkdownEditorUndoGrouper();
		let applyingEditorEdit = false;
		let bufferedChanges: { readonly text: string; readonly change: DocumentTextChange }[] | undefined;
		let replayTextOverride: string | undefined;
		const onDidChangeText = new vscode.EventEmitter<DocumentTextChange>();
		const forwardDocumentChange = vsCodeDocument.onDidChangeText(change => {
			if (bufferedChanges) {
				bufferedChanges.push({ text: vsCodeDocument.getText(), change });
				return;
			}
			onDidChangeText.fire(change);
		});
		const replayChange = (text: string, change: DocumentTextChange): void => {
			replayTextOverride = text;
			try {
				onDidChangeText.fire(change);
			} finally {
				replayTextOverride = undefined;
			}
		};
		// Counts the editor's own writes for telemetry
		const editorWrites = new vscode.EventEmitter<void>();
		const syncedDocument: SyncedTextDocument = {
			get version() { return vsCodeDocument.version; },
			getText: () => replayTextOverride ?? vsCodeDocument.getText(),
			applyEdits: async (version, edits) => {
				if (document.isReadonly || document.version !== version) {
					undoGrouper.reset();
					return false;
				}
				const deletedText = edits.length === 1 && edits[0].length > 0
					? document.getText(new vscode.Range(document.positionAt(edits[0].offset), document.positionAt(edits[0].offset + edits[0].length)))
					: '';
				const steps = undoGrouper.planEdits(edits, deletedText);
				const buffer: { readonly text: string; readonly change: DocumentTextChange }[] = [];
				applyingEditorEdit = true;
				bufferedChanges = buffer;
				let applied = false;
				try {
					if (steps.length === 1) {
						const edit = new vscode.WorkspaceEdit();
						for (const { offset, length, newText } of steps[0].edits) {
							edit.replace(document.uri, new vscode.Range(document.positionAt(offset), document.positionAt(offset + length)), newText);
						}
						applied = await vscode.workspace.applyEdit(edit, steps[0].metadata);
					} else {
						let pos = document.positionAt(edits[0].offset);
						const workspaceSteps: vscode.WorkspaceEditUndoStep[] = steps.map(step => {
							const edit = new vscode.WorkspaceEdit();
							const insertion = step.edits[0];
							edit.replace(document.uri, new vscode.Range(pos, pos), insertion.newText);
							pos = advancePosition(pos, insertion.newText);
							return { edit, metadata: step.metadata };
						});
						applied = await vscode.workspace.applyEditSequence(workspaceSteps);
					}
				} finally {
					applyingEditorEdit = false;
					bufferedChanges = undefined;
				}

				if (!applied) {
					undoGrouper.reset();
					for (const entry of buffer) {
						replayChange(entry.text, entry.change);
					}
					return false;
				}

				for (const step of steps) {
					step.commit();
				}
				// Our atomic write applied `steps.length` segments starting from `version`, so
				// the first `steps.length` buffered change events belong to this write; coalesce
				// them into one event for TextDocumentSync and replay any subsequent external edits.
				const ourCount = Math.min(steps.length, buffer.length);
				if (ourCount === 1) {
					replayChange(buffer[0].text, buffer[0].change);
				} else if (ourCount > 1) {
					replayChange(buffer[ourCount - 1].text, {});
				}
				if (buffer.length > ourCount) {
					undoGrouper.reset();
					for (let i = ourCount; i < buffer.length; i++) {
						replayChange(buffer[i].text, buffer[i].change);
					}
				}
				editorWrites.fire();
				return true;
			},
			onDidChangeText: onDidChangeText.event,
		};
		const sync = new TextDocumentSync(syncedDocument, { onError: (message, error) => this.#logger.trace('Markdown editor', message, error) });
		webviewPanel.onDidDispose(() => {
			undoGrouper.dispose();
			forwardDocumentChange.dispose();
			onDidChangeText.dispose();
			vsCodeDocument.dispose();
			editorWrites.dispose();
		});
		const webview = new AuthenticatedWebview(webviewPanel.webview, this.#logger, connection => sync.connect(connection));
		const codeBlockEditorProviders = this.#loadCodeBlockEditorProviders(webviewPanel.webview);
		this.#wireSingle(document, webviewPanel, originalDocument, codeBlockEditorProviders, webview, sync, editorWrites.event, undoGrouper, () => applyingEditorEdit, initialMode);
	}

	/**
	 * New untitled and empty documents open in edit mode: there is nothing to read yet, so the
	 * user wants to write. Other documents open in the last chosen mode, unless the opener
	 * requested a specific {@link initialMode}.
	 */
	#getInitialReadonly(document: vscode.TextDocument, initialMode?: vscode.CustomTextEditorInitialMode): boolean {
		if (initialMode !== undefined) {
			return initialMode === vscode.CustomTextEditorInitialMode.Read;
		}
		if (document.uri.scheme === 'untitled' || document.getText().length === 0) {
			return false;
		}
		const configuredInitialMode = vscode.workspace.getConfiguration('markdown.editor').get<'read' | 'edit'>('initialMode', 'read');
		return this.#globalState.get(MarkdownEditorProvider.#readonlyStateKey, configuredInitialMode !== 'edit');
	}

	#configureWebview(document: vscode.TextDocument, editorWebview: AuthenticatedWebview, text: string, readonly: boolean, documentReadonly: boolean): void {
		const webview = editorWebview.webview;
		const codeBlockEditorResourceRoots = vscode.workspace.isTrusted
			? this.#contributions.contributions.codeBlockEditorProviders.map(provider => provider.extension.extensionUri)
			: [];
		webview.options = {
			enableScripts: true,
			localResourceRoots: getMarkdownLocalResourceRoots(document.uri, [this.#mediaRoot, ...codeBlockEditorResourceRoots], {
				includeWorkspaceResources: vscode.workspace.isTrusted,
			}),
		};
		webview.html = this.#getHtml(document, webview, editorWebview.messageSecret, text, readonly, documentReadonly);
	}

	#wireSingle(
		document: vscode.TextDocument,
		webviewPanel: vscode.WebviewPanel,
		originalDocument: vscode.TextDocument | undefined,
		initialCodeBlockEditorProviders: Promise<readonly CodeBlockEditorProviderDefinition[]>,
		editorWebview: AuthenticatedWebview,
		sync: TextDocumentSync,
		editorWrites: vscode.Event<void>,
		undoGrouper: MarkdownEditorUndoGrouper,
		isApplyingEditorEdit: () => boolean,
		initialMode?: vscode.CustomTextEditorInitialMode,
	): void {
		let webviewReady = false;
		let documentReadonly = document.isReadonly;
		let userReadonly = this.#getInitialReadonly(document, initialMode);
		const isEffectiveReadonly = (): boolean => documentReadonly || userReadonly;
		const updateEditableContext = () => {
			if (webviewPanel.active) {
				void vscode.commands.executeCommand('setContext', 'markdownEditorEditable', !isEffectiveReadonly());
			}
		};
		// Inline diff editors are not usage sessions of the Markdown editor itself
		const telemetry = originalDocument ? undefined : this.#startTelemetrySession(document, webviewPanel, isEffectiveReadonly());
		let codeBlockEditorProviders: readonly CodeBlockEditorProviderDefinition[] | undefined;
		let contributionUpdate = 0;
		const resolveCancellation = new vscode.CancellationTokenSource();
		this.#webviewPanels.set(webviewPanel, {
			webview: editorWebview,
			formatDocument: async () => {
				await sync.drain();
				if (isEffectiveReadonly() || !webviewPanel.active || resolveCancellation.token.isCancellationRequested) {
					return;
				}
				undoGrouper.reset(true);
				await vscode.commands.executeCommand('_workbench.formatActiveDocument', document.uri);
			},
		});

		const hostTransports = new Map<string, CodeBlockEditorHostTransportState>();
		const disposeHostTransport = (runtimeId: string, expected?: CodeBlockEditorHostTransportState): void => {
			const transport = hostTransports.get(runtimeId);
			if (transport && (!expected || transport === expected)) {
				hostTransports.delete(runtimeId);
				transport.dispose();
			}
		};
		const disposeHostTransports = (): void => {
			for (const runtimeId of Array.from(hostTransports.keys())) {
				disposeHostTransport(runtimeId);
			}
		};
		const createHostTransport = (
			runtimeId: string,
			providerId: string,
			runtimeKey: string,
		): void => {
			disposeHostTransport(runtimeId);
			const contribution = this.#contributions.contributions.codeBlockEditorProviders.find(candidate => candidate.id === providerId);
			if (contribution?.source.kind !== 'exportApi' || contribution.source.apiVersion < 2 || !vscode.workspace.isTrusted) {
				return;
			}
			const state = new CodeBlockEditorHostTransportState(
				runtimeKey,
				message => editorWebview.report('Publish code block editor message', editorWebview.renderer.codeBlockEditorHostTransportMessage({
					runtimeId,
					message,
				})),
			);
			hostTransports.set(runtimeId, state);
			void this.#initializeCodeBlockEditorHostTransport(contribution, state, resolveCancellation.token).then(initialized => {
				if (!initialized) {
					disposeHostTransport(runtimeId, state);
				}
			}, error => {
				if (!resolveCancellation.token.isCancellationRequested) {
					this.#logger.trace('Markdown code block editor', `Provider ${providerId} failed to initialize a host transport`, error);
				}
				disposeHostTransport(runtimeId, state);
			});
		};
		const richLinks = new MarkdownEditorRichLinkController(
			document,
			this.#linkOpener,
			this.#logger,
			params => editorWebview.renderer.richLinkPresentations(params),
		);
		const postConfiguration = (): void => {
			editorWebview.report('Update configuration', editorWebview.renderer.configurationChanged(getMarkdownEditorConfiguration(document, documentReadonly, this.#zoomDelta)));
		};
		this.#configurationUpdaters.set(webviewPanel, {
			document,
			post: () => {
				if (editorWebview.ready) {
					postConfiguration();
				}
			},
		});
		const postCodeBlockEditorProviders = (): void => {
			if (webviewReady && codeBlockEditorProviders) {
				editorWebview.renderer.codeBlockEditorProviders({ codeBlockEditorProviders });
			}
		};
		const initialContributionUpdate = contributionUpdate;
		void initialCodeBlockEditorProviders.then(providers => {
			if (initialContributionUpdate !== contributionUpdate || resolveCancellation.token.isCancellationRequested) {
				return;
			}
			codeBlockEditorProviders = providers;
			postCodeBlockEditorProviders();
		}).catch(error => {
			if (!resolveCancellation.token.isCancellationRequested) {
				this.#logger.trace('Markdown code block editor', 'Failed to initialize contributed editors', error);
			}
		});

		const comments = this.#wireComments(document, editorWebview, sync);
		// Workspace edits made by this panel's own handlers (rename, completions, media paste)
		const applyPanelEdit = async (edit: vscode.WorkspaceEdit, metadata?: vscode.WorkspaceEditMetadata): Promise<boolean> => {
			if (documentReadonly) {
				return false;
			}
			undoGrouper.reset();
			const applied = await vscode.workspace.applyEdit(edit, metadata);
			if (applied) {
				telemetry?.session.recordEdit();
			}
			return applied;
		};
		const editorWriteListener = editorWrites(() => telemetry?.session.recordEdit());
		const rename = new MarkdownEditorRename(document, sync,
			() => !documentReadonly && webviewPanel.active && !resolveCancellation.token.isCancellationRequested,
			{ ...renameApi, apply: applyPanelEdit });
		const languageFeatures = new MarkdownEditorLanguageFeatures(document, sync,
			() => !documentReadonly && webviewPanel.active && !resolveCancellation.token.isCancellationRequested,
			{ ...completionApi, apply: applyPanelEdit });
		const imagePaste = new MarkdownEditorImagePaste(document, sync,
			() => !isEffectiveReadonly() && webviewPanel.active && !resolveCancellation.token.isCancellationRequested,
			request => editorWebview.renderer.readClipboardMedia(request),
			applyPanelEdit);
		const navigation = new MarkdownEditorNavigation(document, sync,
			() => editorWebview.renderer, token => editorWebview.whenReady(token));
		this.#navigation.set(webviewPanel, navigation);
		const diagnosticsChanged = (): void => {
			if (webviewReady && !resolveCancellation.token.isCancellationRequested) {
				void editorWebview.renderer.diagnosticsChanged({}).catch(error =>
					this.#logger.trace('Markdown editor', 'Failed to refresh diagnostics', error));
			}
		};
		const diagnosticListener = vscode.languages.onDidChangeDiagnostics(event => {
			if (event.uris.some(uri => uri.toString() === document.uri.toString())) { diagnosticsChanged(); }
		});
		editorWebview.setHandlers({
			selectionChanged: message => navigation.acceptSelection(message),
			undoEditHint: message => undoGrouper.acceptHint(
				message,
				(version, offset, assoc) => sync.trackFromEditor(version, offset, assoc),
				sync.text !== document.getText(),
			),
			getDiagnostics: () => languageFeatures.diagnostics(),
			completions: message => languageFeatures.completions(message),
			acceptCompletion: message => languageFeatures.accept(message),
			cancelCompletions: message => languageFeatures.cancel(message.requestId),
			pasteImages: message => imagePaste.paste(message),
			prepareRename: message => rename.prepare(message),
			rename: message => rename.rename(message),
			cancelRename: message => rename.cancel(message.requestId),
			ready: async (_message, _context, { signal }) => {
				richLinks.clear();
				webviewReady = true;
				editorWebview.acceptReady();
				signal.throwIfAborted();
				editorWebview.publishReady();
				postConfiguration();
				postCodeBlockEditorProviders();
				diagnosticsChanged();
			},

			resolveCodeBlockEditor: async (message, _context, { signal }) => {
				const provider = this.#contributions.contributions.codeBlockEditorProviders.find(candidate => candidate.id === message.providerId);
				const descriptor = provider
					? await this.#resolveCodeBlockEditor(provider, document.uri, message.language, editorWebview.webview)
					: undefined;
				signal.throwIfAborted();
				return { descriptor };
			},

			createCodeBlockEditorHostTransport: message => {
				createHostTransport(message.runtimeId, message.providerId, message.runtimeKey);
			},

			codeBlockEditorHostTransportMessage: message => {
				hostTransports.get(message.runtimeId)?.acceptMessage(message.message);
			},

			disposeCodeBlockEditorHostTransport: message => {
				disposeHostTransport(message.runtimeId);
			},

			codeBlockEditorDiagnostic: message => {
				this.#logger.trace('Markdown code block editor', message.message);
			},

			richLinkSubscriptions: message => {
				richLinks.updateSubscriptions(message);
			},

			insertActionTelemetry: message => {
				telemetry?.session.recordInsertAction(message);
			},

			editorFocusChanged: async message => {
				if (message.focused) {
					this.#focusedWebviewPanels.add(webviewPanel);
				} else {
					this.#focusedWebviewPanels.delete(webviewPanel);
					undoGrouper.reset();
				}
				await this.#updateEditorFocusContext();
			},


			setReadonly: async message => {
				if (documentReadonly) {
					return;
				}
				userReadonly = message.readonly;
				updateEditableContext();
				telemetry?.session.setMode(isEffectiveReadonly() ? 'read' : 'edit');
				await this.#globalState.update(MarkdownEditorProvider.#readonlyStateKey, message.readonly);
			},
			history: async (message, _context, { signal }) => {
				if (documentReadonly) {
					return;
				}
				// The TextDocument owns undo/redo, so route the chord to the built-in
				// command; the active custom editor input scopes it to this resource's
				// history, shared with the Edit menu and Command Palette. Write the
				// editor's changes first and only act while this panel is active, so the
				// chord cannot race a pending edit or land on a different document.
				await sync.drain();
				undoGrouper.reset(true);
				signal.throwIfAborted();
				if (!documentReadonly && webviewPanel.active && !resolveCancellation.token.isCancellationRequested) {
					await vscode.commands.executeCommand(message.command);
				}
			},
			openLink: async (message, _context, { signal }) => {
				// Link targets resolve against the document. Write the editor's
				// changes first so the resolved line/column matches the editor text.
				await sync.drain();
				signal.throwIfAborted();
				if (await this.#tryOpenLink(message.href, document.uri)) {
					return;
				}
				signal.throwIfAborted();
				const target = await this.#linkOpener.resolveDocumentLink(message.href, document.uri);
				signal.throwIfAborted();
				const openInModal = Boolean(message.middleClick) && vscode.workspace.getConfiguration('workbench.editor').get<boolean>('openLinksInModalOnMiddleClick', false);
				const openToSide = !openInModal && Boolean(message.openToSide);
				if (!openToSide && !openInModal && message.href.includes('#')) {
					const range = getInDocumentLinkTargetRange(document, target, sync.text);
					const version = sync.version;
					if (range && version) {
						await editorWebview.renderer.revealLinkTarget({ ...range, version });
						return;
					}
				}
				const viewColumn = openToSide ? vscode.ViewColumn.Beside : undefined;
				await this.#linkOpener.openResolvedDocumentLink(message.href, document.uri, target, viewColumn, openInModal);
			},
			addComment: comments.addComment,
			runCommentAction: comments.runCommentAction,
			highlight: async ({ source, languageId }) => vscode.languages.computeFullSyntaxHighlighting(source, languageId),
		});

		let lineBreak = vsCodeLineBreak(document);
		const onDocumentChange = vscode.workspace.onDidChangeTextDocument((e) => {
			if (e.document.uri.toString() === document.uri.toString() && e.contentChanges.length > 0) {
				if (!isApplyingEditorEdit()) {
					undoGrouper.reset();
				}
				diagnosticsChanged();
				if (vsCodeLineBreak(document) !== lineBreak) {
					lineBreak = vsCodeLineBreak(document);
					if (editorWebview.ready) {
						postConfiguration();
					}
				}
			}
		});

		const highlight = this.#wireHighlight(editorWebview);
		const quickDiff = originalDocument
			? this.#wireDocumentDiff(originalDocument, document, editorWebview, sync)
			: this.#wireQuickDiff(document, editorWebview, sync);
		const reloadWebview = (): void => {
			undoGrouper.reset(true);
			navigation.reset();
			richLinks.clear();
			imagePaste.dispose();
			rename.cancel();
			languageFeatures.cancel();
			webviewReady = false;
			if (resolveCancellation.token.isCancellationRequested) {
				return;
			}
			disposeHostTransports();
			editorWebview.reset();
			this.#configureWebview(document, editorWebview, sync.text, userReadonly, documentReadonly);
			void refreshCodeBlockEditorProviders(true, true);
		};
		const onDidGrantWorkspaceTrust = vscode.workspace.onDidGrantWorkspaceTrust(() => {
			reloadWebview();
		});
		const refreshCodeBlockEditorProviders = async (clearProviderApis: boolean, force: boolean): Promise<void> => {
			const update = ++contributionUpdate;
			if (clearProviderApis) {
				this.#clearCodeBlockEditorCaches();
			} else {
				this.#resolvedCodeBlockEditors.clear();
				this.#resolvedCodeBlockEditorResources.clear();
			}
			const updatedCodeBlockEditorProviders = await this.#loadCodeBlockEditorProviders(editorWebview.webview);
			if (
				update !== contributionUpdate
				|| (!force && codeBlockEditorProviders && codeBlockEditorDefinitionsEqual(codeBlockEditorProviders, updatedCodeBlockEditorProviders))
			) {
				return;
			}
			codeBlockEditorProviders = updatedCodeBlockEditorProviders;
			postCodeBlockEditorProviders();
		};
		const onContributionsChanged = this.#contributions.onContributionsChanged(() => {
			void refreshCodeBlockEditorProviders(true, false);
		});
		const onDidChangeCodeBlockEditorProvider = this.#onDidChangeCodeBlockEditorProvider.event(() => {
			void refreshCodeBlockEditorProviders(false, true);
		});
		const invalidateResourceCache = (resources: readonly vscode.Uri[]): void => {
			const resourceKeys = resources.map(resource => resource.toString());
			const dynamicResourceChanged = resourceKeys.some(resource => this.#resolvedCodeBlockEditorResources.has(resource));
			const staticResourceChanged = this.#contributions.contributions.codeBlockEditorProviders.some(provider =>
				provider.source.kind === 'static' && resourceKeys.includes(provider.source.resource.toString()));
			if (dynamicResourceChanged || staticResourceChanged) {
				void refreshCodeBlockEditorProviders(false, dynamicResourceChanged);
			}
		};
		const onDidSaveTextDocument = vscode.workspace.onDidSaveTextDocument(document => invalidateResourceCache([document.uri]));
		const onDidCreateFiles = vscode.workspace.onDidCreateFiles(event => invalidateResourceCache(event.files));
		const onDidDeleteFiles = vscode.workspace.onDidDeleteFiles(event => invalidateResourceCache(event.files));
		const onDidRenameFiles = vscode.workspace.onDidRenameFiles(event => invalidateResourceCache(
			event.files.flatMap(file => [file.oldUri, file.newUri])));
		const onDidChangeReadonly = vscode.workspace.onDidChangeTextDocumentReadonly(changedDocument => {
			if (changedDocument.uri.toString() !== document.uri.toString() || documentReadonly === changedDocument.isReadonly) {
				return;
			}
			documentReadonly = changedDocument.isReadonly;
			updateEditableContext();
			telemetry?.session.setMode(isEffectiveReadonly() ? 'read' : 'edit');
			if (editorWebview.ready) {
				postConfiguration();
			}
		});
		updateEditableContext();
		const onDidChangeViewState = webviewPanel.onDidChangeViewState(() => {
			updateEditableContext();
			return this.#updateEditorFocusContext();
		});
		const onDidChangeConfiguration = vscode.workspace.onDidChangeConfiguration(event => {
			if (event.affectsConfiguration('markdown.experimental.richLinks.enabled', document.uri)) {
				reloadWebview();
			}
			if (editorWebview.ready && markdownEditorConfigurationSettings.some(setting => event.affectsConfiguration(setting, document.uri))) {
				postConfiguration();
			}
		});
		const onDidChangeLinkPresentationRules = vscode.window.onDidChangeLinkPresentationRules(() => {
			reloadWebview();
		});

		this.#configureWebview(document, editorWebview, sync.text, userReadonly, documentReadonly);

		webviewPanel.onDidDispose(() => {
			editorWriteListener.dispose();
			telemetry?.dispose();
			navigation.dispose();
			this.#navigation.delete(webviewPanel);
			imagePaste.dispose();
			rename.cancel();
			languageFeatures.cancel();
			diagnosticListener.dispose();
			contributionUpdate++;
			resolveCancellation.cancel();
			resolveCancellation.dispose();
			disposeHostTransports();
			this.#webviewPanels.delete(webviewPanel);
			this.#configurationUpdaters.delete(webviewPanel);
			this.#focusedWebviewPanels.delete(webviewPanel);
			this.#updateEditorFocusContext();
			editorWebview.dispose();
			sync.dispose();
			onDocumentChange.dispose();
			highlight.dispose();
			quickDiff.dispose();
			comments.dispose();
			onDidGrantWorkspaceTrust.dispose();
			onContributionsChanged.dispose();
			onDidChangeCodeBlockEditorProvider.dispose();
			onDidSaveTextDocument.dispose();
			onDidCreateFiles.dispose();
			onDidDeleteFiles.dispose();
			onDidRenameFiles.dispose();
			onDidChangeReadonly.dispose();
			onDidChangeViewState.dispose();
			onDidChangeConfiguration.dispose();
			onDidChangeLinkPresentationRules.dispose();
			richLinks.dispose();
		});
	}

	/** Reports the sessions of all open editors as ended by shutdown. */
	public endTelemetrySessions(): void {
		for (const session of this.#telemetrySessions) {
			session.end('shutdown');
		}
		this.#telemetrySessions.clear();
	}

	#startTelemetrySession(document: vscode.TextDocument, webviewPanel: vscode.WebviewPanel, readonly: boolean): { readonly session: MarkdownEditorSessionTelemetry; dispose(): void } {
		const getViewState = (): MarkdownEditorViewState => ({
			visible: webviewPanel.visible,
			focused: webviewPanel.active && vscode.window.state.focused,
		});
		const textLength = document.getText().length;
		const session = new MarkdownEditorSessionTelemetry(this.#telemetryReporter, {
			scheme: document.uri.scheme,
			textLength,
			mode: readonly ? 'read' : 'edit',
			viewState: getViewState(),
		});
		this.#telemetrySessions.add(session);
		// Off the open path: scan the text as opened after the editor has opened, and only documents small enough to scan quickly.
		const openedText = textLength < MAX_SCANNED_DOCUMENT_LENGTH ? document.getText() : undefined;
		const featureScan = openedText !== undefined
			? setTimeout(() => session.setDocumentFeatures(scanMarkdownFeatures(openedText)), FEATURE_SCAN_DELAY_MS)
			: undefined;
		if (document.uri.scheme === 'untitled') {
			// Links the session with the untitled document funnel of the workbench
			Promise.resolve(vscode.commands.executeCommand<string | undefined>('_workbench.getUntitledDocumentId', document.uri)).then(
				id => session.setUntitledDocumentId(typeof id === 'string' ? id : undefined),
				() => { /* not supported by this host */ });
		}
		const listeners = [
			webviewPanel.onDidChangeViewState(() => session.setViewState(getViewState())),
			vscode.window.onDidChangeWindowState(() => session.setViewState(getViewState())),
		];
		return {
			session,
			dispose: () => {
				clearTimeout(featureScan);
				disposeAll(listeners);
				this.#telemetrySessions.delete(session);
				session.end('closed');
			},
		};
	}

	public async executeCommand(command: string): Promise<void> {
		const activeEntry = Array.from(this.#webviewPanels).find(([panel]) => panel.active);
		if (!activeEntry) {
			this.#logger.trace('Markdown editor command', `Ignored ${command} because no Markdown editor is active`);
			return;
		}
		const [activePanel, { webview: activeWebview, formatDocument }] = activeEntry;
		if (command === 'markdown.editor.formatDocument') {
			return formatDocument();
		}
		if (command === 'markdown.editor.zoomIn' || command === 'markdown.editor.zoomOut' || command === 'markdown.editor.resetZoom') {
			const activeUri = this.#configurationUpdaters.get(activePanel)?.document.uri;
			const configured = this.#getConfiguredZoom(activeUri);
			const nextDelta = command === 'markdown.editor.resetZoom'
				? 0
				: stepMarkdownEditorZoomDelta(
					configured,
					this.#zoomDelta,
					command === 'markdown.editor.zoomIn' ? MARKDOWN_EDITOR_ZOOM_STEP_PERCENT : -MARKDOWN_EDITOR_ZOOM_STEP_PERCENT,
				);
			if (nextDelta === this.#zoomDelta) {
				return;
			}
			this.#zoomDelta = nextDelta;
			for (const updater of this.#configurationUpdaters.values()) {
				updater.post();
			}
			return;
		}
		await activeWebview.renderer.command({ command });
	}

	async #updateEditorFocusContext(): Promise<void> {
		const focused = Array.from(this.#focusedWebviewPanels).some(panel => panel.active);
		await vscode.commands.executeCommand('setContext', 'markdownEditorFocus', focused);
	}

	async #loadCodeBlockEditorProviders(webview: vscode.Webview): Promise<readonly CodeBlockEditorProviderDefinition[]> {
		if (!vscode.workspace.isTrusted) {
			return [];
		}
		const result: CodeBlockEditorProviderDefinition[] = [];
		for (const provider of this.#contributions.contributions.codeBlockEditorProviders) {
			if (provider.source.kind === 'exportApi') {
				if (!isSupportedMarkdownCodeBlockEditorApiVersion(provider.source.apiVersion)) {
					this.#logger.trace('Markdown code block editor', `Ignoring provider ${provider.id} because API version ${provider.source.apiVersion} is not supported`);
					continue;
				}
				result.push({
					id: provider.id,
					selector: provider.selector,
					source: { kind: 'exportApi' },
					insertActions: provider.insertActions,
				});
				continue;
			}
			try {
				const bytes = await vscode.workspace.fs.readFile(provider.source.resource);
				result.push({
					id: provider.id,
					selector: provider.selector,
					source: {
						kind: 'static',
						descriptor: {
							html: new TextDecoder('utf-8', { fatal: true }).decode(bytes),
							runtimeKey: provider.runtimeKey ?? `${provider.id}@${provider.extensionVersion}`,
							resourceBaseUrl: getCodeBlockEditorResourceBaseUrl(webview, provider.source.resource),
							contentType: provider.contentType,
							initialHeight: provider.initialHeight,
							presentation: provider.presentation,
							sandbox: provider.sandbox,
						},
					},
					insertActions: provider.insertActions,
				});
			} catch (error) {
				this.#logger.trace('Markdown code block editor', `Failed to load ${provider.id} from ${provider.source.resource.toString()}`, error);
			}
		}
		return result;
	}

	async #resolveCodeBlockEditor(
		contribution: MarkdownCodeBlockEditorProvider,
		documentUri: vscode.Uri,
		language: string,
		webview: vscode.Webview,
	): Promise<ResolvedCodeBlockEditor | undefined> {
		if (contribution.source.kind !== 'exportApi' || !vscode.workspace.isTrusted) {
			return undefined;
		}
		const requestCacheKey = `${contribution.id}\0${documentUri.toString()}\0${language}`;
		let cached = this.#resolvedCodeBlockEditors.get(requestCacheKey);
		if (!cached) {
			cached = this.#doResolveCodeBlockEditor(contribution, documentUri, language, webview);
			this.#resolvedCodeBlockEditors.set(requestCacheKey, cached);
			cached.then(result => {
				if (!result) {
					if (this.#resolvedCodeBlockEditors.get(requestCacheKey) === cached) {
						this.#resolvedCodeBlockEditors.delete(requestCacheKey);
					}
				} else if (result.cacheKey) {
					this.#resolvedCodeBlockEditors.set(`${contribution.id}\0${result.cacheKey}`, Promise.resolve(result));
				}
			}, () => {
				this.#resolvedCodeBlockEditors.delete(requestCacheKey);
			});
		}
		return cached;
	}

	async #doResolveCodeBlockEditor(
		contribution: MarkdownCodeBlockEditorProvider,
		documentUri: vscode.Uri,
		language: string,
		webview: vscode.Webview,
	): Promise<ResolvedCodeBlockEditor | undefined> {
		const cancellation = new vscode.CancellationTokenSource();
		let timedOut = false;
		const timeout = setTimeout(() => {
			timedOut = true;
			cancellation.cancel();
		}, 10_000);
		let cancellationListener: vscode.Disposable | undefined;
		const cancelled = new Promise<undefined>(resolve => {
			cancellationListener = cancellation.token.onCancellationRequested(() => resolve(undefined));
		});
		try {
			const operation = async (): Promise<ResolvedCodeBlockEditor | undefined> => {
				const provider = await this.#getCodeBlockEditorProvider(contribution);
				if (!provider || cancellation.token.isCancellationRequested) {
					return undefined;
				}
				const value = await provider.resolve({
					providerId: contribution.providerId,
					language,
					documentUri,
				}, cancellation.token);
				if (!value || cancellation.token.isCancellationRequested) {
					return undefined;
				}
				if (value.content.uri !== undefined) {
					this.#resolvedCodeBlockEditorResources.add(value.content.uri.toString());
				}
				return await this.#readResolvedCodeBlockEditor(
					contribution,
					value,
					language,
					webview,
					typeof provider.createHostTransport === 'function',
				);
			};
			const result = await Promise.race([operation(), cancelled]);
			if (timedOut) {
				this.#logger.trace('Markdown code block editor', `Provider ${contribution.id} timed out resolving ${language}`);
				return undefined;
			}
			return result;
		} catch (error) {
			this.#logger.trace('Markdown code block editor', `Provider ${contribution.id} failed to resolve ${language}`, error);
			return undefined;
		} finally {
			clearTimeout(timeout);
			cancellationListener?.dispose();
			cancellation.dispose();
		}
	}

	async #getCodeBlockEditorProvider(contribution: MarkdownCodeBlockEditorProvider): Promise<MarkdownCodeBlockEditorProviderApi | undefined> {
		const source = contribution.source;
		if (source.kind !== 'exportApi' || !isSupportedMarkdownCodeBlockEditorApiVersion(source.apiVersion)) {
			return undefined;
		}
		let cached = this.#providerApis.get(contribution.id);
		if (!cached) {
			cached = (async () => {
				const exports = await contribution.extension.activate();
				const api = source.apiVersion === 1
					? getMarkdownCodeBlockEditorApiV1(exports)
					: getMarkdownCodeBlockEditorApiV2(exports);
				if (!api) {
					this.#logger.trace('Markdown code block editor', `Extension ${contribution.extension.id} does not export markdownCodeBlockEditors.apiV${source.apiVersion}`);
					return undefined;
				}
				const provider = api.getProvider(contribution.providerId);
				if (!isMarkdownCodeBlockEditorProviderApi(provider)) {
					this.#logger.trace('Markdown code block editor', `Extension ${contribution.extension.id} did not return provider ${contribution.providerId}`);
					return undefined;
				}
				if (provider.onDidChange) {
					this.#providerApiListeners.push(provider.onDidChange(() => this.#onDidChangeCodeBlockEditorProvider.fire()));
				}
				return provider;
			})();
			this.#providerApis.set(contribution.id, cached);
		}
		return cached;
	}

	async #readResolvedCodeBlockEditor(
		contribution: MarkdownCodeBlockEditorProvider,
		value: ProviderResolvedCodeBlockEditor,
		language: string,
		webview: vscode.Webview,
		hasHostTransport: boolean,
	): Promise<ResolvedCodeBlockEditor | undefined> {
		if (!isProviderResolvedCodeBlockEditor(value)) {
			this.#logger.trace('Markdown code block editor', `Provider ${contribution.id} returned an invalid descriptor`);
			return undefined;
		}
		let html: string;
		let baseUri: vscode.Uri | undefined;
		if (value.content.html !== undefined) {
			html = value.content.html;
			baseUri = value.content.baseUri;
		} else {
			if (!isAllowedCodeBlockEditorResource(value.content.uri, contribution.extension.extensionUri)) {
				this.#logger.trace('Markdown code block editor', `Provider ${contribution.id} returned a resource outside its extension and the workspace`);
				return undefined;
			}
			const bytes = await vscode.workspace.fs.readFile(value.content.uri);
			html = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
			baseUri = value.content.uri;
		}
		if (baseUri && !isAllowedCodeBlockEditorResource(baseUri, contribution.extension.extensionUri)) {
			this.#logger.trace('Markdown code block editor', `Provider ${contribution.id} returned a base URI outside its extension and the workspace`);
			return undefined;
		}
		return {
			cacheKey: value.cacheKey,
			html,
			runtimeKey: value.runtimeKey ?? contribution.runtimeKey ?? value.cacheKey ?? `${contribution.id}@${contribution.extensionVersion}:${language}`,
			resourceBaseUrl: baseUri ? getCodeBlockEditorResourceBaseUrl(webview, baseUri, value.content.html === undefined) : undefined,
			hostTransport: hasHostTransport && contribution.source.kind === 'exportApi' && contribution.source.apiVersion >= 2,
			contentType: value.contentType ?? contribution.contentType,
			initialHeight: value.initialHeight ?? contribution.initialHeight,
			presentation: mergeCodeBlockEditorPresentation(contribution.presentation, value.presentation),
			sandbox: intersectSandbox(contribution.sandbox, value.sandbox),
		};
	}

	async #initializeCodeBlockEditorHostTransport(
		contribution: MarkdownCodeBlockEditorProvider,
		state: CodeBlockEditorHostTransportState,
		token: vscode.CancellationToken,
	): Promise<boolean> {
		const provider = await this.#getCodeBlockEditorProvider(contribution);
		if (!provider?.createHostTransport || token.isCancellationRequested) {
			return false;
		}
		const disposable = await provider.createHostTransport(state.transport, token);
		state.setReady(disposable ?? undefined);
		return !token.isCancellationRequested;
	}

	#clearCodeBlockEditorCaches(): void {
		disposeAll(this.#providerApiListeners.splice(0));
		this.#providerApis.clear();
		this.#resolvedCodeBlockEditors.clear();
		this.#resolvedCodeBlockEditorResources.clear();
	}

	/**
	 * Forwards the source-control change information for the document (the same
	 * added/modified/deleted line changes shown in the editor gutter) to the
	 * webview, where it is painted in the Markdown editor's gutter. Line ranges
	 * are converted to source character offsets here, since the webview works in
	 * offsets.
	 */
	#wireQuickDiff(document: vscode.TextDocument, editorWebview: AuthenticatedWebview, sync: TextDocumentSync): vscode.Disposable {
		const diffProvider = vscode.window.createSourceControlDiffInformation(document.uri, { includeChatEdits: true });

		const postMarkers = async () => {
			// Offsets into the editor text are document offsets once the editor's changes are written.
			await sync.drain();
			const diffInformation = diffProvider.diffInformation;
			// The changes are computed asynchronously against a specific document
			// version. Only map them to offsets while that version still matches the
			// document we hold, otherwise the line positions could be stale. A newer
			// diff for the current version will arrive via onDidChange.
			const version = sync.version;
			if (!editorWebview.ready || !version || diffInformation?.isStale) {
				return;
			}
			editorWebview.renderer.gutterMarkers({ version, markers: diffInformation ? toGutterMarkers(document, diffInformation.changes) : [] });
		};
		const publishMarkers = () => editorWebview.report('Publish quick diff', postMarkers());

		const onChange = diffProvider.onDidChange(publishMarkers);
		// Re-send once the webview has (re)initialized its model, and whenever the
		// document settles on the version the changes were computed for.
		const onReady = editorWebview.onReady(publishMarkers);
		const onDocumentChange = vscode.workspace.onDidChangeTextDocument((e) => {
			if (e.document.uri.toString() === document.uri.toString()) {
				publishMarkers();
			}
		});

		return vscode.Disposable.from(diffProvider, onChange, onReady, onDocumentChange);
	}

	#wireDocumentDiff(originalDocument: vscode.TextDocument, modifiedDocument: vscode.TextDocument, editorWebview: AuthenticatedWebview, sync: TextDocumentSync): vscode.Disposable {
		const lineDiffProvider = new MarkdownPreviewLineDiffProvider(originalDocument, modifiedDocument);
		const postMarkers = async () => {
			if (!editorWebview.ready) {
				return;
			}
			await sync.drain();
			const originalVersion = originalDocument.version;
			const modifiedVersion = modifiedDocument.version;
			const revision = sync.revision;
			const changes = await lineDiffProvider.getChangedLineRanges();
			const version = sync.version;
			// Typing in the meantime may not be in the document yet; its write triggers a new publication.
			if (originalVersion !== originalDocument.version || modifiedVersion !== modifiedDocument.version || revision !== sync.revision || !version) {
				return;
			}
			editorWebview.renderer.gutterMarkers({ version, markers: lineRangesToGutterMarkers(modifiedDocument, changes) });
		};

		const publishMarkers = () => editorWebview.report('Publish document diff', postMarkers());
		const onReady = editorWebview.onReady(publishMarkers);
		const onDocumentChange = vscode.workspace.onDidChangeTextDocument(event => {
			if (event.document.uri.toString() === originalDocument.uri.toString() || event.document.uri.toString() === modifiedDocument.uri.toString()) {
				publishMarkers();
			}
		});

		return vscode.Disposable.from(onReady, onDocumentChange);
	}

	/**
	 * Bridges the comment threads of the document (those of all comment controllers, such as pull request reviews,
	 * and agent feedback) to the webview, which renders them beside their ranges like the comment widget of the code
	 * editor. Their actions run in the workbench, and comments the user adds in the Markdown editor start new threads
	 * there. Ranges are converted between {@link vscode.Range} and offsets into the editor text.
	 */
	#wireComments(document: vscode.TextDocument, editorWebview: AuthenticatedWebview, sync: TextDocumentSync): vscode.Disposable & Pick<InterfaceHandlers<typeof markdownEditorHost>, 'addComment' | 'runCommentAction'> {
		const threadsView = vscode.comments.createCommentThreadsView(document.uri);
		let revealedThreadId: string | undefined;

		const toAction = (action: vscode.CommentThreadsViewAction): MarkdownEditorCommentAction => ({
			id: action.id,
			label: action.label,
			icon: action.icon,
			inline: action.inline,
			enabled: action.enabled,
		});
		const toWebviewUri = (uri: vscode.Uri | undefined) => uri && (uri.scheme === 'https' || uri.scheme === 'data' ? uri.toString(true) : editorWebview.webview.asWebviewUri(uri).toString(true));
		const toReaction = (reaction: vscode.CommentThreadsViewReaction): MarkdownEditorCommentReaction => ({
			label: reaction.label,
			icon: toWebviewUri(reaction.icon),
			count: reaction.count,
			hasReacted: reaction.hasReacted,
			toggleActionId: reaction.toggleActionId,
		});
		const toComment = (comment: vscode.CommentThreadsViewComment): MarkdownEditorComment => ({
			id: comment.id,
			body: comment.body,
			renderedBody: comment.renderedBody,
			openLinkActionId: comment.openLinkActionId,
			author: comment.author,
			authorIcon: toWebviewUri(comment.authorIcon),
			timestamp: comment.timestamp,
			actions: comment.actions.map(toAction),
			editActions: comment.editActions?.map(toAction),
			reactions: comment.reactions.map(toReaction),
			reactionPicker: comment.reactionPicker.map(toReaction),
		});
		const toThread = (thread: vscode.CommentThreadsViewThread): MarkdownEditorCommentThread => {
			// Like the code editor, a thread about a position rather than a range is about its line, and one about the whole
			// file is shown at its start. A thread can still be about a line past the end of a shortened document.
			const range = !thread.range ? document.lineAt(0).range : thread.range.isEmpty ? document.lineAt(document.validatePosition(thread.range.start).line).range : thread.range;
			return {
				id: thread.id,
				start: document.offsetAt(range.start),
				endExclusive: document.offsetAt(range.end),
				label: thread.label,
				state: thread.state === undefined ? undefined : thread.state === vscode.CommentThreadState.Resolved ? 'resolved' : 'unresolved',
				collapsed: thread.collapsed,
				comments: thread.comments.map(toComment),
				actions: thread.actions.map(toAction),
				replyActions: thread.replyActions.map(toAction),
			};
		};

		const postComments = async () => {
			await sync.drain();
			const version = sync.version;
			if (!editorWebview.ready || !version) {
				return;
			}
			await editorWebview.renderer.comments({ version, threads: threadsView.threads.map(toThread), canCreateThread: threadsView.canCreateThread });
		};
		const publishComments = () => editorWebview.report('Publish comments', postComments());
		const postReveal = () => {
			if (editorWebview.ready && revealedThreadId) {
				editorWebview.report('Reveal comment thread', editorWebview.renderer.revealCommentThread({ id: revealedThreadId }));
			}
		};

		const onChange = threadsView.onDidChange(publishComments);
		const onDidRevealThread = threadsView.onDidRevealThread(id => {
			revealedThreadId = id;
			postReveal();
		});
		const onReady = editorWebview.onReady(() => {
			publishComments();
			postReveal();
		});

		return {
			addComment: async message => {
				const start = message.start <= message.endExclusive ? sync.trackFromEditor(message.version, message.start) : undefined;
				const end = start && sync.trackFromEditor(message.version, message.endExclusive);
				try {
					if (!start || !end) {
						throw new Error(vscode.l10n.t('The document changed. Add the comment again.'));
					}
					await sync.drain();
					await threadsView.createThread(new vscode.Range(document.positionAt(start.offset), document.positionAt(end.offset)), message.text);
				} finally {
					start?.dispose();
					end?.dispose();
				}
			},
			runCommentAction: async message => {
				await threadsView.runAction(message.actionId, message.text);
			},
			dispose: () => vscode.Disposable.from(threadsView, onChange, onDidRevealThread, onReady).dispose(),
		};
	}


	/**
	 * Proxies the webview's syntax highlighting requests to the
	 * `documentSyntaxHighlighting` proposed API, since the webview cannot call
	 * it directly. Also forwards theme changes so the webview can re-highlight.
	 */
	#wireHighlight(editorWebview: AuthenticatedWebview): vscode.Disposable {
		return vscode.languages.onDidChangeSyntaxHighlighting(() => {
			if (editorWebview.ready) {
				editorWebview.report('Refresh highlighting', editorWebview.renderer.highlightThemeChanged({}));
			}
		});
	}

	#getHtml(document: vscode.TextDocument, webview: vscode.Webview, messageSecret: string, text: string, readonly: boolean, documentReadonly: boolean): string {
		const scriptUri = webview.asWebviewUri(vscode.Uri.joinPath(this.#mediaRoot, 'editor.js'));
		const styleUri = webview.asWebviewUri(vscode.Uri.joinPath(this.#mediaRoot, 'editor.css'));
		const baseUri = webview.asWebviewUri(document.uri);
		const nonce = getNonce();
		const initialState = encodeWebviewInitialState({
			...getMarkdownEditorConfiguration(document, documentReadonly, this.#zoomDelta),
			taskProgressLabels: {
				title: vscode.l10n.t("Task Progress"),
				summary: vscode.l10n.t("{0} of {1} tasks completed"),
				language: vscode.env.language,
			},
			content: text,
			readonly,
			readonlyMessage: vscode.l10n.t("Cannot edit in read-only editor"),
			richLinksEnabled: vscode.workspace.getConfiguration('markdown').get<boolean>('experimental.richLinks.enabled', true),
			linkPresentationRules: vscode.window.linkPresentationRules.map(rule => ({
				id: rule.id,
				source: rule.uriPattern.source,
				flags: rule.uriPattern.flags,
				kind: rule.kind === 'chat' ? 'session' : rule.kind,
			})),
		});

		const body = /* html */ `
	<div id="editor"></div>`;

		return /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
	<meta charset="UTF-8" />
	<meta name="viewport" content="width=device-width, initial-scale=1.0" />
	<meta http-equiv="Content-Security-Policy"
		content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; font-src ${webview.cspSource}; img-src ${webview.cspSource} https: data:; media-src ${webview.cspSource} https: data:; script-src 'nonce-${nonce}' ${webview.cspSource} 'wasm-unsafe-eval'; worker-src ${webview.cspSource} blob:; connect-src ${webview.cspSource}; frame-src 'self';" />
	<meta name="vscode-markdown-editor-script-nonce" content="${nonce}" />
	<meta name="vscode-markdown-editor-message-secret" content="${messageSecret}" />
	<meta id="vscode-markdown-editor-initial-state" content="${initialState}" />
	<base href="${baseUri}" />
	<link rel="stylesheet" href="${styleUri}" />
	<title>Markdown Editor</title>
</head>
<body>${body}
	<script nonce="${nonce}" type="module" src="${scriptUri}"></script>
</body>
</html>`;
	}
	#getConfiguredZoom(resource?: vscode.Uri): number {
		const config = vscode.workspace.getConfiguration('markdown.editor', resource);
		return clampMarkdownEditorZoomPercent(config.get<number>('zoom', DEFAULT_MARKDOWN_EDITOR_ZOOM_PERCENT));
	}
}

const markdownEditorConfigurationSettings: readonly string[] = [
	'markdown.editor.highlightActiveBlock',
	'markdown.editor.insertActions.enabled',
	'markdown.editor.renderWhitespace',
	'markdown.editor.zoom',
	'markdown.preview.fontFamily',
	'markdown.preview.fontSize',
	'markdown.preview.lineHeight',
];

export function getMarkdownEditorConfiguration(document: vscode.TextDocument, documentReadonly: boolean, zoomDelta = 0): MarkdownEditorConfiguration {
	const config = vscode.workspace.getConfiguration('markdown.editor', document.uri);
	const previewConfig = vscode.workspace.getConfiguration('markdown.preview', document.uri);
	const rawFontSize = previewConfig.get<unknown>('fontSize');
	const rawLineHeight = previewConfig.get<unknown>('lineHeight');
	const { fontFamily, fontSize, lineHeight } = MarkdownPreviewConfiguration.getForResource(document.uri);
	return {
		highlightActiveBlock: config.get<boolean>('highlightActiveBlock', true),
		insertActionsEnabled: config.get<boolean>('insertActions.enabled', true),
		renderWhitespace: config.get<boolean>('renderWhitespace', false),
		lineBreak: vsCodeLineBreak(document),
		zoomPercent: clampMarkdownEditorZoomPercent(config.get<number>('zoom', DEFAULT_MARKDOWN_EDITOR_ZOOM_PERCENT) + zoomDelta),
		documentReadonly,
		fontFamily: typeof fontFamily === 'string' && fontFamily.trim().length > 0 ? fontFamily : undefined,
		fontSize: isFiniteNumber(rawFontSize) && Number.isFinite(fontSize) ? fontSize : undefined,
		lineHeight: isFiniteNumber(rawLineHeight) && Number.isFinite(lineHeight) ? lineHeight : undefined,
	};
}

function isFiniteNumber(value: unknown): value is number {
	return typeof value === 'number' && Number.isFinite(value);
}

function advancePosition(pos: vscode.Position, text: string): vscode.Position {
	const lines = text.split(/\r\n|\r|\n/);
	if (lines.length === 1) {
		return new vscode.Position(pos.line, pos.character + lines[0].length);
	}
	return new vscode.Position(pos.line + lines.length - 1, lines[lines.length - 1].length);
}

function codeBlockEditorDefinitionsEqual(
	a: readonly CodeBlockEditorProviderDefinition[],
	b: readonly CodeBlockEditorProviderDefinition[],
): boolean {
	return a.length === b.length && a.every((editor, index) => {
		const other = b[index];
		return editor.id === other.id
			&& editor.selector.language === other.selector.language
			&& editor.selector.languagePrefix === other.selector.languagePrefix
			&& editor.source.kind === other.source.kind
			&& codeBlockEditorInsertActionsEqual(editor.insertActions, other.insertActions)
			&& (editor.source.kind !== 'static'
				|| (other.source.kind === 'static' && resolvedCodeBlockEditorsEqual(editor.source.descriptor, other.source.descriptor)));
	});
}

function resolvedCodeBlockEditorsEqual(a: ResolvedCodeBlockEditor, b: ResolvedCodeBlockEditor): boolean {
	return a.cacheKey === b.cacheKey
		&& a.html === b.html
		&& a.runtimeKey === b.runtimeKey
		&& a.resourceBaseUrl === b.resourceBaseUrl
		&& a.hostTransport === b.hostTransport
		&& a.contentType === b.contentType
		&& a.initialHeight === b.initialHeight
		&& codeBlockEditorPresentationEqual(a.presentation, b.presentation)
		&& a.sandbox?.forms === b.sandbox?.forms
		&& a.sandbox?.downloads === b.sandbox?.downloads
		&& a.sandbox?.pointerLock === b.sandbox?.pointerLock
		&& a.sandbox?.clipboardWrite === b.sandbox?.clipboardWrite;
}

export function getMarkdownCodeBlockEditorApiV1(value: unknown): MarkdownCodeBlockEditorApiV1 | undefined {
	return getMarkdownCodeBlockEditorApi(value, 1);
}

export function getMarkdownCodeBlockEditorApiV2(value: unknown): MarkdownCodeBlockEditorApiV2 | undefined {
	return getMarkdownCodeBlockEditorApi(value, 2);
}

function getMarkdownCodeBlockEditorApi(value: unknown, apiVersion: 1): MarkdownCodeBlockEditorApiV1 | undefined;
function getMarkdownCodeBlockEditorApi(value: unknown, apiVersion: 2): MarkdownCodeBlockEditorApiV2 | undefined;
function getMarkdownCodeBlockEditorApi(value: unknown, apiVersion: 1 | 2): MarkdownCodeBlockEditorApiV1 | MarkdownCodeBlockEditorApiV2 | undefined;
function getMarkdownCodeBlockEditorApi(value: unknown, apiVersion: 1 | 2): MarkdownCodeBlockEditorApiV1 | MarkdownCodeBlockEditorApiV2 | undefined {
	if (!value || typeof value !== 'object') {
		return undefined;
	}
	const namespace = (value as Record<string, unknown>).markdownCodeBlockEditors;
	if (!namespace || typeof namespace !== 'object') {
		return undefined;
	}
	const api = (namespace as Record<string, unknown>)[`apiV${apiVersion}`];
	return isMarkdownCodeBlockEditorApi(api) ? api : undefined;
}

export function isSupportedMarkdownCodeBlockEditorApiVersion(value: number): value is 1 | 2 {
	return value === 1 || value === 2;
}

function isMarkdownCodeBlockEditorApi(value: unknown): value is MarkdownCodeBlockEditorApiV1 | MarkdownCodeBlockEditorApiV2 {
	return typeof value === 'object'
		&& value !== null
		&& typeof (value as Record<string, unknown>).getProvider === 'function';
}

function isMarkdownCodeBlockEditorProviderApi(value: unknown): value is MarkdownCodeBlockEditorProviderApi {
	return typeof value === 'object'
		&& value !== null
		&& typeof (value as Record<string, unknown>).resolve === 'function'
		&& ['undefined', 'function'].includes(typeof (value as Record<string, unknown>).onDidChange);
}

function isProviderResolvedCodeBlockEditor(value: unknown): value is ProviderResolvedCodeBlockEditor {
	if (!value || typeof value !== 'object') {
		return false;
	}
	const descriptor = value as Record<string, unknown>;
	if (
		(descriptor.contentType !== undefined && descriptor.contentType !== 'text' && descriptor.contentType !== 'json')
		|| (descriptor.cacheKey !== undefined && typeof descriptor.cacheKey !== 'string')
		|| (descriptor.runtimeKey !== undefined && (typeof descriptor.runtimeKey !== 'string' || descriptor.runtimeKey.length === 0 || descriptor.runtimeKey.length > 256))
		|| (descriptor.initialHeight !== undefined && (!Number.isFinite(descriptor.initialHeight) || (descriptor.initialHeight as number) <= 0))
		|| (descriptor.presentation !== undefined && !codeBlockEditorPresentation.safeParse(descriptor.presentation).success)
		|| !isSandbox(descriptor.sandbox)
		|| !descriptor.content
		|| typeof descriptor.content !== 'object'
	) {
		return false;
	}
	const content = descriptor.content as Record<string, unknown>;
	return (typeof content.html === 'string' && content.uri === undefined && (content.baseUri === undefined || content.baseUri instanceof vscode.Uri))
		|| (content.html === undefined && content.uri instanceof vscode.Uri);
}

function isSandbox(value: unknown): value is MarkdownCodeBlockEditorSandbox | undefined {
	if (value === undefined) {
		return true;
	}
	if (!value || typeof value !== 'object') {
		return false;
	}
	const sandbox = value as Record<string, unknown>;
	return ['forms', 'downloads', 'pointerLock', 'clipboardWrite']
		.every(key => sandbox[key] === undefined || typeof sandbox[key] === 'boolean');
}

function intersectSandbox(
	maximum: MarkdownCodeBlockEditorSandbox | undefined,
	requested: MarkdownCodeBlockEditorSandbox | undefined,
): MarkdownCodeBlockEditorSandbox {
	return {
		forms: maximum?.forms === true && requested?.forms !== false,
		downloads: maximum?.downloads === true && requested?.downloads !== false,
		pointerLock: maximum?.pointerLock === true && requested?.pointerLock !== false,
		clipboardWrite: maximum?.clipboardWrite === true && requested?.clipboardWrite !== false,
	};
}

function isAllowedCodeBlockEditorResource(resource: vscode.Uri, extensionUri: vscode.Uri): boolean {
	if (vscode.workspace.getWorkspaceFolder(resource)) {
		return true;
	}

	if (resource.scheme !== extensionUri.scheme || resource.authority !== extensionUri.authority) {
		return false;
	}
	const caseInsensitive = resource.scheme === 'file';
	const resourcePath = caseInsensitive ? resource.path.toLowerCase() : resource.path;
	const extensionPath = caseInsensitive ? extensionUri.path.toLowerCase() : extensionUri.path;
	const extensionPrefix = extensionPath.endsWith('/') ? extensionPath : `${extensionPath}/`;
	return resourcePath === extensionPath || resourcePath.startsWith(extensionPrefix);
}

function getCodeBlockEditorResourceBaseUrl(webview: vscode.Webview, resource: vscode.Uri, resourceIsEntrypoint = true): string {
	const path = resourceIsEntrypoint
		? resource.path.slice(0, resource.path.lastIndexOf('/') + 1)
		: resource.path.endsWith('/') ? resource.path : `${resource.path}/`;
	return webview.asWebviewUri(resource.with({ path, query: '', fragment: '' })).toString();
}

function getNonce(): string {
	let text = '';
	const possible = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
	for (let i = 0; i < 32; i++) {
		text += possible.charAt(Math.floor(Math.random() * possible.length));
	}
	return text;
}

export function getInDocumentLinkTargetRange(
	document: vscode.TextDocument,
	target: ResolvedDocumentLinkTarget | undefined,
	webviewText = document.getText(),
): { readonly start: number; readonly endExclusive: number; readonly selectionStart: number } | undefined {
	if (target?.kind !== 'file' || !areUrisEqual(document.uri, vscode.Uri.from(target.uri))) {
		return undefined;
	}
	const targetRange = getRangeFromPositionOrRange(target.positionOrRange);
	if (!targetRange || targetRange.start.line >= document.lineCount || targetRange.end.line >= document.lineCount) {
		return undefined;
	}
	const webviewDocument = TextDocument.create(document.uri.toString(), 'markdown', 0, webviewText);
	if (targetRange.start.line >= webviewDocument.lineCount || targetRange.end.line >= webviewDocument.lineCount) {
		return undefined;
	}
	// Heading links resolve to the line start, whose Markdown marker is hidden while rendered.
	// Reveal the full line so the editor can map the target to visible content.
	let start = webviewDocument.offsetAt(targetRange.start);
	let endExclusive = webviewDocument.offsetAt(targetRange.end);
	if (targetRange.isEmpty) {
		start = webviewDocument.offsetAt({ line: targetRange.start.line, character: 0 });
		endExclusive = targetRange.start.line + 1 < webviewDocument.lineCount
			? webviewDocument.offsetAt({ line: targetRange.start.line + 1, character: 0 })
			: webviewText.length;
		while (endExclusive > start && (webviewText[endExclusive - 1] === '\n' || webviewText[endExclusive - 1] === '\r')) {
			endExclusive--;
		}
	}
	return {
		start,
		endExclusive,
		selectionStart: webviewDocument.offsetAt(targetRange.start),
	};
}

interface GutterMarkerMessage {
	readonly start: number;
	readonly endExclusive: number;
	readonly type: 'added' | 'modified' | 'deleted';
}


/**
 * Converts the line-based source control changes into source character offset
 * ranges understood by the Markdown editor's `gutterMarkers`. Added/modified
 * changes map to the offset span of their modified lines; deleted changes map to
 * an empty range at the boundary where the removed text used to be.
 *
 * Line ranges use {@link vscode.TextEditorLineRange} semantics: 1-based
 * `startLineNumber` and exclusive `endLineNumberExclusive`.
 */
function toGutterMarkers(document: vscode.TextDocument, changes: readonly vscode.TextEditorChange[]): GutterMarkerMessage[] {
	const markers: GutterMarkerMessage[] = [];
	for (const change of changes) {
		if (change.kind === vscode.TextEditorChangeKind.Deletion) {
			// The modified range is empty; place an empty marker at the start of the
			// line where the removed content used to be.
			const line = Math.max(0, change.modified.startLineNumber - 1);
			const offset = document.offsetAt(new vscode.Position(line, 0));
			markers.push({ start: offset, endExclusive: offset, type: 'deleted' });
			continue;
		}

		const start = document.offsetAt(new vscode.Position(change.modified.startLineNumber - 1, 0));
		const endExclusive = document.offsetAt(document.lineAt(change.modified.endLineNumberExclusive - 2).range.end);
		markers.push({
			start,
			endExclusive,
			type: change.kind === vscode.TextEditorChangeKind.Addition ? 'added' : 'modified',
		});
	}
	return markers;
}

export function lineRangesToGutterMarkers(document: vscode.TextDocument, changes: readonly ChangedLineRange[]): GutterMarkerMessage[] {
	return changes.map(change => {
		if (change.modifiedRange.isEmpty) {
			const offset = document.offsetAt(change.modifiedRange.start);
			return { start: offset, endExclusive: offset, type: 'deleted' };
		}

		const start = document.offsetAt(change.modifiedRange.start);
		const endExclusive = document.offsetAt(document.lineAt(change.modifiedRange.end.line - 1).range.end);
		return {
			start,
			endExclusive,
			type: change.originalRange.isEmpty ? 'added' : 'modified',
		};
	});
}
