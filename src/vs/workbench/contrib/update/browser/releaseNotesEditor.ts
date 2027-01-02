/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { $, addDisposableListener, getWindow } from '../../../../base/browser/dom.js';
import { safeSetInnerHtml, sanitizeHtml } from '../../../../base/browser/domSanitize.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { allowedMarkdownHtmlAttributes, allowedMarkdownHtmlTags } from '../../../../base/browser/markdownRenderer.js';
import { status } from '../../../../base/browser/ui/aria/aria.js';
import { raceTimeout, RunOnceScheduler } from '../../../../base/common/async.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { onUnexpectedError } from '../../../../base/common/errors.js';
import { Event } from '../../../../base/common/event.js';
import { escapeMarkdownSyntaxTokens } from '../../../../base/common/htmlContent.js';
import { UILabelProvider } from '../../../../base/common/keybindingLabels.js';
import { KeybindingParser } from '../../../../base/common/keybindingParser.js';
import { Modifiers } from '../../../../base/common/keybindings.js';
import * as marked from '../../../../base/common/marked/marked.js';
import { escape } from '../../../../base/common/strings.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { TokenizationRegistry } from '../../../../editor/common/languages.js';
import { generateTokensCSSForColorMap } from '../../../../editor/common/languages/supports/tokenization.js';
import { ILanguageService } from '../../../../editor/common/languages/language.js';
import { tokenizeToString } from '../../../../editor/common/languages/textToHtmlTokenizer.js';
import * as nls from '../../../../nls.js';
import { IExperimentalSettingsService } from '../../../services/configuration/common/experimentalSettings.js';
import { IWorkbenchEnvironmentService } from '../../../services/environment/common/environmentService.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { IProductService } from '../../../../platform/product/common/productService.js';
import { asTextOrError, IRequestService } from '../../../../platform/request/common/request.js';
import { DEFAULT_MARKDOWN_STYLES, renderMarkdownDocument } from '../../markdown/browser/markdownDocumentRenderer.js';
import { WebviewInput } from '../../webviewPanel/browser/webviewEditorInput.js';
import { IWebviewWorkbenchService } from '../../webviewPanel/browser/webviewWorkbenchService.js';
import { IEditorGroupsService } from '../../../services/editor/common/editorGroupsService.js';
import { ACTIVE_GROUP, IEditorService } from '../../../services/editor/common/editorService.js';
import { IExtensionService } from '../../../services/extensions/common/extensions.js';
import { getTelemetryLevel, supportsTelemetry } from '../../../../platform/telemetry/common/telemetryUtils.js';
import { IConfigurationChangeEvent, IConfigurationService, isConfigured } from '../../../../platform/configuration/common/configuration.js';
import { ITelemetryService, TelemetryLevel } from '../../../../platform/telemetry/common/telemetry.js';
import { logSettingExperimentTrigger } from '../../../../platform/telemetry/common/experimentTrigger.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { SimpleSettingRenderer } from '../../markdown/browser/markdownSettingRenderer.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { Schemas } from '../../../../base/common/network.js';
import { ICodeEditorService } from '../../../../editor/browser/services/codeEditorService.js';
import { dirname } from '../../../../base/common/resources.js';
import { asWebviewUri } from '../../webview/common/webview.js';
import { IAccessibilityService } from '../../../../platform/accessibility/common/accessibility.js';
import { AccessibilityVerbositySettingId } from '../../accessibility/browser/accessibilityConfiguration.js';
import { AccessibilityCommandId } from '../../accessibility/common/accessibilityCommands.js';
import { RUN_ONBOARDING_TRYOUT_COMMAND_ID } from '../../onboarding/common/onboardingTryout.js';
import { ReleaseNotesTryouts } from './releaseNotesTryouts.js';
import { indexReleaseNotesContent, initializeReleaseNotesTelemetry, ReleaseNotesSource, ReleaseNotesTelemetry } from './releaseNotesTelemetry.js';
import { IHostService } from '../../../services/host/browser/host.js';
import { ILifecycleService } from '../../../services/lifecycle/common/lifecycle.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { encodeHex, VSBuffer } from '../../../../base/common/buffer.js';
import { isWeb, OperatingSystem, OS } from '../../../../base/common/platform.js';

interface IReleaseNotesCodeBlock {
	readonly id: string;
	readonly text: string;
	readonly language: string | undefined;
}

interface IReleaseNotesTokenization {
	readonly value: string;
	readonly codeBlocks: readonly { readonly id: string; readonly html: string }[];
}

interface IReleaseNotesTelemetryDocument extends IDisposable {
	readonly tracker: ReleaseNotesTelemetry;
	refresh(): void;
}

interface IHighlightsVideoOptions {
	readonly enabled: boolean;
	readonly onDidResolve?: (available: boolean) => void;
	readonly onInvalid?: () => void;
}

const highlightsVideoSetting = 'update.showReleaseHighlightsVideo';
const highlightsVideoBlock = /<!--\s*%IF\s+HIGHLIGHTS_VIDEO\s*%([\s\S]*?)%ENDIF\s*%\s*-->/gi;

export class ReleaseNotesManager extends Disposable {
	private readonly _simpleSettingRenderer: SimpleSettingRenderer;
	private readonly _releaseNotesCache = new Map<string, Promise<{ text: string; revision: string }>>();

	private _currentReleaseNotes: WebviewInput | undefined = undefined;
	private readonly _currentDocument = this._register(new MutableDisposable<ReleaseNotesTryouts>());
	private readonly _pendingDocument = this._register(new MutableDisposable<ReleaseNotesTryouts>());
	private readonly _webviewDisposables = this._register(new MutableDisposable<DisposableStore>());
	private _showRequest = 0;
	private _tokenizationRequest = 0;
	private _codeBlocks: readonly IReleaseNotesCodeBlock[] = [];
	private readonly _telemetryDocument = this._register(new MutableDisposable<IReleaseNotesTelemetryDocument>());

	constructor(
		@IWorkbenchEnvironmentService private readonly _environmentService: IWorkbenchEnvironmentService,
		@IKeybindingService private readonly _keybindingService: IKeybindingService,
		@ILanguageService private readonly _languageService: ILanguageService,
		@IOpenerService private readonly _openerService: IOpenerService,
		@IRequestService private readonly _requestService: IRequestService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IExperimentalSettingsService private readonly _experimentalSettingsService: IExperimentalSettingsService,
		@IEditorService private readonly _editorService: IEditorService,
		@IEditorGroupsService private readonly _editorGroupService: IEditorGroupsService,
		@ICodeEditorService private readonly _codeEditorService: ICodeEditorService,
		@IWebviewWorkbenchService private readonly _webviewWorkbenchService: IWebviewWorkbenchService,
		@IExtensionService private readonly _extensionService: IExtensionService,
		@IProductService private readonly _productService: IProductService,
		@IInstantiationService private readonly _instantiationService: IInstantiationService,
		@IAccessibilityService private readonly _accessibilityService: IAccessibilityService,
		@IHostService private readonly _hostService: IHostService,
		@ILifecycleService private readonly _lifecycleService: ILifecycleService,
		@ILogService private readonly _logService: ILogService,
		@ITelemetryService private readonly _telemetryService: ITelemetryService,
	) {
		super();

		this._register(TokenizationRegistry.onDidChange(() => {
			this.updateTokenization().catch(onUnexpectedError);
		}));

		this._register(_configurationService.onDidChangeConfiguration((e) => this.onDidChangeConfiguration(e)));
		this._register(_webviewWorkbenchService.onDidChangeActiveWebviewEditor((e) => this.onDidChangeActiveWebviewEditor(e)));
		this._simpleSettingRenderer = this._instantiationService.createInstance(SimpleSettingRenderer);
	}

