/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CommentModeController, CommentsModel, CommentsView, EditorController, EditorModel, EditorView, GutterMarker, OffsetRange, Selection, StringEdit, StringReplacement, StringValue, commands, findNodeOffsetById, vscodeHostKeyboardProfile, vscodeLocalKeyboardProfile, type CodeBlockAstNode, type InsertAction, type LinkPresentationKind } from '@vscode/markdown-editor';
import type { IframeEmbeddedEditorHostTransport, IframeEmbeddedEditorProvider, ResolvedIframeEmbeddedEditor } from '@vscode/markdown-editor/web-editors';
import { Disposable, autorun, observableValue, transaction } from '@vscode/observables';
import { HubRpcConnection } from '@vscode/hubrpc';
import 'katex/dist/katex.min.css';
import '@vscode/markdown-editor/editor.css';
import '@vscode/markdown-editor/themes/vscode-default.css';
import '@vscode/markdown-editor/commentInput.css';
import '@vscode/markdown-editor/commentWidget.css';
import './markdownEditor.css';
import { WebviewSyntaxHighlighter } from './syntaxHighlighter';
import { WebviewLinkPresentationProvider } from './linkPresentationProvider';
import { markdownEditorHost, markdownEditorRenderer, type CodeBlockEditorProviderDefinition, type MarkdownEditorConfiguration, type MarkdownEditorHost, type MarkdownEditorVersion } from '../src/preview/markdownEditorProtocol';
import { createMarkdownEditorRpcConnection, MarkdownEditorRpcTransport } from '../src/preview/markdownEditorRpc';
import { LazyCodeBlockEditorFactory } from '../src/preview/lazyCodeBlockEditorFactory';
import { TextOperation, WebEditorClient, diffText, type ContentEdit } from '@vscode/web-editors';
import type { EditorTextVersions } from './editorTextVersions';
import { RenameController } from './renameController';
import { CompletionController } from './completionController';
import { DiagnosticsController } from './diagnosticsController';
import { ImagePasteController } from './imagePasteController';
import { createTaskProgressProvider, isTaskProgressLabels } from './taskProgress/taskProgressProvider';
import { codeBlockEditorTheme } from './codeBlockEditorTheme';
import type { MarkdownEditorInitialState } from '../src/preview/webviewInitialState';

interface VsCodeApi {
	postMessage(message: unknown): void;
	getState(): unknown;
	setState(state: unknown): void;
}

declare function acquireVsCodeApi(): VsCodeApi;

/**
 * The editor's view state, persisted as webview state (`getState`/`setState`) so
 * the scroll and cursor position are restored when the webview is reloaded or the
 * custom editor is re-created (e.g. after switching sessions and back).
 */
interface PersistedViewState {
	scrollTop?: number;
	selection?: { anchor: number; active: number };
}

interface InitialState extends MarkdownEditorInitialState {
	readonly linkPresentationRules: readonly { id: string; source: string; flags: string; kind: LinkPresentationKind }[];
}

class CodeBlockEditorHostTransport implements IframeEmbeddedEditorHostTransport {
	readonly #listeners = new Set<(message: unknown) => void>();
	readonly #pendingMessages: unknown[] = [];
	readonly #postMessage: (message: unknown) => void;
	readonly #onDispose: () => void;
	#activated = false;
	#disposed = false;

	readonly onMessage: IframeEmbeddedEditorHostTransport['onMessage'] = (listener: (message: unknown) => void) => {
		if (this.#disposed) {
			throw new Error('Code block editor host transport is disposed');
		}
		this.#listeners.add(listener);
		if (!this.#activated) {
			this.#activated = true;
			for (const message of this.#pendingMessages.splice(0)) {
				listener(message);
			}
		}
		return { dispose: () => this.#listeners.delete(listener) };
	};

	constructor(
		readonly runtimeId: string,
		postMessage: (message: unknown) => void,
		onDispose: () => void,
	) {
		this.#postMessage = postMessage;
		this.#onDispose = onDispose;
	}

	sendMessage(message: unknown): void {
		if (this.#disposed) {
			throw new Error('Code block editor host transport is disposed');
		}
		this.#postMessage(message);
	}

	acceptMessage(message: unknown): void {
		if (this.#disposed) {
			return;
		}
		if (!this.#activated) {
			this.#pendingMessages.push(message);
			return;
		}
		for (const listener of this.#listeners) {
			listener(message);
		}
	}

	dispose(): void {
		if (this.#disposed) {
			return;
		}
		this.#disposed = true;
		this.#pendingMessages.length = 0;
		this.#listeners.clear();
		this.#onDispose();
	}
}

class Editor extends Disposable {
	readonly model = new EditorModel();
	readonly #taskProgressProvider: IframeEmbeddedEditorProvider;
	isUpdatingFromExtension = false;
	#isUpdatingComments = false;
	#codeBlockEditorProviders: readonly CodeBlockEditorProviderDefinition[] = [];
	#nextCodeBlockEditorRuntimeId = 1;
	readonly #codeBlockEditorHostTransports = new Map<string, CodeBlockEditorHostTransport>();
	#controller: EditorController | undefined;
	#rename: RenameController | undefined;
	#completion: CompletionController | undefined;
	#diagnostics: DiagnosticsController | undefined;
	#imagePaste: ImagePasteController | undefined;
	#view: EditorView | undefined;
	#embeddedCodeEditorFactory: LazyCodeBlockEditorFactory | undefined;
	/** Syncs the editor text with the extension host, merging changes both make at the same time. */
	readonly #content: WebEditorClient;
	readonly #versions: EditorTextVersions;
	/** The text the editor started with, until the host's content arrives. */
	#initialText: string | undefined;
	#navigationRevision = 0;
	#navigationReady = false;
	#navigationReportScheduled = false;
	#pendingPaste = false;
	readonly #scrollHost: HTMLElement;

