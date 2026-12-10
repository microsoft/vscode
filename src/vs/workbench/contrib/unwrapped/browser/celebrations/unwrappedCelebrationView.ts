/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/unwrappedCelebration.css';
import * as DOM from '../../../../../base/browser/dom.js';
import { status } from '../../../../../base/browser/ui/aria/aria.js';
import { DEFAULT_FONT_FAMILY } from '../../../../../base/browser/fonts.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { isCancellationError } from '../../../../../base/common/errors.js';
import { DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { FileAccess, Schemas } from '../../../../../base/common/network.js';
import { autorun, constObservable, ISettableObservable, observableValue } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType } from '../../../../../platform/accessibility/browser/accessibleView.js';
import { IAccessibilityService } from '../../../../../platform/accessibility/common/accessibility.js';
import { IClipboardService } from '../../../../../platform/clipboard/common/clipboardService.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../../../platform/keybinding/common/keybinding.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { defaultButtonStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';
import { EDITOR_FONT_DEFAULTS } from '../../../../../editor/common/config/fontInfo.js';
import { AccessibilityVerbositySettingId } from '../../../accessibility/browser/accessibilityConfiguration.js';
import { ChatContextKeys } from '../../../chat/common/actions/chatContextKeys.js';
import { AbstractCustomView } from '../../../sessions/browser/customView.js';
import { aggregateUnwrapped } from '../../common/unwrapped.js';
import { IUnwrappedHistory, IUnwrappedHistoryService } from '../unwrappedHistory.js';
import { UnwrappedImageExport, unwrappedExportFileName } from '../unwrappedImageExport.js';
import { formatUnwrappedNumber, hasUnwrappedActivity, unwrappedChapters, unwrappedShareCaption } from '../unwrappedPresentation.js';
import { renderUnwrappedStoryImage } from '../unwrappedStoryImage.js';
import { IUnwrappedAccessibleSurface, setFocusedUnwrappedSurface, UnwrappedFocused } from '../unwrappedView.js';
import { createUnwrappedYear, IUnwrappedColors, IUnwrappedExperience, IUnwrappedExperienceContext, IUnwrappedExperienceDescriptor, IUnwrappedShareOptions, IUnwrappedYear, resolveUnwrappedColors, UnwrappedPoster } from './unwrappedCelebration.js';

type CelebrationState =
	| { readonly kind: 'loading' }
	| { readonly kind: 'ready'; readonly history: IUnwrappedHistory }
	| { readonly kind: 'error' };

/**
 * Hosts one celebration of the year. It reads the recap, shows a quiet message while it loads, then hands the whole
 * stage to the celebration along with the year, the theme's colors and the real share actions.
 */
export class UnwrappedCelebrationView extends AbstractCustomView implements IUnwrappedAccessibleSurface {
	readonly title = constObservable(localize('unwrapped.title', "VS Code Unwrapped"));
	override readonly maxWidth = 4096;
	private readonly state = observableValue<CelebrationState>(this, { kind: 'loading' });
	private readonly scan = this._register(new MutableDisposable<CancellationTokenSource>());
	private readonly experience = this._register(new MutableDisposable<IUnwrappedExperience>());
	private readonly messageStore = this._register(new DisposableStore());
	private readonly imageExport: UnwrappedImageExport;
	private readonly colors: ISettableObservable<IUnwrappedColors>;
	private readonly reduced: ISettableObservable<boolean>;
	private root: HTMLElement | undefined;
	private stage!: HTMLElement;
	private caption: HTMLElement | undefined;
	private year: IUnwrappedYear | undefined;
	private logo: HTMLImageElement | undefined;
	private size: { readonly width: number; readonly height: number } | undefined;
	private visible = true;
	private frozen = false;
	private pendingMoment: string | undefined;
	private helpHintAnnounced = false;