	private async updateTokenization(): Promise<void> {
		const input = this._currentReleaseNotes;
		const document = this._currentDocument.value;
		if (!input || !document) {
			return;
		}
		const request = ++this._tokenizationRequest;
		const codeBlocks = await Promise.all(this._codeBlocks.map(async block => {
			const languageId = block.language
				? this._languageService.getLanguageIdByLanguageName(block.language) ?? this._languageService.getLanguageIdByLanguageName(block.language.split(/\s+|:|,|(?!^)\{|\?]/, 1)[0])
				: null;
			const html = block.language === undefined ? escape(block.text) : await tokenizeToString(this._languageService, block.text, languageId);
			return { id: block.id, html: html.replace(/\n$/, '') + '\n' };
		}));
		if (request !== this._tokenizationRequest || this._currentDocument.value !== document || this._store.isDisposed) {
			return;
		}
		const colorMap = TokenizationRegistry.getColorMap();
		await input.webview.postMessage({
			type: 'releaseNotesTokenization',
			documentId: document.documentId,
			value: colorMap ? generateTokensCSSForColorMap(colorMap) : '',
			codeBlocks,
		});
	}

	private async getBase(useCurrentFile: boolean) {
		if (useCurrentFile) {
			const currentFileUri = this._codeEditorService.getActiveCodeEditor()?.getModel()?.uri;
			if (currentFileUri) {
				return dirname(currentFileUri);
			}
		}
		return URI.parse('https://code.visualstudio.com/raw');
	}

	public async show(version: string, useCurrentFile: boolean, source: ReleaseNotesSource = 'other'): Promise<boolean> {
		const context: { tryouts?: ReleaseNotesTryouts } = {};
		const telemetry = useCurrentFile ? undefined : this._instantiationService.createInstance(ReleaseNotesTelemetry, version, this._productService.quality, source, {
			now: () => performance.now(),
			getTryout: index => context.tryouts?.getTelemetryState(index),
		});
		try {
			const result = await this.showContent(version, useCurrentFile, source, telemetry, context);
			telemetry?.opened(result ? 'rendered' : 'superseded');
			if (!result) {
				telemetry?.dispose();
			}
			return result;
		} catch (error) {
			telemetry?.opened('failed');
			telemetry?.dispose();
			throw error;
		}
	}

	private async showContent(version: string, useCurrentFile: boolean, source: ReleaseNotesSource, telemetry: ReleaseNotesTelemetry | undefined, context: { tryouts?: ReleaseNotesTryouts }): Promise<boolean> {
		const request = ++this._showRequest;
		this._pendingDocument.clear();
		const releaseNotes = await this.loadReleaseNotes(version, useCurrentFile);
		if (telemetry) {
			telemetry.metadata.notesRevision = releaseNotes.revision;
			telemetry.failureStage = 'render';
		}
		const base = await this.getBase(useCurrentFile);
		// The initial render is the only time we choose between text and video.
		if (source === 'automaticUpdate' && !useCurrentFile && this.supportsHighlightsVideo && releaseNotes.text.search(highlightsVideoBlock) !== -1 && !this.hasHighlightsVideoPreference()) {
			await raceTimeout(this._experimentalSettingsService.whenInitialDefaultsApplied, 5000, () => this._logService.warn('[ReleaseNotes] Timed out waiting for experiment defaults'));
		}
		if (request !== this._showRequest || this._store.isDisposed) {
			return false;
		}
		const tryouts = this._instantiationService.createInstance(ReleaseNotesTryouts);
		context.tryouts = tryouts;
		this._pendingDocument.value = tryouts;
		const codeBlocks: IReleaseNotesCodeBlock[] = [];
		let html: string;
		try {
			html = await this.renderBody({ text: releaseNotes.text, base, mediaBaseUrl: useCurrentFile ? undefined : 'https://code.visualstudio.com/assets/updates/', isPreview: useCurrentFile }, tryouts, codeBlocks, telemetry);
		} catch (error) {
			if (this._pendingDocument.value === tryouts) {
				this._pendingDocument.clear();
			}
			throw error;
		}
		if (request !== this._showRequest || this._pendingDocument.value !== tryouts) {
			if (this._pendingDocument.value === tryouts) {
				this._pendingDocument.clear();
			}
			return false;
		}
		const title = nls.localize('releaseNotesInputName', "Release Notes: {0}", version);

		const activeEditorPane = this._editorService.activeEditorPane;
		const reuseWebview = !!this._currentReleaseNotes;
		if (this._currentReleaseNotes) {
			this._currentReleaseNotes.setWebviewTitle(title);
		} else {
			this._currentReleaseNotes = this._webviewWorkbenchService.openWebview(
				{
					title,
					options: {
						tryRestoreScrollPosition: true,
						enableFindWidget: true,
						disableServiceWorker: useCurrentFile ? false : true,
						allowFullscreen: true,
					},
					contentOptions: {
						localResourceRoots: useCurrentFile ? [base] : [],
						allowScripts: true
					},
					extension: undefined
				},
				'releaseNotes',
				title,
				Codicon.vscode,
				{ group: ACTIVE_GROUP, preserveFocus: false });

			const input = this._currentReleaseNotes;
			const disposables = new DisposableStore();
			this._webviewDisposables.value = disposables;

			const onDispose = () => {
				if (this._currentReleaseNotes === input) {
					this._telemetryDocument.value?.tracker.finish('closed');
					this._telemetryDocument.clear();
					this._showRequest++;
					this._currentReleaseNotes = undefined;
					this._codeBlocks = [];
					this._currentDocument.clear();
					this._pendingDocument.clear();
					this._webviewDisposables.clear();
				}
			};
			disposables.add(Event.once(input.webview.onDidDispose)(onDispose));
			disposables.add(Event.once(input.onWillDispose)(onDispose));

			disposables.add(input.webview.onDidClickLink(uri => this.onDidClickLink(URI.parse(uri)).catch(onUnexpectedError)));

			disposables.add(input.webview.onMessage(e => {
				if (this._currentReleaseNotes !== input || e.message?.documentId !== this._currentDocument.value?.documentId) {
					return;
				}
				if (e.message.type === 'releaseNotesReady') {
					this._telemetryDocument.value?.tracker.waitForPresentation();
					if (this._telemetryDocument.value) {
						void input.webview.postMessage({ type: 'releaseNotesTelemetryMeasure', documentId: e.message.documentId });
					}
					this.updateCheckboxWebview();
					this.updateTokenization().catch(onUnexpectedError);
				} else if (e.message.type === 'showReleaseNotes') {
					if (typeof e.message.value === 'boolean') {
						this._telemetryDocument.value?.tracker.checkbox(e.message.value);
						this._configurationService.updateValue('update.showReleaseNotes', e.message.value);
					}
				} else if (e.message.type === 'clickSetting') {
					if (this._telemetryDocument.value && !this._telemetryDocument.value.tracker.setting(e.message.value.uri, e.message.value.index)) {
						this._logService.warn('[ReleaseNotes] Rejected invalid setting engagement occurrence');
					}
					const x = input.webview.container.offsetLeft + e.message.value.x;
					const y = input.webview.container.offsetTop + e.message.value.y;
					this._simpleSettingRenderer.updateSetting(URI.parse(e.message.value.uri), x, y);
				} else if (typeof e.message.type === 'string' && e.message.type.startsWith('releaseNotesTelemetry')) {
					if (this._telemetryDocument.value && !this._telemetryDocument.value.tracker.receive(e.message)) {
						this._logService.warn('[ReleaseNotes] Rejected invalid engagement message');
					}
					this._telemetryDocument.value?.refresh();
				}
			}));

			let accessibilityHintAnnounced = false;
			const hint = disposables.add(new RunOnceScheduler(() => {
				if (!accessibilityHintAnnounced && input.webview.isFocused && this._accessibilityService.isScreenReaderOptimized()
					&& this._configurationService.getValue(AccessibilityVerbositySettingId.ReleaseNotes)) {
					const keybinding = this._keybindingService.lookupKeybinding(AccessibilityCommandId.OpenAccessibilityHelp)?.getAriaLabel();
					if (keybinding) {
						accessibilityHintAnnounced = true;
						status(nls.localize('releaseNotes.accessibilityHint', "Press {0} for release notes accessibility help.", keybinding));
					}
				}
			}, 1000));
			disposables.add(input.webview.onDidFocus(() => hint.schedule()));
			disposables.add(input.webview.onDidBlur(() => hint.cancel()));
			hint.schedule();
		}

		const input = this._currentReleaseNotes;
		this._telemetryDocument.value?.tracker.finish('replaced');
		this._telemetryDocument.clear();
		this._currentDocument.value = this._pendingDocument.clearAndLeak();
		this._codeBlocks = codeBlocks;
		if (telemetry) {
			this.attachTelemetry(input, telemetry);
			tryouts.onInteraction = (index, action, runId) => telemetry.tryout(index, action, runId);
		}
		tryouts.attach(input.webview, () => this._currentReleaseNotes === input
			&& this._editorService.activeEditor === input && getWindow(input.webview.container).document.hasFocus());
		input.webview.setHtml(html);
		if (reuseWebview) {
			this._webviewWorkbenchService.revealWebview(input, activeEditorPane ? activeEditorPane.group : this._editorGroupService.activeGroup, false);
		}
		return true;
	}