	readonly #comments = new CommentsModel();
	#commentsView: CommentsView | undefined;
	/** Whether the workbench feedback store currently accepts new comments for this resource. */
	readonly #acceptsComments = observableValue<boolean>('acceptsComments', false);
	readonly #vscode = acquireVsCodeApi();
	readonly #connection: HubRpcConnection;
	readonly #transport: MarkdownEditorRpcTransport;
	readonly #host: MarkdownEditorHost;
	readonly #syntaxHighlighter: WebviewSyntaxHighlighter;
	readonly #linkPresentationProvider: WebviewLinkPresentationProvider | undefined;
	#disposed = false;
	#documentReadonly: boolean;
	#userReadonly: boolean;
	readonly #readonlyMessage: string;
	#syncingReadonly = false;
	#readonlyFeedbackElement: HTMLElement | undefined;
	#readonlyFeedbackTimeout: ReturnType<typeof setTimeout> | undefined;
	#readonlyAriaContainer: HTMLElement | undefined;
	#readonlyAriaRegions: readonly [HTMLElement, HTMLElement] | undefined;
	#readonlyAriaIndex = 0;

	constructor(host: HTMLElement, initialState: InitialState) {
		super();
		this.#scrollHost = host;
		this.#documentReadonly = initialState.documentReadonly;
		this.#userReadonly = initialState.readonly;
		this.#readonlyMessage = initialState.readonlyMessage;
		this.#mountReadonlyLiveRegion();
		this.#taskProgressProvider = createTaskProgressProvider(this.model, initialState.taskProgressLabels);

		const messageSecret = document.querySelector<HTMLMetaElement>('meta[name="vscode-markdown-editor-message-secret"]')?.content;
		if (!messageSecret) {
			throw new Error('Missing Markdown editor message secret');
		}
		this.#transport = new MarkdownEditorRpcTransport(
			messageSecret,
			message => this.#vscode.postMessage(message),
			listener => {
				const onMessage = (event: MessageEvent): void => listener(event.data);
				window.addEventListener('message', onMessage);
				return { dispose: () => window.removeEventListener('message', onMessage) };
			},
		);
		this.#connection = createMarkdownEditorRpcConnection(this.#transport, (operation, error) => {
			if (!this.#disposed) {
				console.error(`Markdown editor ${operation} failed`, error);
			}
		});
		this.#host = this.#connection.get(markdownEditorHost);
		this.#syntaxHighlighter = new WebviewSyntaxHighlighter(this.#host);
		const content = this.#content = new WebEditorClient({
			connection: this.#connection,
			onError: (message, detail) => console.error(`Markdown editor content sync: ${message}`, detail),
		});
		this.#versions = {
			get current() { return content.version; },
			isCurrent: version => version?.serverRevision === content.version.serverRevision && version.clientRevision === content.version.clientRevision,
			fromHost: (version, offset) => version && content.mapOffset(version, [], offset),
		};
		this.#initialText = initialState.content;
		this.#linkPresentationProvider = initialState.richLinksEnabled
			? this._register(new WebviewLinkPresentationProvider(
				initialState.linkPresentationRules,
				this.#host,
			))
			: undefined;

		this.model.sourceText.set(new StringValue(initialState.content), undefined);
		this.model.readonlyMode.set(this.#documentReadonly || this.#userReadonly, undefined);
		this.model.lineBreak.set(initialState.lineBreak, undefined);
		this.model.renderWhitespace.set(initialState.renderWhitespace, undefined);

		this._register(this.#connection.register(markdownEditorRenderer, {
			readClipboardMedia: (request, _context, { signal }) => {
				if (!this.#imagePaste) { throw new Error('The Markdown editor is not ready to paste media.'); }
				return this.#imagePaste.readClipboardMedia(request, signal);
			},
			diagnosticsChanged: () => this.#diagnostics?.refresh(),
			codeBlockEditorProviders: ({ codeBlockEditorProviders }) => {
				this.#codeBlockEditorProviders = codeBlockEditorProviders;
				this.#embeddedCodeEditorFactory?.updateProviders(this.#createIframeProviders(codeBlockEditorProviders));
				this.#syncExtraBlockActions();
			},
			codeBlockEditorHostTransportMessage: ({ runtimeId, message }) => {
				this.#codeBlockEditorHostTransports.get(runtimeId)?.acceptMessage(message);
			},
			gutterMarkers: ({ version, markers }) => {
				const converted: GutterMarker[] = markers.map(marker => ({
					range: this.#rangeFromHost(version, marker.start, marker.endExclusive),
					type: marker.type,
				}));
				this.model.gutterMarkers.set(converted, undefined);
			},
			comments: ({ version, comments, acceptsComments }) => {
				this.#isUpdatingComments = true;
				try {
					this.#comments.set(comments.map(comment => ({
						id: comment.id,
						range: this.#rangeFromHost(version, comment.start, comment.endExclusive),
						body: comment.body,
						author: comment.author,
					})));
				} finally {
					this.#isUpdatingComments = false;
				}
				this.#acceptsComments.set(acceptsComments, undefined);
			},
			revealComment: ({ id }) => {
				this.#commentsView?.revealComment(id);
			},
			revealLinkTarget: ({ version, start, endExclusive, selectionStart }) => {
				const range = this.#rangeFromHost(version, start, endExclusive, true);
				const caret = this.#versions.fromHost(version, selectionStart);
				if (caret === undefined) {
					throw new Error('The Markdown document changed during navigation. Try again.');
				}
				this.#revealRange(range.start, range.endExclusive, { anchor: caret, active: caret }, false);
			},
			captureNavigationState: async (_message, _context, { signal }) => {
				signal.throwIfAborted();
				const selection = this.model.selection.get();
				return {
					version: this.#versions.current, revision: this.#navigationRevision,
					selection: selection ? { anchor: selection.anchor, active: selection.active } : undefined,
					scrollTop: this.#scrollHost.scrollTop,
				};
			},
			revealRange: (message, _context, { signal }) => {
				signal.throwIfAborted();
				this.#checkNavigationState(message);
				this.#revealRange(message.start, message.endExclusive, message.selection, message.preserveFocus);
			},
			restoreNavigationState: (state, _context, { signal }) => {
				signal.throwIfAborted();
				this.#checkNavigationState(state);
				if (state.selection) {
					this.#revealRange(state.selection.active, state.selection.active, state.selection, true);
				} else {
					this.model.selection.set(undefined, undefined);
				}
				this.#scrollHost.scrollTop = state.scrollTop;
			},
			command: async ({ command: commandId }) => {
				if (commandId === 'markdown.editor.triggerSuggest') {
					if (this.#documentReadonly) {
						this.#showReadonlyFeedback();
						return;
					}
					await this.#completion?.start();
					return;
				}
				if (commandId === 'markdown.editor.rename') {
					if (this.#documentReadonly) {
						this.#showReadonlyFeedback();
						return;
					}
					await this.#rename?.start();
					return;
				}
				const command = commands.find(command => command.id === commandId);
				if (command) {
					this.#controller?.executeCommand(command);
				}
			},
			highlightThemeChanged: () => {
				this.#syntaxHighlighter.themeChanged();
			},
			configurationChanged: configuration => {
				applyTypography(configuration);
				this.#view?.highlightActiveBlock.set(configuration.highlightActiveBlock, undefined);
				this.#controller?.insertActions.enabled.set(configuration.insertActionsEnabled, undefined);
				this.#view?.zoomPercent.set(configuration.zoomPercent, undefined);
				this.model.renderWhitespace.set(configuration.renderWhitespace, undefined);
				this.model.lineBreak.set(configuration.lineBreak, undefined);
				this.#setDocumentReadonly(configuration.documentReadonly);
			},
			richLinkPresentations: ({ presentations }) => {
				this.#linkPresentationProvider?.updatePresentations(presentations);
			},
		}));
		applyTypography(initialState);
		this.#createView(host, initialState.content, initialState.highlightActiveBlock, initialState.insertActionsEnabled, initialState.zoomPercent);
		// The host's edits map the selection precisely; comparing texts would move it past all text between separate changes.
		this._register(content.onDidApplyHostEdits(({ edits, content: text }) => {
			if (typeof text === 'string' && this.#initialText === undefined && text !== this.model.sourceText.get().value) {
				this.#setTextFromHost(text, toStringEdit(edits));
			}
		}));
		this._register(content.onDidChangeContent(({ content: text }) => {
			if (typeof text !== 'string') {
				return;
			}
			if (this.#initialText !== undefined) {
				this.#acceptInitialContent(this.#initialText, text);
			} else if (text !== this.model.sourceText.get().value) {
				this.#setTextFromHost(text);
			}
		}));
		// The client applies the host's content only once connected; until then, the version it reports for navigation is stale.
		this.#send('ready', content.onDidConnect.then(() => this.#host.ready({})).then(() => {
			this.#navigationReady = true;
			this.#scheduleSelectionReport();
		}));
		window.addEventListener('pagehide', this.#onPageHide);
	}

	readonly #onPageHide = (): void => this.dispose();

	/**
	 * The host's text arrived. Typing that happened before is kept: it is
	 * merged with the host's changes since the initial text and sent.
	 */
	#acceptInitialContent(initialText: string, hostText: string): void {
		this.#initialText = undefined;
		const current = this.model.sourceText.get().value;
		const [hostChange, typed] = TextOperation.transform(diffText(initialText, hostText), diffText(initialText, current));
		this.#setTextFromHost(hostChange.apply(current));
		if (!typed.isIdentity) {
			this.#content.applyEdits([{ kind: 'stringEdits', path: [], stringEdits: typed.toTextEdits() }]);
		}
	}

	#setTextFromHost(text: string, edit?: StringEdit): void {
		// Maps the selection and clears stale pending-paragraph state.
		this.isUpdatingFromExtension = true;
		try {
			this.model.replaceSourceText(new StringValue(text), edit);
		} finally {
			this.isUpdatingFromExtension = false;
		}
		this.#scheduleSelectionReport();
	}

	/** Maps a range the host sent into the editor text; offsets that cannot be mapped are kept, or rejected if `strict`. */
	#rangeFromHost(version: MarkdownEditorVersion, start: number, endExclusive: number, strict = false): OffsetRange {
		const mappedStart = this.#versions.fromHost(version, start);
		const mappedEnd = this.#versions.fromHost(version, endExclusive);
		if (mappedStart === undefined || mappedEnd === undefined) {
			if (strict) {
				throw new Error('The Markdown document changed during navigation. Try again.');
			}
			const length = this.model.sourceText.get().value.length;
			return OffsetRange.fromTo(Math.min(start, length), Math.min(Math.max(start, endExclusive), length));
		}
		return OffsetRange.fromTo(mappedStart, Math.max(mappedStart, mappedEnd));
	}

	#checkNavigationState(state: { version: MarkdownEditorVersion; revision: number }): void {
		if (this.#disposed || !this.#versions.isCurrent(state.version) || state.revision !== this.#navigationRevision) {
			throw new Error('The Markdown document changed during navigation. Try again.');
		}
	}

	#revealRange(start: number, endExclusive: number, selection: { anchor: number; active: number } | undefined, preserveFocus: boolean): void {
		const length = this.model.sourceText.get().value.length;
		if (start > endExclusive || endExclusive > length || selection && Math.max(selection.anchor, selection.active) > length) {
			throw new Error('Invalid Markdown editor navigation range');
		}
		if (selection) {
			transaction(tx => {
				this.model.pendingParagraph.set(undefined, tx);
				this.model.selectionSource.set('user', tx);
				this.model.selection.set(new Selection(selection.anchor, selection.active), tx);
			});
		}
		if (!preserveFocus) { this.#view?.focus(); }
		this.#view?.revealRangeAtTop(OffsetRange.fromTo(start, endExclusive));
	}

	#scheduleSelectionReport(): void {
		if (!this.#navigationReady || this.#navigationReportScheduled || this.#disposed) { return; }
		this.#navigationReportScheduled = true;
		queueMicrotask(() => {
			this.#navigationReportScheduled = false;
			if (this.#disposed) { return; }
			const selection = this.model.selection.get();
			// Sent after the edits it depends on; the host maps it into its text.
			this.#send('selectionChanged', this.#host.selectionChanged({
				version: this.#versions.current,
				selection: selection ? { anchor: selection.anchor, active: selection.active } : undefined,
			}));
		});
	}

	#send(operation: string, request: Promise<void> | void): void {
		void request?.catch(error => {
			if (!this.#disposed) {
				console.error(`Markdown editor ${operation} failed`, error);
			}
		});
	}

	override dispose(): void {
		if (this.#disposed) {
			return;
		}
		this.#hideReadonlyFeedback();
		this.#readonlyFeedbackElement?.remove();
		this.#readonlyFeedbackElement = undefined;
		this.#readonlyAriaContainer?.remove();
		this.#readonlyAriaContainer = undefined;
		this.#readonlyAriaRegions = undefined;
		window.removeEventListener('pagehide', this.#onPageHide);
		for (const transport of Array.from(this.#codeBlockEditorHostTransports.values())) {
			transport.dispose();
		}
		this.#disposed = true;
		this.#syntaxHighlighter.dispose();
		super.dispose();
		this.#content.dispose();
	}

	#setDocumentReadonly(documentReadonly: boolean): void {
		if (this.#documentReadonly === documentReadonly) {
			return;
		}
		this.#documentReadonly = documentReadonly;
		this.#view?.showReadonlyToggle.set(!documentReadonly, undefined);
		if (!documentReadonly) {
			this.#hideReadonlyFeedback();
		}
		this.#syncingReadonly = true;
		try {
			this.model.readonlyMode.set(documentReadonly || this.#userReadonly, undefined);
		} finally {
			this.#syncingReadonly = false;
		}
	}

	#mountReadonlyLiveRegion(): void {
		const container = document.createElement('div');
		container.className = 'md-sr-only';
		const createRegion = (): HTMLElement => {
			const region = document.createElement('div');
			region.setAttribute('role', 'status');
			region.setAttribute('aria-live', 'polite');
			region.setAttribute('aria-atomic', 'true');
			return region;
		};
		const first = createRegion();
		const second = createRegion();
		container.append(first, second);
		document.body.appendChild(container);
		this.#readonlyAriaContainer = container;
		this.#readonlyAriaRegions = [first, second];
	}

	#showReadonlyFeedback(): void {
		if (!this.#documentReadonly || this.#disposed) {
			return;
		}
		if (!this.#readonlyFeedbackElement) {
			const banner = document.createElement('div');
			banner.className = 'md-document-readonly-toast';
			banner.setAttribute('aria-hidden', 'true');
			banner.textContent = this.#readonlyMessage;
			document.body.appendChild(banner);
			this.#readonlyFeedbackElement = banner;
		}
		if (this.#readonlyAriaRegions) {
			const [active, inactive] = this.#readonlyAriaIndex === 0
				? this.#readonlyAriaRegions
				: [this.#readonlyAriaRegions[1], this.#readonlyAriaRegions[0]];
			this.#readonlyAriaIndex = 1 - this.#readonlyAriaIndex;
			inactive.textContent = '';
			active.textContent = this.#readonlyMessage;
		}
		this.#readonlyFeedbackElement.classList.add('visible');
		if (this.#readonlyFeedbackTimeout !== undefined) {
			clearTimeout(this.#readonlyFeedbackTimeout);
		}
		this.#readonlyFeedbackTimeout = setTimeout(() => {
			this.#readonlyFeedbackTimeout = undefined;
			this.#readonlyFeedbackElement?.classList.remove('visible');
		}, 2500);
	}

	#hideReadonlyFeedback(): void {
		if (this.#readonlyFeedbackTimeout !== undefined) {
			clearTimeout(this.#readonlyFeedbackTimeout);
			this.#readonlyFeedbackTimeout = undefined;
		}
		this.#readonlyFeedbackElement?.classList.remove('visible');
	}

	#createView(host: HTMLElement, content: string, highlightActiveBlock: boolean, insertActionsEnabled: boolean, zoomPercent: number): void {
		const model = this.model;
		const scriptNonce = document.querySelector<HTMLMetaElement>('meta[name="vscode-markdown-editor-script-nonce"]')?.content;
		const iframeBootstrapUrl = new URL(location.href);
		// Nested frames must use the empty webview bootstrap, not the restricted index.html entrypoint.
		iframeBootstrapUrl.pathname = '/fake.html';
		const embeddedCodeEditorFactory = this._register(new LazyCodeBlockEditorFactory({
			providers: this.#createIframeProviders(this.#codeBlockEditorProviders),
			scriptNonce,
			...codeBlockEditorTheme(document),
			iframeBootstrapUrl: iframeBootstrapUrl.href,
			onAmbiguous: (language, providers) => this.#send('codeBlockEditorDiagnostic', this.#host.codeBlockEditorDiagnostic({
				message: `Ambiguous providers for ${language}: ${providers.map(provider => provider.id).join(', ')}`,
			})),
			onDidChange: () => this.#view?.refreshEmbeddedCodeEditors(),
		}, async () => {
			const { VirtualizedIframeEmbeddedEditorFactory } = await import('@vscode/markdown-editor/web-editors');
			return options => new VirtualizedIframeEmbeddedEditorFactory(options);
		}, error => {
			console.error('Markdown editor loading embedded editors failed', error);
			this.#send('codeBlockEditorDiagnostic', this.#host.codeBlockEditorDiagnostic({
				message: `Failed to load embedded editors: ${error instanceof Error ? error.message : String(error)}. Reopen the editor to retry.`,
			}));
		}));
		this.#embeddedCodeEditorFactory = embeddedCodeEditorFactory;
		// The scroll + cursor position last persisted for this document, captured
		// before any listener below can overwrite it, so it survives the editor being
		// re-created (e.g. after a session switch).
		const savedViewState = this.#getViewState();

		const view = this._register(new EditorView(model, {
			classNames: ['md-theme-vscode-default'],
			highlightActiveBlock,
			zoomPercent,
			showReadonlyToggle: !this.#documentReadonly,
			presentation: model.readonlyMode.get() ? 'reading' : 'editing',
			syntaxHighlighter: this.#syntaxHighlighter,
			linkPresentationProvider: this.#linkPresentationProvider,
			embeddedCodeEditorFactory,
			onEmbeddedCodeEditorEdit: (block: CodeBlockAstNode, contentEdit: StringEdit) => {
				if (this.#documentReadonly) {
					this.#showReadonlyFeedback();
					return;
				}
				const doc = model.document.get();
				const blockOffset = findNodeOffsetById(doc, block);
				if (blockOffset === undefined) { return; }
				const contentStart = blockOffset + block.codeOffset;
				model.applyEdit(new StringEdit(
					contentEdit.replacements.map(replacement => StringReplacement.replace(
						replacement.replaceRange.delta(contentStart),
						replacement.newText,
					)),
				));
			},
			onOpenLink: (url, event) => {
				this.#send('openLink', this.#host.openLink({ href: url, openToSide: event.altKey }));
			},
			onToggleCheckbox: (item, newChecked) => {
				if (this.#documentReadonly) {
					this.#showReadonlyFeedback();
					return;
				}
				model.setTaskCheckboxChecked(item, newChecked);
			},
		}));
		this.#view = view;
		const onReadonlyKeyDown = (event: KeyboardEvent): void => {
			if (this.#documentReadonly && !isNestedEditableTarget(event.target, view.element) && isEditingKeyEvent(event)) {
				this.#showReadonlyFeedback();
			}
		};
		const onReadonlyClipboardEdit = (event: ClipboardEvent): void => {
			if (this.#documentReadonly && !isNestedEditableTarget(event.target, view.element)) {
				event.preventDefault();
				this.#showReadonlyFeedback();
			}
		};
		view.element.addEventListener('keydown', onReadonlyKeyDown, true);
		view.element.addEventListener('paste', onReadonlyClipboardEdit, true);
		view.element.addEventListener('cut', onReadonlyClipboardEdit, true);
		this._register({
			dispose: () => {
				view.element.removeEventListener('keydown', onReadonlyKeyDown, true);
				view.element.removeEventListener('paste', onReadonlyClipboardEdit, true);
				view.element.removeEventListener('cut', onReadonlyClipboardEdit, true);
			},
		});
		this.#rename = this._register(new RenameController(model, view, this.#host, this.#versions));
		this.#completion = this._register(new CompletionController(model, view, this.#host, this.#versions));
		this.#diagnostics = this._register(new DiagnosticsController(model, view, this.#host, this.#versions));

		// Wire history chords (undo/redo) to the extension so they run against the
		// backing TextDocument's own undo stack. `record` is deliberately omitted:
		// the TextDocument owns the history, and a second local stack would drift
		// from the Edit menu, dirty state and hot exit.
		this.#controller = this._register(new EditorController(model, view, {
			clipboardStrategy: this.#imagePaste = this._register(new ImagePasteController(model, view, this.#host, this.#versions, navigator.clipboard, insert => {
				this.#pendingPaste = true;
				try {
					insert();
				} finally {
					this.#pendingPaste = false;
				}
			})),
			keyboardProfile: vscodeLocalKeyboardProfile,
			forwardedKeyboardProfile: vscodeHostKeyboardProfile,
			onInsertActionsTelemetry: event => {
				this.#host.insertActionTelemetry(event);
			},
			historyStrategy: {
				undo: () => this.#send('history undo', this.#host.history({ command: 'undo' })),
				redo: () => this.#send('history redo', this.#host.history({ command: 'redo' })),
			},
		}));
		const onPointerDown = (): void => {
			const sel = this.model.selection.read(undefined);
			this.#send('undoEditHint', this.#host.undoEditHint({
				kind: 'break',
				version: this.#versions.current,
				offset: sel?.active,
			}));
		};
		view.element.addEventListener('pointerdown', onPointerDown);
		this._register({ dispose: () => view.element.removeEventListener('pointerdown', onPointerDown) });
		let lastEditorFocus: boolean | undefined;
		this.#controller.insertActions.enabled.set(insertActionsEnabled, undefined);
		this.#syncExtraBlockActions();
		const postEditorFocus = (): void => {
			const focused = document.hasFocus() && document.activeElement === view.element;
			if (focused === lastEditorFocus) {
				return;
			}
			lastEditorFocus = focused;
			this.#send('editorFocusChanged', this.#host.editorFocusChanged({ focused }));
		};
		const onFocusOut = (): void => queueMicrotask(postEditorFocus);
		document.addEventListener('focusin', postEditorFocus);
		document.addEventListener('focusout', onFocusOut);
		window.addEventListener('focus', postEditorFocus);
		window.addEventListener('blur', postEditorFocus);
		this._register({
			dispose: () => {
				document.removeEventListener('focusin', postEditorFocus);
				document.removeEventListener('focusout', onFocusOut);
				window.removeEventListener('focus', postEditorFocus);
				window.removeEventListener('blur', postEditorFocus);
			},
		});
		// When the webview gets focus, for example right after the editor opens, and nothing in it
		// has focus yet, put the caret into the document so typing works right away.
		const focusEditorOnWindowFocus = (): void => {
			const active = document.activeElement;
			if (!this.model.readonlyMode.get() && (!active || active === document.body || active === document.documentElement)) {
				view.focus();
			}
		};
		window.addEventListener('focus', focusEditorOnWindowFocus);
		this._register({ dispose: () => window.removeEventListener('focus', focusEditorOnWindowFocus) });
		host.appendChild(view.element);
		if (document.hasFocus()) {
			focusEditorOnWindowFocus();
		}
		postEditorFocus();

		// Render comments as the VS Code V2 markdown cards. The card colours come
		this.#commentsView = this._register(new CommentsView(this.#comments, view));
		// The comment input (the gdocs-style "add a comment" affordance) is only
		// useful when the workbench feedback store will actually accept the comment;
		// otherwise submitting is a no-op. Mount the controller only while the
		// resource is in scope for a session, and tear it down when it leaves scope.
		let commentController: CommentModeController | undefined;
		this._register(autorun((reader) => {
			const accepts = reader.readObservable(this.#acceptsComments);
			if (accepts && !commentController) {
				commentController = new CommentModeController(model, view, {
					onSubmit: ({ text, range }) => {
						this.#send('addComment', this.#host.addComment({ start: range.start, endExclusive: range.endExclusive, text, version: this.#versions.current }));
					},
				});
			} else if (!accepts && commentController) {
				commentController.dispose();
				commentController = undefined;
			}
		}));
		this._register({ dispose: () => commentController?.dispose() });

		// The comment card's delete button mutates the local CommentsModel
		// directly. Mirror those removals back to the extension so the shared
		// store (and the code editor) stay in sync. Removals coming from an
		// extension-driven update set `#isUpdatingComments`, so they are not
		// echoed back.
		let knownCommentIds = new Set(this.#comments.comments.get().map(comment => comment.id));
		this._register(autorun((reader) => {
			const currentIds = new Set(reader.readObservable(this.#comments.comments).map(comment => comment.id));
			if (!this.#isUpdatingComments) {
				for (const id of knownCommentIds) {
					if (!currentIds.has(id)) {
						this.#send('deleteComment', this.#host.deleteComment({ id }));
					}
				}
			}
			knownCommentIds = currentIds;
		}));

		if (savedViewState.selection) {
			const max = content.length;
			const anchor = Math.min(savedViewState.selection.anchor, max);
			const active = Math.min(savedViewState.selection.active, max);
			model.selection.set(new Selection(anchor, active), undefined);
		}

		// Persist scroll as webview state (throttled to a frame). Registered after the
		// restore above so it never clobbers the values we are about to restore.
		let scrollSaveScheduled = false;
		const saveScroll = (): void => {
			scrollSaveScheduled = false;
			this.#patchViewState({ scrollTop: host.scrollTop });
		};
		const onScroll = (): void => {
			if (scrollSaveScheduled) { return; }
			scrollSaveScheduled = true;
			requestAnimationFrame(saveScroll);
		};
		host.addEventListener('scroll', onScroll, { passive: true });
		this._register({ dispose: () => host.removeEventListener('scroll', onScroll) });

		// Flush the latest scroll synchronously before the webview is hidden or torn
		// down, since the frame-throttled save above may not have run yet.
		const onHide = (): void => {
			if (document.visibilityState === 'hidden') {
				this.#patchViewState({ scrollTop: host.scrollTop });
			}
		};
		document.addEventListener('visibilitychange', onHide);
		window.addEventListener('pagehide', saveScroll);
		this._register({ dispose: () => { document.removeEventListener('visibilitychange', onHide); window.removeEventListener('pagehide', saveScroll); } });

		// Track the last seen text and selection so we can distinguish pure
		// caret navigation from typing-induced caret movement and report
		// deletion direction (Backspace vs Delete) for undo grouping.
		let previousText = this.model.sourceText.get().value;
		let previousSelection = this.model.selection.get();

		// Persist the cursor whenever it moves.
		this._register(autorun((reader) => {
			const sel = reader.readObservable(this.model.selection);
			this.#patchViewState({ selection: sel ? { anchor: sel.anchor, active: sel.active } : undefined });
			const currentText = this.model.sourceText.read(undefined).value;
			if (currentText === previousText) {
				if (!this.isUpdatingFromExtension && sel && previousSelection
					&& (sel.anchor !== previousSelection.anchor || sel.active !== previousSelection.active)) {
					this.#send('undoEditHint', this.#host.undoEditHint({
						kind: 'break',
						version: this.#versions.current,
						offset: sel.active,
					}));
				}
				previousSelection = sel;
			}
			this.#scheduleSelectionReport();
		}));

		// Persist the edit/read-only mode as the global default whenever the lock
		// toggle flips it, so the next Markdown editor opens in the same mode. The
		// initial (restored) value is skipped so opening an editor doesn't re-write it.
		let firstReadonly = true;
		this._register(autorun((reader) => {
			const isReadonly = reader.readObservable(this.model.readonlyMode);
			this.model.presentation.set(isReadonly ? 'reading' : 'editing', undefined);
			if (this.#documentReadonly) {
				if (!isReadonly) {
					this.model.readonlyMode.set(true, undefined);
				}
			} else if (!firstReadonly && !this.#syncingReadonly) {
				this.#userReadonly = isReadonly;
				this.#send('setReadonly', this.#host.setReadonly({ readonly: isReadonly }));
			}
			firstReadonly = false;
		}));

		// Forward user edits to the extension. Edits are ignored by the model while
		// read-only, so this is a no-op in that mode; keeping it always registered
		// means unlocking a read-only editor immediately resumes edit forwarding.
		// Until the host's content arrives, edits are kept and merged with it then.
		this._register(autorun((reader) => {
			const text = reader.readObservable(this.model.sourceText).value;
			if (text !== previousText) {
				this.#navigationRevision++;
				this.#scheduleSelectionReport();
			}
			if (!this.isUpdatingFromExtension && text !== previousText && this.#initialText === undefined) {
				const edit = computeTextEdit(previousText, text);
				const version = this.#versions.current;
				if (this.#pendingPaste) {
					this.#send('undoEditHint', this.#host.undoEditHint({
						kind: 'isolated',
						version,
						offset: edit.start,
						length: edit.text.length,
					}));
				} else if (edit.text.length === 0 && edit.endExclusive > edit.start && previousSelection) {
					const deletedLength = edit.endExclusive - edit.start;
					if (previousSelection.anchor !== previousSelection.active) {
						this.#send('undoEditHint', this.#host.undoEditHint({ kind: 'isolated' }));
					} else if (edit.endExclusive === previousSelection.active) {
						this.#send('undoEditHint', this.#host.undoEditHint({ kind: 'deleteBackward', version, offset: edit.start, length: deletedLength }));
					} else if (edit.start === previousSelection.active) {
						this.#send('undoEditHint', this.#host.undoEditHint({ kind: 'deleteForward', version, offset: edit.start, length: deletedLength }));
					} else {
						this.#send('undoEditHint', this.#host.undoEditHint({ kind: 'isolated' }));
					}
				}
				this.#content.applyEdits([{
					kind: 'stringEdits',
					path: [],
					stringEdits: [{ offset: edit.start, length: edit.endExclusive - edit.start, newText: edit.text }],
				}]);
			}
			previousText = text;
			previousSelection = this.model.selection.read(undefined);
		}));

		// Restore scroll last: content height settles over a few frames (async parse,
		// syntax highlighting, mermaid), so re-apply until it sticks.
		// TODO@copilot: Consider using a more robust method for restoring scroll position, e.g. by waiting for the editor to stabilize
		this.#restoreScroll(host, savedViewState.scrollTop);
	}

	#syncExtraBlockActions(): void {
		if (!this.#controller) {
			return;
		}
		const seen = new Set<string>(['mermaid', 'widget:task-progress']);
		const actions: InsertAction[] = [];
		for (const provider of this.#codeBlockEditorProviders) {
			const language = provider.selector.language;
			if (!language || seen.has(language)) {
				continue;
			}
			seen.add(language);
			const content = provider.insertAction?.content;
			const label = provider.insertAction?.label ?? formatCodeBlockEditorLabel(language);
			if (content !== undefined) {
				// Place the caret on a new line after the closing fence so the embedded editor renders immediately.
				const text = `\`\`\`${language}\n${content}\n\`\`\`\n`;
				actions.push({
					id: language === 'drawio' ? 'drawio' : 'contributed',
					label,
					text,
					cursorOffset: text.length,
				});
			} else {
				const text = `\`\`\`${language}\n\n\`\`\`\n`;
				actions.push({
					id: language === 'drawio' ? 'drawio' : 'contributed',
					label,
					text,
					cursorOffset: text.length,
				});
			}
		}
		this.#controller.insertActions.extraBlockActions.set(actions, undefined);
	}

	#createIframeProviders(definitions: readonly CodeBlockEditorProviderDefinition[]): readonly IframeEmbeddedEditorProvider[] {
		return [...definitions.map<IframeEmbeddedEditorProvider>(definition => ({
			id: definition.id,
			selector: definition.selector,
			createHostTransport: runtimeKey => this.#createCodeBlockEditorHostTransport(definition.id, runtimeKey),
			resolve: definition.source.kind === 'static'
				? async () => definition.source.kind === 'static' ? definition.source.descriptor : undefined
				: language => this.#resolveCodeBlockEditor(definition.id, language),
		})), this.#taskProgressProvider];
	}

	#createCodeBlockEditorHostTransport(providerId: string, runtimeKey: string): CodeBlockEditorHostTransport {
		const runtimeId = `${providerId}:${this.#nextCodeBlockEditorRuntimeId++}`;
		const transport = new CodeBlockEditorHostTransport(
			runtimeId,
			message => this.#send('codeBlockEditorHostTransportMessage', this.#host.codeBlockEditorHostTransportMessage({
				runtimeId,
				message,
			})),
			() => {
				this.#codeBlockEditorHostTransports.delete(runtimeId);
				this.#send('disposeCodeBlockEditorHostTransport', this.#host.disposeCodeBlockEditorHostTransport({
					runtimeId,
				}));
			},
		);
		this.#codeBlockEditorHostTransports.set(runtimeId, transport);
		this.#send('createCodeBlockEditorHostTransport', this.#host.createCodeBlockEditorHostTransport({
			runtimeId,
			providerId,
			runtimeKey,
		}));
		return transport;
	}

	async #resolveCodeBlockEditor(providerId: string, language: string): Promise<ResolvedIframeEmbeddedEditor | undefined> {
		try {
			const result = await this.#host.resolveCodeBlockEditor({ providerId, language });
			return this.#disposed ? undefined : result.descriptor;
		} catch (error) {
			if (!this.#disposed) {
				console.error('Markdown editor resolveCodeBlockEditor failed', error);
			}
			throw error;
		}
	}

	#getViewState(): PersistedViewState {
		return (this.#vscode.getState() as PersistedViewState | undefined) ?? {};
	}

	#patchViewState(patch: PersistedViewState): void {
		this.#vscode.setState({ ...this.#getViewState(), ...patch });
	}

	#restoreScroll(host: HTMLElement, scrollTop: number | undefined): void {
		if (typeof scrollTop !== 'number' || scrollTop <= 0) {
			return;
		}
		let tries = 0;
		const apply = (): void => {
			host.scrollTop = scrollTop;
			if (++tries < 6 && Math.abs(host.scrollTop - scrollTop) > 1) {
				requestAnimationFrame(apply);
			}
		};
		requestAnimationFrame(apply);
	}
}