	constructor(
		private readonly descriptor: IUnwrappedExperienceDescriptor,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IUnwrappedHistoryService private readonly history: IUnwrappedHistoryService,
		@IContextKeyService private readonly contextKeyService: IContextKeyService,
		@IClipboardService private readonly clipboardService: IClipboardService,
		@INotificationService private readonly notificationService: INotificationService,
		@ILogService private readonly logService: ILogService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IKeybindingService private readonly keybindingService: IKeybindingService,
		@IAccessibilityService private readonly accessibilityService: IAccessibilityService,
		@IOpenerService private readonly openerService: IOpenerService,
		@IThemeService private readonly themeService: IThemeService,
	) {
		super();
		this.imageExport = instantiationService.createInstance(UnwrappedImageExport);
		this.colors = observableValue<IUnwrappedColors>(this, resolveUnwrappedColors(themeService.getColorTheme()));
		this.reduced = observableValue<boolean>(this, accessibilityService.isMotionReduced());
	}

	render(container: HTMLElement): void {
		const root = this.root = DOM.append(container, DOM.$('section.unwrapped-celebration'));
		root.setAttribute('aria-label', localize('unwrapped.celebration.label', "VS Code Unwrapped: {0}", this.descriptor.label));
		root.tabIndex = -1;
		root.dataset.experience = this.descriptor.id;
		this.stage = DOM.append(root, DOM.$('.unwrapped-celebration-stage'));
		this.trackFocus(root);
		this._register(this.themeService.onDidColorThemeChange(theme => this.colors.set(resolveUnwrappedColors(theme), undefined)));
		this._register(this.accessibilityService.onDidChangeReducedMotion(() => this.reduced.set(this.frozen || this.accessibilityService.isMotionReduced(), undefined)));
		this._register(autorun(reader => {
			const state = this.state.read(reader);
			root.setAttribute('aria-busy', String(state.kind === 'loading'));
			// Rebuilding the stage removes whatever had focus in it, so focus waits on the root for what comes next.
			if (DOM.isAncestorOfActiveElement(this.stage)) {
				root.focus();
			}
			this.experience.clear();
			this.messageStore.clear();
			DOM.clearNode(this.stage);
			this.caption = undefined;
			if (state.kind === 'loading') {
				this.showMessage(localize('unwrapped.loading.title', "Wrapping up your year…"), localize('unwrapped.scanning', "Reading history on this device…"));
			} else if (state.kind === 'error') {
				this.showMessage(localize('unwrapped.error.heading', "We couldn't read your history."), localize('unwrapped.error.detail', "Nothing was changed. Use Refresh to try again."), this.refreshAction());
			} else if (!hasUnwrappedActivity(state.history.snapshot)) {
				this.showMessage(state.history.failedRecords || state.history.unavailableSources.length
					? localize('unwrapped.empty.partial', "No readable activity to recap yet.")
					: localize('unwrapped.empty', "Your story is still ahead of you."), localize('unwrapped.empty.detail', "We didn't find any activity from {0} on this device. Chats from other devices, deleted chats and cloud sessions aren't included.", state.history.snapshot.year), this.refreshAction());
			} else {
				this.mount(state.history);
			}
		}));
		void this.load();
	}

	private async load(refresh = false): Promise<void> {
		this.scan.value?.cancel();
		const scan = this.scan.value = new CancellationTokenSource();
		this.state.set({ kind: 'loading' }, undefined);
		try {
			const result = await this.history.read(scan.token, {
				report: count => {
					if (this.caption && this.state.get().kind === 'loading') {
						this.caption.textContent = count
							? localize('unwrapped.scanningProgress', "Reading history on this device… {0} chat turns so far.", formatUnwrappedNumber(count))
							: localize('unwrapped.scanning', "Reading history on this device…");
					}
				},
			}, refresh);
			if (!scan.token.isCancellationRequested) {
				this.state.set({ kind: 'ready', history: this.withoutAiIfDisabled(result) }, undefined);
				status(localize('unwrapped.ready', "Your VS Code Unwrapped is ready."));
			}
		} catch (error) {
			if (!isCancellationError(error) && !scan.token.isCancellationRequested) {
				this.logService.error('[Unwrapped] History scan failed.');
				this.state.set({ kind: 'error' }, undefined);
				status(localize('unwrapped.loadFailed', "VS Code Unwrapped could not read local history. Use Refresh to try again."));
			}
		}
	}