	private attachTelemetry(input: WebviewInput, telemetry: ReleaseNotesTelemetry): void {
		const store = new DisposableStore();
		store.add(telemetry);
		const scheduler = store.add(new RunOnceScheduler(() => refresh(), 250));
		let wasVisible = false;
		const refresh = () => {
			const targetWindow = getWindow(input.webview.container);
			const bounds = input.webview.container.getBoundingClientRect();
			const visible = this._editorService.visibleEditorPanes.some(pane => pane.input === input)
				&& targetWindow.document.visibilityState === 'visible' && targetWindow.document.hasFocus()
				&& bounds.width > 0 && bounds.height > 0 && bounds.bottom > 0 && bounds.right > 0
				&& bounds.top < targetWindow.innerHeight && bounds.left < targetWindow.innerWidth;
			const active = this._editorService.activeEditor === input
				&& (input.webview.isFocused || input.webview.container.contains(targetWindow.document.activeElement));
			if (visible && !wasVisible) {
				telemetry.waitForPresentation();
			}
			telemetry.setVisibility(visible, active);
			if (visible && !wasVisible) {
				void input.webview.postMessage({ type: 'releaseNotesTelemetryMeasure', documentId: this._currentDocument.value?.documentId });
			}
			wasVisible = visible;
			if (telemetry.isTracking) {
				scheduler.schedule();
			} else {
				scheduler.cancel();
			}
		};
		this._telemetryDocument.value = { tracker: telemetry, refresh, dispose: () => store.dispose() };
		store.add(this._editorService.onDidActiveEditorChange(refresh));
		store.add(this._editorService.onDidVisibleEditorsChange(refresh));
		store.add(this._hostService.onDidChangeFocus(refresh));
		store.add(this._hostService.onDidChangeActiveWindow(refresh));
		store.add(input.webview.onDidFocus(refresh));
		store.add(input.webview.onDidBlur(refresh));
		store.add(this._configurationService.onDidChangeConfiguration(refresh));
		store.add(this._lifecycleService.onWillShutdown(() => telemetry.finish('shutdown')));
		const targetWindow = getWindow(input.webview.container);
		store.add(addDisposableListener(targetWindow.document, 'visibilitychange', refresh));
		for (const type of ['keydown', 'pointerdown', 'wheel']) {
			store.add(addDisposableListener(input.webview.container, type, event => {
				if (event.isTrusted) {
					telemetry.activity();
				}
			}));
		}
		refresh();
	}

	private async loadReleaseNotes(version: string, useCurrentFile: boolean): Promise<{ text: string; revision: string }> {
		const match = /^(\d+\.\d+)\./.exec(version);
		if (!match) {
			throw new Error('not found');
		}

		const versionLabel = match[1].replace(/\./g, '_');
		const baseUrl = 'https://code.visualstudio.com/raw';
		const url = `${baseUrl}/v${versionLabel}.md`;
		const unassigned = nls.localize('unassigned', "unassigned");

		const escapeMdHtml = (text: string): string => {
			return escape(text).replace(/\\/g, '\\\\');
		};

		const patchKeybindings = (text: string): string => {
			const kb = (match: string, kb: string) => {
				const keybinding = this._keybindingService.lookupKeybinding(kb);

				if (!keybinding) {
					return kb;
				}

				return keybinding.getLabel() || kb;
			};

			const kbstyle = (match: string, kb: string) => {
				const modifierLabel = getStandaloneModifierLabel(kb, OS);
				if (modifierLabel) {
					return modifierLabel;
				}

				const keybinding = KeybindingParser.parseKeybinding(kb);

				if (!keybinding) {
					return unassigned;
				}

				const resolvedKeybindings = this._keybindingService.resolveKeybinding(keybinding);

				if (resolvedKeybindings.length === 0) {
					return unassigned;
				}

				return resolvedKeybindings[0].getLabel() || unassigned;
			};

			const kbCode = (match: string, binding: string) => {
				const resolved = kb(match, binding);
				return resolved ? `<code title="${binding}">${escapeMdHtml(resolved)}</code>` : resolved;
			};

			const kbstyleCode = (match: string, binding: string) => {
				const resolved = kbstyle(match, binding);
				return resolved ? `<code title="${binding}">${escapeMdHtml(resolved)}</code>` : resolved;
			};

			return text
				.replace(/`kb\(([a-z.\d\-]+)\)`/gi, kbCode)
				.replace(/`kbstyle\(([^\)]+)\)`/gi, kbstyleCode)
				.replace(/kb\(([a-z.\d\-]+)\)/gi, (match, binding) => escapeMarkdownSyntaxTokens(kb(match, binding)))
				.replace(/kbstyle\(([^\)]+)\)/gi, (match, binding) => escapeMarkdownSyntaxTokens(kbstyle(match, binding)));
		};