function readInitialState(): InitialState {
	const element = document.getElementById('vscode-markdown-editor-initial-state');
	if (!(element instanceof HTMLMetaElement)) {
		throw new Error('Markdown editor initial state was not found.');
	}
	element.remove();
	const value: unknown = JSON.parse(decodeURIComponent(element.content));
	if (!isInitialState(value)) {
		throw new Error('Markdown editor initial state is invalid.');
	}
	return value;
}

function isInitialState(value: unknown): value is InitialState {
	if (!value || typeof value !== 'object') {
		return false;
	}
	const candidate = value as Record<string, unknown>;
	return typeof candidate.content === 'string'
		&& isTaskProgressLabels(candidate.taskProgressLabels)
		&& typeof candidate.readonly === 'boolean'
		&& typeof candidate.readonlyMessage === 'string'
		&& typeof candidate.documentReadonly === 'boolean'
		&& typeof candidate.highlightActiveBlock === 'boolean'
		&& typeof candidate.insertActionsEnabled === 'boolean'
		&& typeof candidate.renderWhitespace === 'boolean'
		&& (candidate.lineBreak === '\n' || candidate.lineBreak === '\r\n')
		&& (candidate.fontFamily === undefined || typeof candidate.fontFamily === 'string')
		&& (candidate.fontSize === undefined || (typeof candidate.fontSize === 'number' && Number.isFinite(candidate.fontSize)))
		&& (candidate.lineHeight === undefined || (typeof candidate.lineHeight === 'number' && Number.isFinite(candidate.lineHeight)))
		&& typeof candidate.richLinksEnabled === 'boolean'
		&& Array.isArray(candidate.linkPresentationRules);
}