	/** People who turned off AI features only see their editor recap. */
	private withoutAiIfDisabled(history: IUnwrappedHistory): IUnwrappedHistory {
		if (this.contextKeyService.contextMatchesRules(ChatContextKeys.enabled)) {
			return history;
		}
		const { year, asOf, editor } = history.snapshot;
		return { ...history, snapshot: { ...aggregateUnwrapped([], year, asOf), editor } };
	}

	/** Reads the history again, from the start. */
	refresh(): void {
		void this.load(true);
	}

	private refreshAction(): { readonly label: string; readonly run: () => void } {
		return { label: localize('unwrapped.refresh', "Refresh"), run: () => this.refresh() };
	}

	/** The loading, empty and error states: the logo, a title, a line of status and an action to try again. */
	private showMessage(title: string, caption: string, action?: { readonly label: string; readonly run: () => void }): void {
		const message = DOM.append(this.stage, DOM.$('.unwrapped-celebration-message'));
		const logo = DOM.append(message, DOM.$<HTMLImageElement>('img.unwrapped-celebration-logo', { alt: '' }));
		logo.src = this.logoUrl();
		DOM.append(message, DOM.$('h2')).textContent = title;
		this.caption = DOM.append(message, DOM.$('p'));
		this.caption.textContent = caption;
		if (action) {
			const button = this.messageStore.add(new Button(message, { ...defaultButtonStyles, secondary: true }));
			button.label = action.label;
			this.messageStore.add(button.onDidClick(() => action.run()));
		}
	}

	private mount(history: IUnwrappedHistory): void {
		const chapters = unwrappedChapters(history.snapshot, history.github, history.blobby, { suggestChat: this.contextKeyService.contextMatchesRules(ChatContextKeys.enabled) });
		const year = this.year = createUnwrappedYear(history, chapters);
		const logo = this.logo = this.shareLogo();
		const host = DOM.append(this.stage, DOM.$('.unwrapped-celebration-experience'));
		const root = this.root!;
		const context: IUnwrappedExperienceContext = {
			year,
			colors: this.colors,
			reducedMotion: this.reduced,
			screenReader: this.accessibilityService.isScreenReaderOptimized(),
			codeFont: this.configurationService.getValue<string>('editor.fontFamily') || EDITOR_FONT_DEFAULTS.fontFamily,
			uiFont: this.uiFont(root),
			logoUrl: this.logoUrl(),
			logoImage: logo,
			announce: text => status(text),
			isChordPending: () => this.keybindingService.inChordMode,
			openLink: link => {
				this.openerService.open(URI.parse(link), { openExternal: true }).catch(error => this.logService.error(error));
			},
			copyImage: poster => this.copyImage(poster),
			saveImage: poster => this.saveImage(poster),
			copyText: () => this.copyText(),
			renderShareActions: (parent, options) => this.renderShareActions(parent, options),
		};
		let experience: IUnwrappedExperience;
		try {
			experience = this.experience.value = this.descriptor.create(this.instantiationService, host, context);
		} catch (error) {
			this.logService.error('[Unwrapped] Celebration failed to start.', error);
			host.remove();
			// The history is fine, so trying again only starts the celebration again.
			this.showMessage(localize('unwrapped.celebration.failed', "This celebration couldn't start."), localize('unwrapped.celebration.failed.detail', "Pick another one from the switcher, or try this one again."), {
				label: localize('unwrapped.celebration.tryAgain', "Try Again"),
				run: () => this.state.set({ kind: 'ready', history }, undefined),
			});
			return;
		}
		if (this.size) {
			experience.layout(this.size.width, this.size.height);
		}
		experience.setVisible(this.visible);
		if (this.pendingMoment) {
			experience.showMoment(this.pendingMoment);
		}
		// Focus asked for while the year was loading lands on the celebration once it is here.
		if (DOM.getActiveElement() === root) {
			experience.focus();
		}
	}