		const fetchReleaseNotes = async () => {
			let text;
			try {
				if (useCurrentFile) {
					const file = this._codeEditorService.getActiveCodeEditor()?.getModel()?.getValue();
					text = file ? file.substring(file.indexOf('#')) : undefined;
				} else {
					text = await asTextOrError(await this._requestService.request({ url, callSite: 'releaseNotesEditor.fetchReleaseNotes' }, CancellationToken.None));
				}
			} catch {
				throw new Error('Failed to fetch release notes');
			}

			if (!text || (!/^#\s/.test(text) && !useCurrentFile)) { // release notes always starts with `#` followed by whitespace, except when using the current file
				throw new Error('Invalid release notes');
			}

			const revision = useCurrentFile ? '' : encodeHex(VSBuffer.wrap(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))));
			return { text: patchKeybindings(text), revision };
		};

		// Don't cache the current file
		if (useCurrentFile) {
			return fetchReleaseNotes();
		}
		if (!this._releaseNotesCache.has(version)) {
			this._releaseNotesCache.set(version, (async () => {
				try {
					return await fetchReleaseNotes();
				} catch (err) {
					this._releaseNotesCache.delete(version);
					throw err;
				}
			})());
		}

		return this._releaseNotesCache.get(version)!;
	}

	private async onDidClickLink(uri: URI) {
		if (uri.scheme === Schemas.codeSetting) {
			// handled in receive message
		} else if (uri.scheme === Schemas.command && uri.path === RUN_ONBOARDING_TRYOUT_COMMAND_ID) {
			await this._currentDocument.value?.openLink(uri);
		} else {
			const updated = await this.addGAParameters(uri, 'ReleaseNotes');
			await this._openerService.open(updated, { allowCommands: ['workbench.action.openSettings', 'summarize.release.notes', RUN_ONBOARDING_TRYOUT_COMMAND_ID] });
		}
	}

	private async addGAParameters(uri: URI, origin: string, experiment = '1'): Promise<URI> {
		if (supportsTelemetry(this._productService, this._environmentService) && getTelemetryLevel(this._configurationService) === TelemetryLevel.USAGE) {
			if (uri.scheme === 'https' && uri.authority === 'code.visualstudio.com') {
				return uri.with({ query: `${uri.query ? uri.query + '&' : ''}utm_source=VsCode&utm_medium=${encodeURIComponent(origin)}&utm_content=${encodeURIComponent(experiment)}` });
			}
		}
		return uri;
	}

	private get supportsHighlightsVideo(): boolean {
		return !isWeb && !this._environmentService.isSessionsWindow;
	}

	private hasHighlightsVideoPreference(): boolean {
		const preference = this._configurationService.inspect<boolean>(highlightsVideoSetting);
		return isConfigured(preference) || preference.policyValue !== undefined || preference.memoryValue !== undefined;
	}

	private async renderBody(fileContent: { text: string; base: URI; mediaBaseUrl?: string; isPreview: boolean }, tryouts: ReleaseNotesTryouts, codeBlocks: IReleaseNotesCodeBlock[], telemetry?: ReleaseNotesTelemetry) {
		const nonce = generateUuid();

		const processedContent = await renderReleaseNotesMarkdown(fileContent.text, this._extensionService, this._languageService, this._simpleSettingRenderer, this._productService.quality, tryouts, codeBlocks, telemetry, fileContent.mediaBaseUrl, {
			enabled: this.supportsHighlightsVideo && this._configurationService.getValue<boolean>(highlightsVideoSetting) === true,
			onDidResolve: available => {
				if (available && this.supportsHighlightsVideo && !fileContent.isPreview && !this.hasHighlightsVideoPreference()) {
					logSettingExperimentTrigger(this._telemetryService, highlightsVideoSetting);
				}
			},
			onInvalid: () => this._logService.warn('[ReleaseNotes] Invalid highlights video candidate'),
		});

		const colorMap = TokenizationRegistry.getColorMap();
		const css = colorMap ? generateTokensCSSForColorMap(colorMap) : '';
		const showReleaseNotes = Boolean(this._configurationService.getValue<boolean>('update.showReleaseNotes'));

		return `<!DOCTYPE html>
		<html>
			<head>
				<base href="${asWebviewUri(fileContent.base).toString(true)}/" >
				${telemetry ? `<meta name="release-notes-revision" content="${telemetry.metadata.notesRevision}"><meta name="release-notes-version" content="${telemetry.metadata.notesVersion}"><meta name="release-notes-variant" content="${telemetry.metadata.contentVariant}">` : ''}
				<meta http-equiv="Content-type" content="text/html;charset=UTF-8">
				<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src https: data:; media-src https:; style-src 'nonce-${nonce}' https://code.visualstudio.com; script-src 'nonce-${nonce}';">
				<style nonce="${nonce}">
					${DEFAULT_MARKDOWN_STYLES}

					.release-notes-tryout-link:focus-visible,
					.release-notes-tryout-setup:focus-visible {
						outline: var(--vscode-strokeThickness) solid var(--vscode-focusBorder);
						outline-offset: calc(-1 * var(--vscode-strokeThickness));
					}

					.release-notes-tryout-link[aria-disabled="true"],
					.release-notes-tryout-message {
						color: var(--vscode-descriptionForeground);
					}

					.release-notes-tryout-message,
					.release-notes-tryout-setup {
						margin-inline-start: var(--vscode-spacing-size40);
					}

					.release-notes-tryout-setup {
						border: 0;
						padding: 0;
						background: none;
						color: var(--vscode-textLink-foreground);
						font: inherit;
						text-decoration: underline;
						cursor: pointer;
					}

					.release-notes-tryout-setup:hover {
						color: var(--vscode-textLink-activeForeground);
					}

					/* Keybindings: Electron on macOS rarely shows title tooltips over text (electron/electron#49843), so cover the text. */
					code[title] {
						position: relative;
					}

					code[title]::after {
						content: '';
						position: absolute;
						inset: 0;
					}

					/* codesetting */

					code:has(.codesetting) {
						background-color: var(--vscode-textPreformat-background);
						color: var(--vscode-textPreformat-foreground);
						padding-left: 1px;
						margin-right: 3px;
						padding-right: 0px;
					}

					code:has(.codesetting):focus {
						border: 1px solid var(--vscode-button-border, transparent);
					}

					.codesetting {
						color: var(--vscode-textPreformat-foreground);
						padding: 0px 1px 1px 0px;
						font-size: 0px;
						overflow: hidden;
						text-overflow: ellipsis;
						outline-offset: 2px !important;
						box-sizing: border-box;
						text-align: center;
						cursor: pointer;
						display: inline;
						margin-right: 3px;
					}
					.codesetting svg {
						font-size: 12px;
						text-align: center;
						cursor: pointer;
						border: 1px solid var(--vscode-button-secondaryBorder, transparent);
						outline: 1px solid transparent;
						line-height: 9px;
						margin-bottom: -5px;
						padding-left: 0px;
						padding-top: 2px;
						padding-bottom: 2px;
						padding-right: 2px;
						display: inline-block;
						text-decoration: none;
						text-rendering: auto;
						text-transform: none;
						-webkit-font-smoothing: antialiased;
						-moz-osx-font-smoothing: grayscale;
						user-select: none;
						-webkit-user-select: none;
					}
					.codesetting .setting-name {
						font-size: 13px;
						padding-left: 2px;
						padding-right: 3px;
						padding-top: 1px;
						padding-bottom: 1px;
						margin-top: -3px;
					}
					.codesetting:hover {
						color: var(--vscode-textPreformat-foreground) !important;
						text-decoration: none !important;
					}
					code:has(.codesetting):hover {
						filter: brightness(140%);
						text-decoration: none !important;
					}
					.codesetting:focus {
						outline: 0 !important;
						text-decoration: none !important;
						color: var(--vscode-button-hoverForeground) !important;
					}
					.codesetting .separator {
						width: 1px;
						height: 14px;
						margin-bottom: -3px;
						display: inline-block;
						background-color: var(--vscode-editor-background);
						font-size: 12px;
						margin-right: 4px;
					}

					header { display: flex; align-items: center; padding-top: 1em; }

					/* Release notes enhancements from vscode-docs */
					html {
						font-size: 10px;
						height: 100%;
						overscroll-behavior: none;
					}

					body {
						margin: 0 auto;
						max-width: 980px;
						height: auto;
						overflow-y: auto;
						overscroll-behavior: none;
					}

					/* Scroll to top button */
					#scroll-to-top {
						position: fixed;
						width: 40px;
						height: 40px;
						right: 25px;
						bottom: 25px;
						background-color: var(--vscode-button-background, #444);
						border-color: var(--vscode-button-border);
						border-radius: 50%;
						cursor: pointer;
						box-shadow: 1px 1px 1px rgba(0,0,0,.25);
						outline: none;
						display: flex;
						justify-content: center;
						align-items: center;
					}

					#scroll-to-top:hover {
						background-color: var(--vscode-button-hoverBackground);
						box-shadow: 2px 2px 2px rgba(0,0,0,.25);
					}

					body.vscode-high-contrast #scroll-to-top {
						border-width: 2px;
						border-style: solid;
						box-shadow: none;
					}

					#scroll-to-top span.icon::before {
						content: "";
						display: block;
						background: var(--vscode-button-foreground);
						/* Chevron up icon */
						-webkit-mask-image: url('data:image/svg+xml;base64,PD94bWwgdmVyc2lvbj0iMS4wIiBlbmNvZGluZz0idXRmLTgiPz4KPCEtLSBHZW5lcmF0b3I6IEFkb2JlIElsbHVzdHJhdG9yIDE5LjIuMCwgU1ZHIEV4cG9ydCBQbHVnLUluIC4gU1ZHIFZlcnNpb246IDYuMDAgQnVpbGQgMCkgIC0tPgo8c3ZnIHZlcnNpb249IjEuMSIgaWQ9IkxheWVyXzEiIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyIgeG1sbnM6eGxpbms9Imh0dHA6Ly93d3cudzMub3JnLzE5OTkveGxpbmsiIHg9IjBweCIgeT0iMHB4IgoJIHZpZXdCb3g9IjAgMCAxNiAxNiIgc3R5bGU9ImVuYWJsZS1iYWNrZ3JvdW5kOm5ldyAwIDAgMTYgMTY7IiB4bWw6c3BhY2U9InByZXNlcnZlIj4KPHN0eWxlIHR5cGU9InRleHQvY3NzIj4KCS5zdDB7ZmlsbDojRkZGRkZGO30KCS5zdDF7ZmlsbDpub25lO30KPC9zdHlsZT4KPHRpdGxlPnVwY2hldnJvbjwvdGl0bGU+CjxwYXRoIGNsYXNzPSJzdDAiIGQ9Ik04LDUuMWwtNy4zLDcuM0wwLDExLjZsOC04bDgsOGwtMC43LDAuN0w4LDUuMXoiLz4KPHJlY3QgY2xhc3M9InN0MSIgd2lkdGg9IjE2IiBoZWlnaHQ9IjE2Ii8+Cjwvc3ZnPgo=');
						mask-image: url('data:image/svg+xml;base64,PD94bWwgdmVyc2lvbj0iMS4wIiBlbmNvZGluZz0idXRmLTgiPz4KPCEtLSBHZW5lcmF0b3I6IEFkb2JlIElsbHVzdHJhdG9yIDE5LjIuMCwgU1ZHIEV4cG9ydCBQbHVnLUluIC4gU1ZHIFZlcnNpb246IDYuMDAgQnVpbGQgMCkgIC0tPgo8c3ZnIHZlcnNpb249IjEuMSIgaWQ9IkxheWVyXzEiIHhtbG5zPSJodHRwOi8vd3d3LnczLm9yZy8yMDAwL3N2ZyIgeG1sbnM6eGxpbms9Imh0dHA6Ly93d3cudzMub3JnLzE5OTkveGxpbmsiIHg9IjBweCIgeT0iMHB4IgoJIHZpZXdCb3g9IjAgMCAxNiAxNiIgc3R5bGU9ImVuYWJsZS1iYWNrZ3JvdW5kOm5ldyAwIDAgMTYgMTY7IiB4bWw6c3BhY2U9InByZXNlcnZlIj4KPHN0eWxlIHR5cGU9InRleHQvY3NzIj4KCS5zdDB7ZmlsbDojRkZGRkZGO30KCS5zdDF7ZmlsbDpub25lO30KPC9zdHlsZT4KPHRpdGxlPnVwY2hldnJvbjwvdGl0bGU+CjxwYXRoIGNsYXNzPSJzdDAiIGQ9Ik04LDUuMWwtNy4zLDcuM0wwLDExLjZsOC04bDgsOGwtMC43LDAuN0w4LDUuMXoiLz4KPHJlY3QgY2xhc3M9InN0MSIgd2lkdGg9IjE2IiBoZWlnaHQ9IjE2Ii8+Cjwvc3ZnPgo=');
						width: 16px;
						height: 16px;
					}

					/* Header styling */
					h2 {
						font-size: var(--vscode-fontSize-heading2);
						font-weight: var(--vscode-fontWeight-semiBold);
						margin-top: var(--vscode-spacing-size240);
						scroll-margin-top: 1.2em;
					}

					h2:not(:first-of-type) {
						border-top: var(--vscode-strokeThickness) solid var(--vscode-contrastBorder, var(--vscode-textSeparator-foreground));
						padding-top: var(--vscode-spacing-size240);
						margin-top: var(--vscode-spacing-size400);
						scroll-margin-top: 1em;
					}

					h3 {
						font-size: var(--vscode-fontSize-heading3);
						font-weight: var(--vscode-fontWeight-semiBold);
						margin-top: var(--vscode-spacing-size320);
						scroll-margin-top: 1em;
					}

					h2 + h3 {
						margin-top: 0;
					}

					/* Release highlights */
					.release-notes-highlights,
					.highlights-table {
						box-sizing: border-box;
						background-color: var(--vscode-editorWidget-background);
						border: var(--vscode-strokeThickness) solid var(--vscode-contrastBorder, var(--vscode-textBlockQuote-border));
						border-radius: var(--vscode-cornerRadius-medium);
						margin-block: var(--vscode-spacing-size240);
					}

					.release-notes-highlights {
						padding: var(--vscode-spacing-size160) var(--vscode-spacing-size200);
					}

					.release-notes-highlights > :first-child {
						margin-top: 0;
					}

					.release-notes-highlights > :last-child {
						margin-bottom: 0;
					}

					.release-highlights-layout {
						container: release-highlights / inline-size;
						display: grid;
						grid-template-columns: repeat(auto-fit, minmax(min(100%, 320px), 1fr));
						gap: var(--vscode-spacing-size240);
						align-items: start;
					}

					.release-highlights-layout > * {
						min-width: 0;
					}

					.release-highlights-intro > :first-child,
					.release-highlights-text > :first-child,
					.release-highlights-text > :first-child > li:first-child > :first-child,
					.release-highlights-body > :first-child {
						margin-top: 0;
					}

					.release-highlights-intro > :last-child,
					.release-highlights-text > :last-child,
					.release-highlights-text > :last-child > li:last-child > :last-child,
					.release-highlights-body > :last-child {
						margin-bottom: 0;
					}

					.release-highlights-intro + .release-highlights-layout {
						margin-top: var(--vscode-spacing-size160);
					}

					.release-highlights-text > ul,
					.release-highlights-text > ol {
						padding-inline-start: var(--vscode-spacing-size200);
					}

					.release-highlights-body {
						margin-top: var(--vscode-spacing-size240);
					}

					.release-highlights-video {
						position: relative;
						display: grid;
						gap: var(--vscode-spacing-size100);
						margin: 0;
					}

					.release-highlights-video-caption {
						position: absolute;
						width: 1px;
						height: 1px;
						overflow: hidden;
						clip-path: inset(50%);
						white-space: nowrap;
					}

					.release-highlights-video video:focus-visible {
						outline: var(--vscode-strokeThickness) solid var(--vscode-focusBorder);
						outline-offset: calc(-1 * var(--vscode-strokeThickness));
					}

					.release-highlights-video video {
						display: block;
						width: 100%;
						height: auto;
						aspect-ratio: 16 / 9;
						object-fit: contain;
						border-radius: var(--vscode-cornerRadius-small);
						margin: 0;
						cursor: pointer;
					}

					.release-highlights-video > p {
						color: var(--vscode-descriptionForeground);
						font-size: var(--vscode-fontSize-label1);
						margin: 0;
						overflow-wrap: anywhere;
					}

					@container release-highlights (min-width: 664px) {
						.release-highlights-layout > .release-highlights-video {
							align-self: stretch;
							align-content: start;
							/* Reserve a usable 280px-wide player without letting it size the text row. */
							grid-template-rows: minmax(calc(280px * 9 / 16), 1fr);
						}

						.release-highlights-player {
							container-type: size;
						}

						.release-highlights-player > video {
							width: min(100%, calc(100cqh * 16 / 9));
							margin-left: auto;
						}
					}

					@media print {
						.release-highlights-layout {
							display: block;
						}

						.release-highlights-video {
							display: none;
						}
					}

					.highlights-table {
						width: 100%;
						table-layout: fixed;
						border-collapse: separate;
						border-spacing: 0;
					}

					.highlights-table th,
					.highlights-table td {
						padding: var(--vscode-spacing-size120) var(--vscode-spacing-size160);
						overflow-wrap: anywhere;
					}

					.highlights-table th {
						vertical-align: top;
						border: none;
						padding-top: var(--vscode-spacing-size160);
						padding-bottom: var(--vscode-spacing-size40);
						font-weight: var(--vscode-fontWeight-semiBold);
					}

					.highlights-table td {
						vertical-align: top;
						border: none;
					}

					.highlights-table tr:nth-child(2) td {
						padding-bottom: var(--vscode-spacing-size160);
					}

					pre {
						box-sizing: border-box;
						max-width: 100%;
						background-color: var(--vscode-textCodeBlock-background);
						border: var(--vscode-strokeThickness) solid var(--vscode-contrastBorder, var(--vscode-textSeparator-foreground));
						border-radius: var(--vscode-cornerRadius-medium);
						padding: var(--vscode-spacing-size160);
						margin-block: var(--vscode-spacing-size160);
					}

					/* Main content layout */
					.toc-nav-layout {
						display: flex;
						align-items: flex-start;
					}

					/* TOC Navigation */
					#toc-nav {
						position: sticky;
						top: 20px;
						width: 10vw;
						min-width: 120px;
						margin-right: 32px;
						margin-top: 2em;
					}

					#toc-nav > div {
						font-weight: bold;
						font-size: 1em;
						margin-bottom: 1em;
						text-transform: uppercase;
					}

					#toc-nav ul {
						list-style: none;
						padding: 0;
						margin: 0;
					}

					#toc-nav ul li {
						margin-bottom: 0.5em;
					}

					#toc-nav a {
						color: var(--vscode-editor-foreground, #ccc);
						text-decoration: none !important;
						transition: background-color 0.2s, color 0.2s;
						padding: 4px 6px;
						border-inline-start: 2px solid transparent;
						margin: -4px -6px;
						border-radius: 4px;
						display: block;
						outline: none;
					}

					#toc-nav a:hover {
						background-color: var(--vscode-button-secondaryHoverBackground, #1177bb);
						color: var(--vscode-button-secondaryForeground, #ffffff);
						cursor: pointer;
						text-decoration: none !important;
					}

					#toc-nav a[aria-current="location"] {
						color: var(--vscode-textLink-foreground);
						background-color: var(--vscode-list-inactiveSelectionBackground);
						border-inline-start-color: var(--vscode-contrastActiveBorder, var(--vscode-textLink-foreground));
						font-weight: var(--vscode-fontWeight-semiBold);
					}

					/* Main content area */
					.notes-main {
						flex: 1;
						min-width: 0;
					}

					/* Responsive breakpoint - Hide TOC on smaller screens */
					@media (max-width: 576px) {
						#toc-nav {
							display: none;
						}

						.toc-nav-layout {
							flex-direction: column;
						}

						.notes-main {
							align-self: stretch;
							margin-left: 0;
						}
					}

				</style>
				<style id="release-notes-tokenization" nonce="${nonce}">${css}</style>
			</head>
			<body>
				${processedContent}
				<script nonce="${nonce}">
					const vscode = acquireVsCodeApi();
					const documentId = ${JSON.stringify(tryouts.documentId)};
					const container = document.createElement('p');
					container.style.display = 'flex';
					container.style.alignItems = 'center';

					const input = document.createElement('input');
					input.type = 'checkbox';
					input.id = 'showReleaseNotes';
					input.checked = ${showReleaseNotes};
					container.appendChild(input);

					const label = document.createElement('label');
					label.htmlFor = 'showReleaseNotes';
					label.textContent = ${JSON.stringify(nls.localize('showOnUpdate', "Show release notes after an update")).replace(/</g, '\\u003c')};
					container.appendChild(label);

					const beforeElement = document.querySelector("body > h1")?.nextElementSibling;
					if (beforeElement) {
						document.body.insertBefore(container, beforeElement);
					} else {
						document.body.appendChild(container);
					}

					window.addEventListener('message', event => {
						if (event.data.documentId !== documentId) {
							return;
						}
						if (event.data.type === 'showReleaseNotes') {
							input.checked = event.data.value;
						} else if (event.data.type === 'releaseNotesTokenization') {
							(${applyReleaseNotesTokenization.toString()})(document, event.data);
						}
					});

					window.addEventListener('click', event => {
						const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
						const href = link?.href;
						if (href && (href.startsWith('${Schemas.codeSetting}'))) {
							const occurrence = link.closest('[data-release-notes-link-index]');
							vscode.postMessage({ type: 'clickSetting', documentId, value: { uri: href, index: occurrence ? Number(occurrence.dataset.releaseNotesLinkIndex) : undefined, x: event.clientX, y: event.clientY }});
						}
					});

					window.addEventListener('keypress', event => {
						if (event.keyCode === 13) {
							if (event.target.children.length > 0 && event.target.children[0].href) {
								const clientRect = event.target.getBoundingClientRect();
								const occurrence = event.target.closest('[data-release-notes-link-index]');
								vscode.postMessage({ type: 'clickSetting', documentId, value: { uri: event.target.children[0].href, index: occurrence ? Number(occurrence.dataset.releaseNotesLinkIndex) : undefined, x: clientRect.right , y: clientRect.bottom }});
							}
						}
					});

					input.addEventListener('change', event => {
						vscode.postMessage({ type: 'showReleaseNotes', documentId, value: input.checked }, '*');
					});
					${telemetry ? `(${initializeReleaseNotesTelemetry.toString()})(document, window, documentId, ${JSON.stringify(telemetry.manifest.regions)}, vscode, ${JSON.stringify(telemetry.manifest.tryouts.map(tryout => tryout.index))}, ${!!telemetry.manifest.highlightsVideo});` : ''}
					vscode.postMessage({ type: 'releaseNotesReady', documentId });
					(${initializeReleaseNotesNavigation.toString()})(document, window);
					(${initializeReleaseNotesHighlightsVideo.toString()})(document, window);
				</script>
				<script nonce="${nonce}">
					${tryouts.getScript()}
				</script>
			</body>
		</html>`;
	}

	private onDidChangeConfiguration(e: IConfigurationChangeEvent): void {
		if (e.affectsConfiguration('update.showReleaseNotes')) {
			this.updateCheckboxWebview();
		}
	}

	private onDidChangeActiveWebviewEditor(input: WebviewInput | undefined): void {
		if (input && input === this._currentReleaseNotes) {
			this.updateCheckboxWebview();
		}
	}

	private updateCheckboxWebview() {
		if (this._currentReleaseNotes) {
			this._currentReleaseNotes.webview.postMessage({
				type: 'showReleaseNotes',
				documentId: this._currentDocument.value?.documentId,
				value: this._configurationService.getValue<boolean>('update.showReleaseNotes')
			});
		}
	}
}