function applyTypography({ fontFamily, fontSize, lineHeight }: Pick<MarkdownEditorConfiguration, 'fontFamily' | 'fontSize' | 'lineHeight'>): void {
	const style = document.documentElement.style;
	setOptionalStyleProperty(style, '--markdown-font-family', fontFamily);
	setOptionalStyleProperty(style, '--markdown-font-size', fontSize !== undefined ? `${fontSize}px` : undefined);
	setOptionalStyleProperty(style, '--markdown-line-height', lineHeight !== undefined ? `${lineHeight}` : undefined);
}

function setOptionalStyleProperty(style: CSSStyleDeclaration, property: string, value: string | undefined): void {
	if (value === undefined) {
		style.removeProperty(property);
	} else {
		style.setProperty(property, value);
	}
}

function isNestedEditableTarget(target: EventTarget | null, editorRoot: HTMLElement): boolean {
	const element = target instanceof HTMLElement
		? target
		: target instanceof Node
			? target.parentElement
			: null;
	if (!element || element === editorRoot) {
		return false;
	}
	const editable = element.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]');
	return editable !== null && editable !== editorRoot;
}

function isEditingKeyEvent(event: KeyboardEvent): boolean {
	if (event.metaKey || event.ctrlKey) {
		const key = event.key.toLowerCase();
		return key === 'v' || key === 'x' || key === 'z' || key === 'y';
	}
	if (event.altKey) {
		return false;
	}
	return event.key.length === 1 || event.key === 'Backspace' || event.key === 'Delete' || event.key === 'Enter';
}