	/** Whether the recap is ready and its celebration is showing. Used by fixtures and stills. */
	get ready(): boolean {
		return !!this.experience.value;
	}

	/** Shows a named moment of the celebration, settled and still. Used by fixtures and stills. */
	showMoment(moment: string): boolean {
		this.frozen = true;
		this.reduced.set(true, undefined);
		this.pendingMoment = moment;
		return this.experience.value?.showMoment(moment) ?? true;
	}

	restart(): void {
		this.frozen = false;
		this.pendingMoment = undefined;
		this.reduced.set(this.accessibilityService.isMotionReduced(), undefined);
		this.experience.value?.restart();
	}

	setVisible(visible: boolean): void {
		this.visible = visible;
		this.experience.value?.setVisible(visible);
	}

	override focus(): void {
		if (this.experience.value) {
			this.experience.value.focus();
		} else {
			this.root?.focus();
		}
	}

	layout(width: number, height: number): void {
		this.size = { width, height };
		if (!this.root) {
			return;
		}
		this.root.style.width = `${width}px`;
		this.root.style.height = `${height}px`;
		this.experience.value?.layout(width, height);
	}

	private trackFocus(root: HTMLElement): void {
		const focused = UnwrappedFocused.bindTo(this.contextKeyService);
		const tracker = this._register(DOM.trackFocus(root));
		this._register(tracker.onDidFocus(() => {
			focused.set(true);
			setFocusedUnwrappedSurface(this, true);
			if (!this.helpHintAnnounced && this.accessibilityService.isScreenReaderOptimized() && this.configurationService.getValue<boolean>(AccessibilityVerbositySettingId.SessionsUnwrapped)) {
				const key = this.keybindingService.lookupKeybinding('editor.action.accessibilityHelp')?.getAriaLabel();
				if (key) {
					this.helpHintAnnounced = true;
					status(localize('unwrapped.help.hint', "Use {0} for accessibility help.", key));
				}
			}
		}));
		const reset = () => {
			focused.reset();
			setFocusedUnwrappedSurface(this, false);
		};
		this._register(tracker.onDidBlur(reset));
		this._register(toDisposable(reset));
	}

	/** The workbench's UI font. A hidden editor's element is out of the document and has no style, so the platform's default stands in. */
	private uiFont(root: HTMLElement): string {
		return DOM.getWindow(root).getComputedStyle(root).fontFamily || DEFAULT_FONT_FAMILY;
	}

	private logoUrl(): string {
		return FileAccess.asBrowserUri('vs/workbench/contrib/unwrapped/browser/media/vscode-icon.svg').toString(true);
	}

	/** The official icon for the shared image. Web builds can serve it from another origin, so it loads with CORS to keep the canvas exportable. */
	private shareLogo(): HTMLImageElement {
		const image = DOM.$<HTMLImageElement>('img');
		const source = FileAccess.asBrowserUri('vs/workbench/contrib/unwrapped/browser/media/vscode-icon.svg');
		image.crossOrigin = source.scheme === Schemas.http || source.scheme === Schemas.https ? 'anonymous' : null;
		image.src = source.toString(true);
		return image;
	}