const standaloneModifiers: ReadonlyMap<string, keyof Modifiers> = new Map([
	['ctrl', 'ctrlKey'],
	['shift', 'shiftKey'],
	['alt', 'altKey'],
	['meta', 'metaKey'],
	['win', 'metaKey'],
	['cmd', 'metaKey'],
]);

/**
 * Labels a modifier written on its own, such as `kbstyle(Cmd)`, like the modifiers of a keybinding on the given OS.
 * {@link KeybindingParser} reads these names as modifiers only before a key. On their own, they resolve to the
 * key's name, such as `Ctrl` instead of the macOS Control symbol, or to nothing for `cmd` and `win`.
 */
export function getStandaloneModifierLabel(binding: string, os: OperatingSystem): string | undefined {
	const modifier = standaloneModifiers.get(binding.trim().toLowerCase());
	return modifier && UILabelProvider.modifierLabels[os][modifier];
}

/**
 * Processes conditional blocks in the release notes markdown.
 *
 * Conditional blocks use a single HTML comment with the format:
 * ```
 * <!-- %IF CONDITION %
 * Content only visible when CONDITION is active.
 * %ENDIF % -->
 * ```
 *
 * Supported conditions:
 * - `IN_PRODUCT` - Content shown in VS Code (both Stable and Insiders)
 * - `WEB` - Content shown on the website only
 * - `STABLE` - Content shown in VS Code Stable only
 * - `INSIDERS` - Content shown in VS Code Insiders only
 * - `TRYOUTS` - Content shown only when the local Try This renderer is provided
 * - `HIGHLIGHTS_VIDEO` - An available highlights video enabled by the local preference
 *
 * On the website, the entire block is a single HTML comment, so the
 * content is hidden by default. The website renderer would activate
 * `WEB` blocks by stripping the comment markers.
 */