function computeTextEdit(previousText: string, text: string): { start: number; endExclusive: number; text: string } {
	let start = 0;
	while (start < previousText.length && start < text.length && previousText.charCodeAt(start) === text.charCodeAt(start)) {
		start++;
	}

	let previousEnd = previousText.length;
	let end = text.length;
	while (previousEnd > start && end > start && previousText.charCodeAt(previousEnd - 1) === text.charCodeAt(end - 1)) {
		previousEnd--;
		end--;
	}

	return {
		start,
		endExclusive: previousEnd,
		text: text.slice(start, end),
	};
}

/** The text edit of a host change, with offsets into the text before it; `undefined` for other kinds of change. */
function toStringEdit(edits: readonly ContentEdit[]): StringEdit | undefined {
	if (edits.length !== 1 || edits[0].kind !== 'stringEdits' || edits[0].path.length !== 0) {
		return undefined;
	}
	// The protocol's edits apply one after another; shift each back by what the previous ones inserted.
	let delta = 0;
	return new StringEdit(TextOperation.fromTextEdits(edits[0].stringEdits).toTextEdits().map(edit => {
		const start = edit.offset - delta;
		delta += edit.newText.length - edit.length;
		return StringReplacement.replace(new OffsetRange(start, start + edit.length), edit.newText);
	}));
}

function formatCodeBlockEditorLabel(language: string): string {
	const normalized = language.toLowerCase();
	if (normalized === 'drawio') {
		return 'Draw.io';
	}
	return language
		.split(/[-_:/]+/)
		.filter(Boolean)
		.map(part => part.charAt(0).toUpperCase() + part.slice(1))
		.join(' ');
}

new Editor(document.getElementById('editor')!, readInitialState());