	/** The image people share: the celebration's own poster, or the standard image of the totals. */
	private drawImage(poster: UnwrappedPoster | undefined): HTMLCanvasElement {
		const canvas = DOM.$<HTMLCanvasElement>('canvas');
		const colors = this.colors.get();
		const year = this.year;
		if (poster || !year) {
			poster?.(canvas, colors);
			return canvas;
		}
		renderUnwrappedStoryImage(canvas, {
			brand: this.title.get(),
			eyebrow: localize('unwrapped.finale.eyebrow', "{0} Unwrapped", year.year),
			title: localize('unwrapped.finale.title', "Happy coding!"),
			caption: year.verdict ? localize('unwrapped.finale.verdict', "You're {0}.", year.verdict.title) : undefined,
			stats: year.finale,
			palette: { accent: colors.accent, fg: colors.foreground, muted: colors.muted, lineNumber: colors.lineNumber, inks: colors.inks.slice(0, 5) },
			background: colors.background,
			logo: this.logo,
		});
		return canvas;
	}

	private copyImage(poster: UnwrappedPoster | undefined): void {
		// Hand over the pending image so the write starts during the click, which some browsers require.
		void this.clipboardService.writeImage(this.imageExport.encode(this.drawImage(poster))).then(() => status(localize('unwrapped.imageCopied', "Image copied.")), error => this.notificationService.error(error));
	}

	private saveImage(poster: UnwrappedPoster | undefined): void {
		const year = this.year?.year ?? new Date().getFullYear();
		void this.imageExport.save(this.drawImage(poster), unwrappedExportFileName(year, 'story')).catch(error => this.notificationService.error(error));
	}

	private copyText(): void {
		const state = this.state.get();
		if (state.kind !== 'ready') {
			return;
		}
		void this.clipboardService.writeText(unwrappedShareCaption(state.history.snapshot)).then(() => status(localize('unwrapped.textCopied', "Text copied.")), error => this.notificationService.error(error));
	}

	private renderShareActions(parent: HTMLElement, options: IUnwrappedShareOptions = {}): IDisposable {
		const store = new DisposableStore();
		const bar = DOM.append(parent, DOM.$('.unwrapped-celebration-share'));
		store.add(toDisposable(() => bar.remove()));
		const button = (label: string, run: () => void, secondary: boolean) => {
			const item = store.add(new Button(bar, { ...defaultButtonStyles, secondary }));
			item.label = label;
			store.add(item.onDidClick(run));
			return item;
		};
		button(localize('unwrapped.share.copyImage', "Copy Image"), () => this.copyImage(options.poster), false);
		button(localize('unwrapped.share.save', "Save Image..."), () => this.saveImage(options.poster), true);
		button(localize('unwrapped.share.copyText', "Copy Text"), () => this.copyText(), true);
		if (options.onReplay) {
			const replay = options.onReplay;
			button(localize('unwrapped.replay', "Replay"), () => replay(), true);
		}
		return store;
	}

	createAccessibleProvider(type: AccessibleViewType): AccessibleContentProvider {
		const previous = DOM.getActiveElement();
		const content = () => type === AccessibleViewType.Help ? [
			localize('unwrapped.celebration.help.orientation', "VS Code Unwrapped celebrates your year as {0}. {1}", this.descriptor.label, this.descriptor.description),
			...(this.experience.value?.help ?? []),
			localize('unwrapped.celebration.help.view', "Read every number from your year in Accessible View with {0}.", '<keybinding:editor.action.accessibleView>'),
			localize('unwrapped.celebration.help.switch', "Press [ or ] to switch to another celebration, or use the switcher in the top left corner."),
		].join('\n\n') : this.year?.text ?? this.root?.textContent ?? '';
		return new AccessibleContentProvider(AccessibleViewProviderId.SessionsUnwrapped, { type }, content, () => {
			// The root only holds focus while the year loads; if the year arrived meanwhile, the celebration takes it.
			if (DOM.isHTMLElement(previous) && previous.isConnected && previous !== this.root) {
				previous.focus();
			}
			// The control may have gone inert or hidden while the dialog was open.
			if (!DOM.isHTMLElement(previous) || DOM.getActiveElement() !== previous) {
				this.focus();
			}
		}, AccessibilityVerbositySettingId.SessionsUnwrapped);
	}

	override dispose(): void {
		this.scan.value?.cancel();
		super.dispose();
	}
}