export function processConditionalBlocks(text: string, activeConditions: ReadonlySet<string>): string {
	return text.replace(
		/<!--\s*%IF\s+(\w+)\s*%([\s\S]*?)%ENDIF\s*%\s*-->/gi,
		(_match, condition: string, content: string) => {
			if (activeConditions.has(condition.toUpperCase())) {
				// Strip comment markers, reveal content
				return content;
			}
			// Remove the entire block
			return '';
		}
	);
}

/** Renders release notes, optionally resolving images/ media paths against mediaBaseUrl without changing links. */
export async function renderReleaseNotesMarkdown(
	text: string,
	extensionService: IExtensionService,
	languageService: ILanguageService,
	simpleSettingRenderer: SimpleSettingRenderer,
	quality?: string,
	tryouts?: ReleaseNotesTryouts,
	codeBlocks?: IReleaseNotesCodeBlock[],
	telemetry?: ReleaseNotesTelemetry,
	mediaBaseUrl?: string,
	highlightsVideo?: IHighlightsVideoOptions,
): Promise<TrustedHTML> {
	// Remove HTML comment markers around table of contents navigation
	text = text
		.toString()
		.replace(/<!--\s*TOC\s*/gi, '')
		.replace(/\s*Navigation End\s*-->/gi, '');

	let videoAvailable = false;
	/* eslint-disable eslint-js/no-restricted-syntax -- Inspect only authored release-note HTML in an inert document. */
	text = text.replace(highlightsVideoBlock, (_match, block: string) => {
		if (!block.trim()) {
			return '';
		}
		// A document without a browsing context keeps media inert while checking both arms.
		const candidate = mainWindow.document.implementation.createHTMLDocument().body;
		safeSetInnerHtml(candidate, block, {
			allowedTags: { override: ['details', 'summary', 'video', 'source', 'track', 'p', 'a'] },
			allowedAttributes: { override: ['class', 'open', 'src', 'poster', 'title', 'aria-label', 'controls', 'preload', 'playsinline', 'crossorigin', 'kind', 'srclang', 'label', 'default', 'href'] },
			allowedLinkProtocols: { override: [Schemas.https] },
			allowedMediaProtocols: { override: [Schemas.https] },
			allowRelativeMediaPaths: true,
		});
		if (!candidate.children.length && !candidate.textContent?.trim()) {
			return '';
		}
		const video = candidate.querySelector('video');
		const validMedia = (value: string | null | undefined) => !!value && !/[<>]/.test(value) && /^(?:https:\/\/|(?:\.\/)?images\/)/.test(value);
		if (videoAvailable || !video || !validMedia(video.getAttribute('src') ?? video.querySelector('source')?.getAttribute('src'))) {
			highlightsVideo?.onInvalid?.();
			return '';
		}
		videoAvailable = true;
		const authored = video.closest('details') ?? candidate;
		const summary = authored.querySelector(':scope > summary');
		const caption = candidate.ownerDocument.createElement('figcaption');
		caption.className = 'release-highlights-video-caption';
		if (summary?.textContent?.trim()) {
			caption.append(...Array.from(summary.childNodes));
		} else {
			caption.textContent = nls.localize('releaseNotes.highlightsVideoSummary', "Watch release highlights");
		}
		summary?.remove();
		const media = candidate.ownerDocument.createElement('figure');
		media.className = 'release-highlights-video';
		media.append(caption, ...Array.from(authored.childNodes).filter(node => node.nodeType !== node.TEXT_NODE || !!node.textContent?.trim()));
		const player = candidate.ownerDocument.createElement('div');
		player.className = 'release-highlights-player';
		video.replaceWith(player);
		player.append(video);
		if (!video.getAttribute('title')?.trim() && !video.getAttribute('aria-label')?.trim()) {
			video.setAttribute('aria-label', nls.localize('releaseNotes.highlightsVideoLabel', "Release highlights video"));
		}
		video.setAttribute('controls', '');
		video.setAttribute('preload', 'none');
		video.setAttribute('playsinline', '');
		highlightsVideo?.onDidResolve?.(true);
		return highlightsVideo?.enabled ? `\n\n${media.outerHTML}\n\n` : '';
	});
	/* eslint-enable eslint-js/no-restricted-syntax */
	if (!videoAvailable) {
		highlightsVideo?.onDidResolve?.(false);
	}
	if (telemetry) {
		telemetry.metadata.highlightsVideoVariant = videoAvailable ? highlightsVideo?.enabled ? 'video' : 'text' : 'unavailable';
	}

	// Process conditional blocks based on active conditions
	const activeConditions = new Set<string>(['IN_PRODUCT']);
	if (quality === 'stable') {
		activeConditions.add('STABLE');
	} else if (quality === 'insider') {
		activeConditions.add('INSIDERS');
	}
	if (tryouts) {
		activeConditions.add('TRYOUTS');
	}
	text = processConditionalBlocks(text, activeConditions);
	text = text.replace(
		/<!--\s*RELEASE_HIGHLIGHTS_START\s*-->([\s\S]*?)<!--\s*RELEASE_HIGHLIGHTS_END\s*-->/g,
		(_match, highlights: string) => `<div class="release-notes-highlights">\n\n${highlights.trim()}\n\n</div>\n\n`,
	);

	const sanitizerConfig = {
		allowRelativeMediaPaths: true,
		allowedLinkProtocols: {
			override: [Schemas.http, Schemas.https, Schemas.command, Schemas.codeSetting]
		},
		allowedTags: { augment: ['nav', 'svg', 'path', 'track'] },
		allowedAttributes: { augment: ['aria-role', 'viewBox', 'fill', 'xmlns', 'd', 'open', 'preload', 'crossorigin', 'kind', 'srclang', 'label', 'default', 'aria-label'] }
	};
	const codeBlockIds = new WeakMap<marked.Token, string>();
	const tryoutCodeSpans = new WeakSet<marked.Tokens.Codespan>();
	const renderCodeSpan = simpleSettingRenderer.getCodeSpanRenderer();
	const renderer = new marked.Renderer();
	const content = await renderMarkdownDocument(text, extensionService, languageService, {
		sanitizerConfig,
		markedExtensions: [{
			tokenizer: {
				codespan(source) {
					const token = marked.Tokenizer.prototype.codespan.call(this, source);
					if (token && !this.lexer.state.inLink && !this.lexer.state.inRawBlock) {
						tryoutCodeSpans.add(token);
					}
					return token;
				},
			},
			walkTokens: token => {
				if (codeBlocks && token.type === 'code') {
					const id = `release-notes-code-${generateUuid()}`;
					codeBlockIds.set(token, id);
					codeBlocks.push({ id, text: token.text, language: token.lang });
				}
			},
			renderer: {
				html: simpleSettingRenderer.getHtmlRenderer(),
				codespan: token => (tryoutCodeSpans.has(token) ? tryouts?.renderCodeSpan(token.text) : undefined) ?? renderCodeSpan(token),
				code: token => codeBlocks ? renderer.code(token).replace('<code', `<code id="${codeBlockIds.get(token)}"`) : false,
			}
		}]
	});
	const hasHighlightsVideo = videoAvailable && highlightsVideo?.enabled === true;
	if (!hasHighlightsVideo && !mediaBaseUrl && !telemetry && (!tryouts || !tryouts.needsRender(content))) {
		return content;
	}
	const tryoutSanitizerConfig = {
		...sanitizerConfig,
		allowedTags: { override: allowedMarkdownHtmlTags, augment: [...sanitizerConfig.allowedTags.augment, 'button'] },
		allowedAttributes: {
			override: [...allowedMarkdownHtmlAttributes, 'name', 'id', 'class', 'role', 'tabindex', 'placeholder'],
			augment: [...sanitizerConfig.allowedAttributes.augment, 'type', 'hidden', 'aria-label', 'aria-disabled', 'data-release-notes-tryout-id', 'data-release-notes-tryout-index', 'data-release-notes-content-index', 'data-release-notes-link-index'],
		},
	};
	const container = $('div');
	safeSetInnerHtml(container, content.toString(), tryoutSanitizerConfig);
	if (hasHighlightsVideo) {
		layoutReleaseHighlights(container);
	}
	if (mediaBaseUrl) {
		// eslint-disable-next-line eslint-js/no-restricted-syntax -- These media elements are authored in the release note Markdown.
		for (const element of container.querySelectorAll('img, video, source, track')) {
			for (const attribute of ['src', 'poster']) {
				const value = element.getAttribute(attribute);
				if (value) {
					element.setAttribute(attribute, value.replace(/^(?:\.\/)?images\//, mediaBaseUrl));
				}
			}
		}
	}
	tryouts?.render(container);
	if (telemetry) {
		telemetry.manifest = indexReleaseNotesContent(container);
	}
	return sanitizeHtml(container.innerHTML, tryoutSanitizerConfig);
}

/* eslint-disable eslint-js/no-restricted-syntax -- Inspect only sanitized release-note HTML. */
function layoutReleaseHighlights(container: HTMLElement): void {
	for (const highlights of container.querySelectorAll<HTMLElement>('.release-notes-highlights')) {
		const media = highlights.querySelector(':scope > .release-highlights-video');
		if (!media) {
			continue;
		}
		const list = highlights.querySelector(':scope > ul, :scope > ol');
		if (!list) {
			const heading = highlights.querySelector(':scope > h2');
			if (!heading) {
				continue;
			}
			const introduction = $('div.release-highlights-text');
			let node = heading.nextSibling;
			introduction.append(heading);
			while (node && (node.nodeType !== node.ELEMENT_NODE || node.nodeName === 'P')) {
				const next = node.nextSibling;
				introduction.append(node);
				node = next;
			}
			const layout = $('div.release-highlights-layout');
			layout.append(introduction, media);
			const body = $('div.release-highlights-body');
			body.append(...Array.from(highlights.childNodes));
			highlights.append(layout);
			if (body.children.length || body.textContent?.trim()) {
				highlights.append(body);
			}
			continue;
		}

		const introduction = $('div.release-highlights-intro');
		let node = highlights.firstChild;
		while (node && node !== list) {
			const next = node.nextSibling;
			if (node !== media) {
				introduction.append(node);
			}
			node = next;
		}
		const listColumn = $('div.release-highlights-text');
		listColumn.append(list);
		const layout = $('div.release-highlights-layout');
		layout.append(listColumn, media);
		const body = $('div.release-highlights-body');
		body.append(...Array.from(highlights.childNodes));
		if (introduction.children.length || introduction.textContent?.trim()) {
			highlights.append(introduction);
		}
		highlights.append(layout);
		if (body.children.length || body.textContent?.trim()) {
			highlights.append(body);
		}
	}
}
/* eslint-enable eslint-js/no-restricted-syntax */

/* eslint-disable eslint-js/no-restricted-syntax -- These serialized functions access IDs owned by the isolated release notes webview. */
export function initializeReleaseNotesNavigation(targetDocument: Document, targetWindow: Window & typeof globalThis): () => void {
	const navigation = targetDocument.getElementById('toc-nav');
	if (!navigation) {
		return () => { };
	}

	const sections: { link: HTMLAnchorElement; target: HTMLElement }[] = [];
	for (const link of navigation.querySelectorAll<HTMLAnchorElement>('a[href^="#"]')) {
		link.removeAttribute('aria-current');
		const fragment = link.getAttribute('href')!.slice(1);
		let id: string;
		try {
			id = decodeURIComponent(fragment);
		} catch (error) {
			targetWindow.console.warn('Invalid release notes section fragment', fragment, error);
			continue;
		}
		const target = targetDocument.getElementById(id);
		if (target && !sections.some(section => section.target === target)) {
			sections.push({ link, target });
		}
	}
	sections.sort((a, b) => a.target.compareDocumentPosition(b.target) & targetWindow.Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
	if (!sections.length) {
		return () => { };
	}

	// Includes the scroll margin left above headings by native anchor navigation.
	const headingActivationOffset = 32;
	// scrollTop can be fractional while the other scroll dimensions are rounded.
	const bottomScrollTolerance = 1;
	let current: HTMLAnchorElement | undefined;
	let frame: number | undefined;
	const update = () => {
		frame = undefined;
		let next: HTMLAnchorElement | undefined;
		const scrollingElement = targetDocument.scrollingElement;
		if (scrollingElement && scrollingElement.scrollTop > 0 && scrollingElement.scrollTop + scrollingElement.clientHeight >= scrollingElement.scrollHeight - bottomScrollTolerance) {
			next = sections[sections.length - 1].link;
		} else {
			// Search live positions so content resizing cannot leave cached offsets stale.
			let start = 0;
			let end = sections.length;
			while (start < end) {
				const index = Math.floor((start + end) / 2);
				if (sections[index].target.getBoundingClientRect().top > headingActivationOffset) {
					end = index;
				} else {
					start = index + 1;
				}
			}
			next = sections[start - 1]?.link;
		}
		if (next !== current) {
			current?.removeAttribute('aria-current');
			next?.setAttribute('aria-current', 'location');
			current = next;
		}
	};
	const scheduleUpdate = () => {
		frame ??= targetWindow.requestAnimationFrame(update);
	};
	const observer = new targetWindow.ResizeObserver(scheduleUpdate);
	observer.observe(targetDocument.body);
	const content = targetDocument.querySelector('.notes-main');
	if (content) {
		observer.observe(content);
	}
	targetWindow.addEventListener('scroll', scheduleUpdate, { passive: true });
	targetWindow.addEventListener('resize', scheduleUpdate);
	targetWindow.addEventListener('hashchange', scheduleUpdate);
	targetWindow.addEventListener('pageshow', scheduleUpdate);
	const dispose = () => {
		targetWindow.removeEventListener('scroll', scheduleUpdate);
		targetWindow.removeEventListener('resize', scheduleUpdate);
		targetWindow.removeEventListener('hashchange', scheduleUpdate);
		targetWindow.removeEventListener('pageshow', scheduleUpdate);
		targetWindow.removeEventListener('pagehide', dispose);
		observer.disconnect();
		if (frame !== undefined) {
			targetWindow.cancelAnimationFrame(frame);
		}
	};
	targetWindow.addEventListener('pagehide', dispose, { once: true });
	scheduleUpdate();
	return dispose;
}

export function initializeReleaseNotesHighlightsVideo(targetDocument: Document, targetWindow: Window & typeof globalThis): () => void {
	const video = targetDocument.querySelector('.release-highlights-video video');
	if (!(video instanceof targetWindow.HTMLVideoElement)) {
		return () => { };
	}
	const onClick = (event: MouseEvent) => {
		if (event.button !== 0 || event.detail === 0 || event.defaultPrevented) {
			return;
		}
		event.preventDefault();
		if (video.paused) {
			void video.play().catch(() => { });
		} else {
			video.pause();
		}
	};
	video.addEventListener('click', onClick);
	const dispose = () => {
		video.removeEventListener('click', onClick);
		targetWindow.removeEventListener('pagehide', dispose);
	};
	targetWindow.addEventListener('pagehide', dispose, { once: true });
	return dispose;
}

export function applyReleaseNotesTokenization(targetDocument: Document, update: IReleaseNotesTokenization): void {
	const scrollingElement = targetDocument.scrollingElement;
	const scrollTop = scrollingElement?.scrollTop ?? 0;
	const scrollLeft = scrollingElement?.scrollLeft ?? 0;
	for (const block of update.codeBlocks) {
		const code = targetDocument.getElementById(block.id);
		if (code) {
			// The host generates this markup with tokenizeToString, which escapes all source text.
			code.innerHTML = block.html;
		}
	}
	targetDocument.getElementById('release-notes-tokenization')!.textContent = update.value;
	if (scrollingElement) {
		scrollingElement.scrollTop = scrollTop;
		scrollingElement.scrollLeft = scrollLeft;
	}
}
/* eslint-enable eslint-js/no-restricted-syntax */
