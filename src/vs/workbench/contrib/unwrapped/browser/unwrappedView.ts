/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/unwrapped.css';
import * as DOM from '../../../../base/browser/dom.js';
import { status } from '../../../../base/browser/ui/aria/aria.js';
import { Button, IButtonOptions } from '../../../../base/browser/ui/button/button.js';
import { StandardKeyboardEvent } from '../../../../base/browser/keyboardEvent.js';
import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { KeyCode } from '../../../../base/common/keyCodes.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { FileAccess, Schemas } from '../../../../base/common/network.js';
import { autorun, constObservable, observableValue } from '../../../../base/common/observable.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType } from '../../../../platform/accessibility/browser/accessibleView.js';
import { IAccessibilityService } from '../../../../platform/accessibility/common/accessibility.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { chartsBlue, chartsGreen, chartsOrange, chartsPurple, chartsRed, chartsYellow, descriptionForeground, foreground } from '../../../../platform/theme/common/colorRegistry.js';
import { ColorScheme, isHighContrast } from '../../../../platform/theme/common/theme.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { editorLineNumbers } from '../../../../editor/common/core/editorColorRegistry.js';
import { AccessibilityVerbositySettingId } from '../../../../workbench/contrib/accessibility/browser/accessibilityConfiguration.js';
import { IChatPetService } from '../../../../workbench/contrib/chat/browser/chatPetService.js';
import { ChatPetVariant, getChatPetColorVariant } from '../../../../workbench/contrib/chat/browser/chatPetColors.js';
import { ChatPetState, getChatPetSpriteSources } from '../../../../workbench/contrib/chat/browser/widget/chatPetWidget.js';
import { AbstractCustomView } from '../../../../workbench/contrib/sessions/browser/customView.js';
import { CHAT_OPEN_ACTION_ID } from '../../chat/browser/actions/chatActions.js';
import { ChatContextKeys } from '../../chat/common/actions/chatContextKeys.js';
import { aggregateUnwrapped } from '../common/unwrapped.js';
import { IUnwrappedHistory, IUnwrappedHistoryService } from './unwrappedHistory.js';
import { UnwrappedImageExport, unwrappedExportFileName } from './unwrappedImageExport.js';
import { IUnwrappedMotif, IUnwrappedMotifContext, IUnwrappedStatRow, unwrappedCardHeight, unwrappedCardWidth, unwrappedPaletteMotif, unwrappedSparks, unwrappedTypeText, unwrappedCaret, UnwrappedPaletteState } from './unwrappedMotifs.js';
import { IUnwrappedStoryPalette, renderUnwrappedStoryImage } from './unwrappedStoryImage.js';
import { formatUnwrappedNumber, hasUnwrappedActivity, unwrappedChapters, unwrappedShareCaption } from './unwrappedPresentation.js';
import { IUnwrappedPage, UnwrappedAccent, unwrappedPaletteCommand, unwrappedPaletteQuery, unwrappedStoryPages } from './unwrappedStory.js';

export const UNWRAPPED_VIEW_ID = 'sessions.unwrapped';
export const UnwrappedFocused = new RawContextKey<boolean>('sessionsUnwrappedFocused', false);
/** A recap surface that can describe itself in the Accessible View and Accessible Help. */
export interface IUnwrappedAccessibleSurface {
	createAccessibleProvider(type: AccessibleViewType): AccessibleContentProvider;
}

let focusedView: IUnwrappedAccessibleSurface | undefined;

export function getFocusedUnwrappedView(): IUnwrappedAccessibleSurface | undefined {
	return focusedView;
}

/** Records which recap surface has focus, for the Accessible View. */
export function setFocusedUnwrappedSurface(surface: IUnwrappedAccessibleSurface, focused: boolean): void {
	if (focused) {
		focusedView = surface;
	} else if (focusedView === surface) {
		focusedView = undefined;
	}
}

type UnwrappedState =
	| { readonly kind: 'loading' }
	| { readonly kind: 'ready'; readonly history: IUnwrappedHistory }
	| { readonly kind: 'error' };

/** Room around the card for the page buttons beside it and the controls below it. */
const navWidth = 40;
const stageGap = 20;
const stagePadding = 20;
/** A press shorter than this is a tap that turns the page; longer, it holds the page and pauses. */
const holdDelay = 220;
/** The share of the card, from the left, that goes back a page when clicked. */
const backZone = 0.3;
/** Must match the sprite size multiplier in unwrapped.css so exactly one frame is visible. */
const blobbyScale = 1;
const blobbyReactions: readonly ChatPetState[] = ['love', 'jump', 'cool', 'clapping', 'sing', 'complete'];
/** How long a page takes to leave once the next one arrives. */
const leaveDuration = 520;

interface IPageView {
	readonly page: IUnwrappedPage;
	readonly element: HTMLElement;
	readonly heading: HTMLElement;
	readonly caption: HTMLElement | undefined;
	readonly motif: IUnwrappedMotif | undefined;
}

/**
 * VS Code Unwrapped as a story: one page per chapter on a card that sits on a soft backdrop like a small window. Each
 * page is told by a VS Code feature in motion: the Command Palette opens the year, numbers arrive as inline
 * suggestions, the debugger pauses on your busiest hour, the verdict is a proposed edit and many cursors type the
 * closing card. It moves at the reader's pace: click the right side to go on, the left side to go back, or let
 * autoplay turn the pages.
 */
export class UnwrappedView extends AbstractCustomView implements IUnwrappedAccessibleSurface {
	readonly title = constObservable(localize('unwrapped.title', "VS Code Unwrapped"));
	override readonly maxWidth = 4096;
	private readonly state = observableValue<UnwrappedState>(this, { kind: 'loading' });
	private readonly scan = this._register(new MutableDisposable<CancellationTokenSource>());
	private readonly pageStore = this._register(new DisposableStore());
	private readonly autoplay = this._register(new MutableDisposable());
	private readonly hold = this._register(new MutableDisposable());
	private readonly blobbyAnimation = this._register(new MutableDisposable());
	private readonly leaving = this._register(new MutableDisposable());
	private readonly imageExport: UnwrappedImageExport;
	private root!: HTMLElement;
	private card!: HTMLElement;
	private frame!: HTMLElement;
	private pageHost!: HTMLElement;
	private segments!: HTMLElement;
	private readout!: HTMLElement;
	private below!: HTMLElement;
	private about!: HTMLDetailsElement;
	/** The room the controls under the card take with About closed, measured once they render. */
	private belowHeight = 72;
	private middle!: HTMLElement;
	private blobby!: HTMLButtonElement;
	private previousButton!: HTMLButtonElement;
	private nextButton!: HTMLButtonElement;
	private playButton!: Button;
	private pages: readonly IUnwrappedPage[] = [];
	private index = 0;
	private current: IPageView | undefined;
	private playing = false;
	private remaining = 0;
	private startedAt = 0;
	private held = false;
	private frozen = false;
	private scale = 1;
	private blobbyBusy = false;
	private blobbyReaction = 0;
	private helpHintAnnounced = false;
	private readonly viewportObserver = this._register(new MutableDisposable<DOM.DisposableResizeObserver>());

	constructor(
		@IInstantiationService instantiationService: IInstantiationService,
		@IUnwrappedHistoryService private readonly history: IUnwrappedHistoryService,
		@IContextKeyService private readonly contextKeyService: IContextKeyService,
		@IClipboardService private readonly clipboardService: IClipboardService,
		@INotificationService private readonly notificationService: INotificationService,
		@ILogService private readonly logService: ILogService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@IKeybindingService private readonly keybindingService: IKeybindingService,
		@IAccessibilityService private readonly accessibilityService: IAccessibilityService,
		@IChatPetService private readonly chatPetService: IChatPetService,
		@ICommandService private readonly commandService: ICommandService,
		@IOpenerService private readonly openerService: IOpenerService,
		@IThemeService private readonly themeService: IThemeService,
	) {
		super();
		this.imageExport = instantiationService.createInstance(UnwrappedImageExport);
	}

	render(container: HTMLElement): void {
		const root = this.root = DOM.append(container, DOM.$('section.unwrapped-view'));
		root.setAttribute('aria-label', this.title.get());
		root.tabIndex = -1;
		const viewport = container.parentElement;
		if (viewport?.classList.contains('custom-view-scroll-content')) {
			// A restored view can render before the host lays it out.
			const observer = this.viewportObserver.value = new DOM.DisposableResizeObserver('unwrappedView', () => this.layout(viewport.clientWidth, viewport.clientHeight), DOM.getWindow(viewport));
			observer.observe(viewport);
		}
		this.trackFocus(root);

		const stage = DOM.append(root, DOM.$('.unwrapped-stage'));
		this.previousButton = this.navButton(stage, 'previous', Codicon.chevronLeft, localize('unwrapped.previousPage', "Previous Page"), () => this.go(this.index - 1, 'button'));
		this.frame = DOM.append(stage, DOM.$('.unwrapped-card-frame'));
		const card = this.card = DOM.append(this.frame, DOM.$('.unwrapped-card'));
		card.style.width = `${unwrappedCardWidth}px`;
		card.style.height = `${unwrappedCardHeight}px`;
		card.setAttribute('role', 'group');
		card.setAttribute('aria-roledescription', localize('unwrapped.story', "story"));
		card.setAttribute('aria-label', this.title.get());
		DOM.append(card, DOM.$('.unwrapped-tint', { 'aria-hidden': 'true' }));
		const chrome = DOM.append(card, DOM.$('.unwrapped-chrome', { 'aria-hidden': 'true' }));
		this.segments = DOM.append(chrome, DOM.$('.unwrapped-segments'));
		const brand = DOM.append(chrome, DOM.$('.unwrapped-brand'));
		const logo = DOM.append(brand, DOM.$<HTMLImageElement>('img.unwrapped-logo', { alt: '' }));
		logo.src = this.logoUrl();
		DOM.append(brand, DOM.$('span')).textContent = this.title.get();
		this.pageHost = DOM.append(card, DOM.$('.unwrapped-page-host'));
		this.blobby = DOM.append(card, DOM.$<HTMLButtonElement>('button.unwrapped-blobby'));
		this.blobby.type = 'button';
		this.blobby.hidden = true;
		this.blobby.setAttribute('aria-label', localize('unwrapped.blobby.poke', "Poke Blobby"));
		this.readout = DOM.append(card, DOM.$('.unwrapped-readout', { 'aria-hidden': 'true' }));
		this.nextButton = this.navButton(stage, 'next', Codicon.chevronRight, localize('unwrapped.nextPage', "Next Page"), () => this.go(this.index + 1, 'button'));

		this.below = DOM.append(root, DOM.$('.unwrapped-below'));
		const controls = DOM.append(this.below, DOM.$('.unwrapped-controls'));
		this.playButton = this.button(controls, '', this._store, () => this.setPlaying(!this.playing, true), { secondary: true });
		this.playButton.element.classList.add('unwrapped-play');
		this.middle = DOM.append(controls, DOM.$('.unwrapped-middle'));
		const refresh = this.button(controls, localize('unwrapped.refresh', "Refresh"), this._store, () => { void load(true); }, { secondary: true });
		refresh.element.classList.add('unwrapped-refresh');
		this.renderAbout(this.below);

		this.registerPointer(card);
		this._register(DOM.addDisposableListener(root, DOM.EventType.KEY_DOWN, e => this.onKeyDown(e)));
		this._register(this.themeService.onDidColorThemeChange(() => this.applyPalette()));
		this._register(this.accessibilityService.onDidChangeReducedMotion(() => {
			this.setPlaying(this.playing && !this.isReduced(), false);
		}));

		const load = async (refreshHistory = false) => {
			this.scan.value?.cancel();
			const scan = this.scan.value = new CancellationTokenSource();
			refresh.enabled = false;
			this.state.set({ kind: 'loading' }, undefined);
			try {
				const result = await this.history.read(scan.token, {
					report: count => {
						if (this.state.get().kind === 'loading' && this.current?.page.id === 'loading') {
							this.setCaption(count
								? localize('unwrapped.scanningProgress', "Reading history on this device… {0} chat turns so far.", formatUnwrappedNumber(count))
								: localize('unwrapped.scanning', "Reading history on this device…"));
						}
					},
				}, refreshHistory);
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
			} finally {
				if (!scan.token.isCancellationRequested) {
					refresh.enabled = true;
				}
			}
		};
		this._register(autorun(reader => {
			const state = this.state.read(reader);
			root.setAttribute('aria-busy', String(state.kind === 'loading'));
			if (state.kind === 'loading') {
				this.showMessage('loading', localize('unwrapped.loading.title', "Wrapping up your year…"), localize('unwrapped.scanning', "Reading history on this device…"));
				return;
			}
			if (state.kind === 'error') {
				this.showMessage('empty', localize('unwrapped.error.heading', "We couldn't read your history."), localize('unwrapped.error.detail', "Nothing was changed. Use Refresh to try again."));
				return;
			}
			if (!hasUnwrappedActivity(state.history.snapshot)) {
				this.showMessage('empty', state.history.failedRecords || state.history.unavailableSources.length
					? localize('unwrapped.empty.partial', "No readable activity to recap yet.")
					: localize('unwrapped.empty', "Your story is still ahead of you."), localize('unwrapped.empty.detail', "We didn't find any activity from {0} on this device. Chats from other devices, deleted chats and cloud sessions aren't included.", state.history.snapshot.year));
				return;
			}
			const chapters = unwrappedChapters(state.history.snapshot, state.history.github, state.history.blobby, { suggestChat: this.contextKeyService.contextMatchesRules(ChatContextKeys.enabled) });
			this.pages = unwrappedStoryPages(state.history, chapters);
			this.setPlaying(!this.isReduced() && !this.accessibilityService.isScreenReaderOptimized(), false);
			this.show(0, 'init');
		}));
		this.applyPalette();
		void load();
	}

	/** Opens the recap on a given page, frozen at its settled moment. Used by fixtures and stills. */
	showPage(id: string, frozen = true): boolean {
		const index = this.pages.findIndex(page => page.id === id);
		if (index < 0) {
			return false;
		}
		this.frozen = frozen;
		this.setPlaying(false, false);
		this.show(index, 'init');
		return true;
	}

	restart(): void {
		if (this.pages.length) {
			this.setPlaying(!this.isReduced() && !this.accessibilityService.isScreenReaderOptimized(), false);
			this.show(0, 'init');
		}
	}

	setVisible(visible: boolean): void {
		if (!visible) {
			this.pauseTimer();
		} else {
			this.scheduleAutoplay();
		}
	}

	private isReduced(): boolean {
		return this.frozen || this.accessibilityService.isMotionReduced();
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

	/** People who turned off AI features only see their editor recap. */
	private withoutAiIfDisabled(history: IUnwrappedHistory): IUnwrappedHistory {
		if (this.contextKeyService.contextMatchesRules(ChatContextKeys.enabled)) {
			return history;
		}
		const { year, asOf, editor } = history.snapshot;
		return { ...history, snapshot: { ...aggregateUnwrapped([], year, asOf), editor } };
	}

	private navButton(parent: HTMLElement, kind: 'previous' | 'next', icon: ThemeIcon, label: string, run: () => void): HTMLButtonElement {
		const button = DOM.append(parent, DOM.$<HTMLButtonElement>(`button.unwrapped-nav.${kind}`));
		button.type = 'button';
		button.setAttribute('aria-label', label);
		DOM.append(button, DOM.$(ThemeIcon.asCSSSelector(icon)));
		this._register(DOM.addDisposableListener(button, DOM.EventType.CLICK, run));
		return button;
	}

	private logoUrl(): string {
		const source = FileAccess.asBrowserUri('vs/workbench/contrib/unwrapped/browser/media/vscode-icon.svg');
		return source.toString(true);
	}

	/** The official icon for the shared image. Web builds can serve it from another origin, so it loads with CORS to keep the canvas exportable. */
	private shareLogo(): HTMLImageElement {
		const image = DOM.$<HTMLImageElement>('img');
		const source = FileAccess.asBrowserUri('vs/workbench/contrib/unwrapped/browser/media/vscode-icon.svg');
		image.crossOrigin = source.scheme === Schemas.http || source.scheme === Schemas.https ? 'anonymous' : null;
		image.src = source.toString(true);
		return image;
	}

	/** The loading, empty and error states: the Command Palette, running or at rest, with a line of status under it. */
	private showMessage(state: UnwrappedPaletteState, title: string, caption: string): void {
		this.pages = [];
		this.setPlaying(false, false);
		const page: IUnwrappedPage = {
			id: state === 'loading' ? 'loading' : 'empty', kind: 'gift', accent: 'blue',
			eyebrow: this.title.get(), title, caption,
			motif: unwrappedPaletteMotif({ state, command: unwrappedPaletteCommand(), query: unwrappedPaletteQuery() }),
			motifKind: 'palette',
			text: `${title}\n${caption}`,
		};
		this.renderPage(page, 'init');
	}

	private setCaption(text: string): void {
		if (this.current?.caption) {
			this.current.caption.textContent = text;
		}
	}

	private go(index: number, how: 'pointer' | 'keyboard' | 'button' | 'auto'): void {
		if (!this.pages.length || index < 0 || index >= this.pages.length || index === this.index) {
			return;
		}
		this.show(index, how);
	}

	private show(index: number, how: 'init' | 'pointer' | 'keyboard' | 'button' | 'auto'): void {
		this.index = index;
		this.renderPage(this.pages[index], how);
		if (how === 'keyboard' || how === 'button') {
			this.current?.heading.focus();
		}
		if (how === 'auto' || how === 'pointer') {
			const page = this.pages[index];
			status(localize('unwrapped.pageShown', "Page {0} of {1}: {2}", index + 1, this.pages.length, page.title));
		}
	}

	private renderPage(page: IUnwrappedPage, how: 'init' | 'pointer' | 'keyboard' | 'button' | 'auto'): void {
		// Turning the page removes the page's controls. If one of them had focus, focus moves to the new page's heading, so
		// the keyboard keeps working when autoplay or Replay turns the page.
		const hadFocus = DOM.isAncestor(DOM.getActiveElement(), this.root);
		// The page that leaves stays on screen for a moment, inert, and only loses focus a frame later.
		const focusOnLeavingPage = !!this.current && DOM.isAncestor(DOM.getActiveElement(), this.current.element);
		this.pageStore.clear();
		this.blobbyAnimation.clear();
		const animate = !this.isReduced() && how !== 'init';
		this.leave(animate);
		this.card.dataset.page = page.id;
		this.card.dataset.kind = page.kind;
		this.card.dataset.accent = page.accent;
		this.applyPalette();
		this.renderSegments();
		const element = DOM.append(this.pageHost, DOM.$(`.unwrapped-page.${page.kind}`));
		if (page.motifKind) {
			element.dataset.motif = page.motifKind;
		}
		if (animate) {
			element.classList.add('entering');
		}
		const text = DOM.append(element, DOM.$('.unwrapped-text'));
		DOM.append(text, DOM.$('div.unwrapped-eyebrow')).textContent = page.eyebrow;
		const heading = DOM.append(text, DOM.$('h2.unwrapped-title'));
		heading.tabIndex = -1;
		DOM.append(heading, DOM.$('span.unwrapped-sr-only')).textContent = page.title;
		const title = DOM.append(heading, DOM.$('span.unwrapped-title-text', { 'aria-hidden': 'true' }));
		let value: HTMLElement | undefined;
		if (page.value !== undefined) {
			const container = DOM.append(text, DOM.$('div.unwrapped-value'));
			value = DOM.append(container, DOM.$('span.unwrapped-value-text', { 'aria-hidden': 'true' }));
			value.textContent = page.value;
			DOM.append(container, DOM.$('span.unwrapped-sr-only')).textContent = page.value;
		}
		let caption: HTMLElement | undefined;
		if (page.caption) {
			caption = DOM.append(text, DOM.$('p.unwrapped-caption'));
			caption.textContent = page.caption;
		}
		if (page.note) {
			DOM.append(text, DOM.$('p.unwrapped-note')).textContent = page.note;
		}
		const stats: IUnwrappedStatRow[] = [];
		if (page.stats?.length) {
			// The finale's totals are typed in by its cursors, so screen readers read a complete copy instead.
			const list = DOM.append(text, page.kind === 'finale' ? DOM.$('dl.unwrapped-stats', { 'aria-hidden': 'true' }) : DOM.$('ul.unwrapped-evidence'));
			const spoken = page.kind === 'finale' ? DOM.append(text, DOM.$('dl.unwrapped-sr-only')) : undefined;
			for (const stat of page.stats) {
				if (spoken) {
					const row = DOM.append(list, DOM.$('div'));
					const label = DOM.append(row, DOM.$('dt'));
					label.textContent = stat.label;
					const value = DOM.append(row, DOM.$('dd'));
					value.textContent = stat.value;
					stats.push({ row, label, value });
					const spokenRow = DOM.append(spoken, DOM.$('div'));
					DOM.append(spokenRow, DOM.$('dt')).textContent = stat.label;
					DOM.append(spokenRow, DOM.$('dd')).textContent = stat.value;
				} else {
					const item = DOM.append(list, DOM.$('li'));
					item.setAttribute('aria-label', stat.text);
					DOM.append(item, DOM.$('strong', { 'aria-hidden': 'true' })).textContent = stat.value;
					DOM.append(item, DOM.$('span', { 'aria-hidden': 'true' })).textContent = stat.label;
				}
			}
		}
		if (page.kind === 'finale') {
			const sign = DOM.append(text, DOM.$('.unwrapped-sign'));
			const logo = DOM.append(sign, DOM.$<HTMLImageElement>('img.unwrapped-logo', { alt: '' }));
			logo.src = this.logoUrl();
			DOM.append(sign, DOM.$('span')).textContent = '#vscodeunwrapped';
		}
		this.renderActions(text, page);
		const stage = DOM.append(element, DOM.$('.unwrapped-motif'));

		const context = this.motifContext(stage, text, title, value, stats);
		// Every page is written the way code is: the title types in behind the caret.
		const caret = unwrappedCaret(title);
		unwrappedTypeText(context, title, page.title, { delay: 120, speed: 24, caret }, () => {
			context.after(context.reduced ? 0 : 650, () => caret.remove());
		});
		if (value && !page.motifOwnsValue) {
			this.countUp(value, page);
		}
		const motif = page.motif?.(context) ?? undefined;
		this.current = { page, element, heading, caption, motif };
		this.renderBlobby(page);
		this.renderBelow(page);
		this.readout.textContent = '';
		if (focusOnLeavingPage || (hadFocus && !DOM.isAncestor(DOM.getActiveElement(), this.root))) {
			heading.focus();
		}
		this.scheduleAutoplay(true);
	}

	/** What a page's motif can draw in and reach, with timers that end when the page does. */
	private motifContext(stage: HTMLElement, text: HTMLElement, title: HTMLElement, value: HTMLElement | undefined, stats: readonly IUnwrappedStatRow[] = []): IUnwrappedMotifContext {
		const store = this.pageStore;
		const targetWindow = DOM.getWindow(this.card);
		return {
			stage, text, title, value, stats, store,
			reduced: this.isReduced(),
			after: (ms, run) => {
				const handle = targetWindow.setTimeout(run, ms);
				store.add(toDisposable(() => targetWindow.clearTimeout(handle)));
			},
			animate: step => {
				const frame = store.add(new MutableDisposable());
				const start = Date.now();
				const tick = () => {
					if (step(Date.now() - start)) {
						frame.value = DOM.scheduleAtNextAnimationFrame(targetWindow, tick);
					}
				};
				tick();
			},
			announce: message => status(message),
			describe: description => {
				this.readout.textContent = description ?? '';
			},
			next: () => this.go(this.index + 1, 'keyboard'),
		};
	}

	/** The page that was showing plays its exit while the next one arrives, so one object turns into the next. */
	private leave(animate: boolean): void {
		const previous = this.current?.element;
		this.leaving.clear();
		if (!previous) {
			DOM.clearNode(this.pageHost);
			return;
		}
		if (!animate) {
			DOM.clearNode(this.pageHost);
			return;
		}
		for (const child of [...this.pageHost.children]) {
			if (child !== previous) {
				child.remove();
			}
		}
		previous.classList.remove('entering');
		previous.classList.add('leaving');
		previous.setAttribute('aria-hidden', 'true');
		previous.inert = true;
		const targetWindow = DOM.getWindow(this.card);
		const handle = targetWindow.setTimeout(() => previous.remove(), leaveDuration);
		this.leaving.value = toDisposable(() => {
			targetWindow.clearTimeout(handle);
			previous.remove();
		});
	}

	private renderActions(container: HTMLElement, page: IUnwrappedPage): void {
		const action = page.chapter?.action;
		if (!action) {
			return;
		}
		const host = DOM.append(container, DOM.$('.unwrapped-action'));
		const button = this.button(host, action.label, this.pageStore, () => {
			if (action.id === 'openChat') {
				this.commandService.executeCommand(CHAT_OPEN_ACTION_ID).catch(error => this.logService.error(error));
				return;
			}
			if (!this.chatPetService.enabled.get()) {
				this.chatPetService.toggle();
			}
			DOM.clearNode(host);
			const message = localize('unwrapped.blobby.enabled', "Blobby is on. Keep chatting to unlock accessories.");
			DOM.append(host, DOM.$('p.unwrapped-action-done')).textContent = message;
			status(message);
			this.current?.heading.focus();
		});
		button.element.classList.add('unwrapped-action-button');
	}

	private renderBelow(page: IUnwrappedPage): void {
		const first = this.pages.length === 0 || this.index === 0;
		this.previousButton.disabled = !this.pages.length || this.index === 0;
		this.nextButton.disabled = !this.pages.length || this.index >= this.pages.length - 1;
		this.playButton.element.hidden = !this.pages.length || page.kind === 'gift' || page.kind === 'finale';
		DOM.clearNode(this.middle);
		this.middle.classList.toggle('share', page.kind === 'finale');
		if (page.kind === 'finale') {
			this.renderShare();
			return;
		}
		const learnMore = page.chapter?.learnMore;
		if (learnMore) {
			const link = DOM.append(this.middle, DOM.$<HTMLAnchorElement>('a.unwrapped-learn-more'));
			link.href = learnMore.link;
			link.textContent = learnMore.label;
			this.pageStore.add(DOM.addDisposableListener(link, DOM.EventType.CLICK, e => {
				DOM.EventHelper.stop(e, true);
				this.openerService.open(URI.parse(learnMore.link), { openExternal: true }).catch(error => this.logService.error(error));
			}));
		} else if (first || page.kind === 'intro') {
			DOM.append(this.middle, DOM.$('p.unwrapped-hint')).textContent = localize('unwrapped.hint', "Click the right side to go forward and the left side to go back. Arrow keys work too.");
		}
	}

	private renderShare(): void {
		const state = this.state.get();
		if (state.kind !== 'ready') {
			return;
		}
		const history = state.history;
		const finale = this.pages[this.pages.length - 1];
		const logo = this.shareLogo();
		const exportImage = () => {
			const canvas = DOM.$<HTMLCanvasElement>('canvas');
			renderUnwrappedStoryImage(canvas, {
				brand: this.title.get(),
				eyebrow: finale.eyebrow,
				title: finale.title,
				caption: finale.caption,
				stats: finale.stats ?? [],
				palette: this.palette('blue'),
				background: this.cardBackground(),
				logo,
			});
			return canvas;
		};
		const copy = this.button(this.middle, localize('unwrapped.share.copyImage', "Copy Image"), this.pageStore, () => {
			// Hand over the pending image so the write starts during the click, which some browsers require.
			void this.clipboardService.writeImage(this.imageExport.encode(exportImage())).then(() => status(localize('unwrapped.imageCopied', "Image copied.")), error => this.notificationService.error(error));
		});
		copy.element.classList.add('unwrapped-share-primary');
		this.button(this.middle, localize('unwrapped.share.save', "Save Image..."), this.pageStore, () => {
			void this.imageExport.save(exportImage(), unwrappedExportFileName(history.snapshot.year, 'story')).catch(error => this.notificationService.error(error));
		}, { secondary: true });
		this.button(this.middle, localize('unwrapped.share.copyText', "Copy Text"), this.pageStore, () => {
			void this.clipboardService.writeText(unwrappedShareCaption(history.snapshot)).then(() => status(localize('unwrapped.textCopied', "Text copied.")), error => this.notificationService.error(error));
		}, { secondary: true });
		this.button(this.middle, localize('unwrapped.replay', "Replay"), this.pageStore, () => this.restart(), { secondary: true });
	}

	private renderSegments(): void {
		DOM.clearNode(this.segments);
		const count = Math.max(1, this.pages.length);
		for (let i = 0; i < count; i++) {
			const segment = DOM.append(this.segments, DOM.$('span'));
			const fill = DOM.append(segment, DOM.$('i'));
			if (i < this.index) {
				segment.classList.add('done');
			} else if (i === this.index) {
				segment.classList.add('current');
				const duration = this.pages[i]?.duration;
				if (duration && this.playing) {
					fill.style.animationDuration = `${duration}ms`;
					segment.classList.add('timed');
				} else {
					segment.classList.add('done');
				}
			}
		}
		this.card.classList.toggle('paused', !this.playing || this.held);
	}

	private setPlaying(playing: boolean, announce: boolean): void {
		this.playing = playing;
		if (this.playButton) {
			this.playButton.label = playing ? localize('unwrapped.pause', "Pause") : localize('unwrapped.play', "Play");
			this.playButton.element.setAttribute('aria-pressed', String(playing));
		}
		if (announce) {
			status(playing ? localize('unwrapped.autoplayOn', "Autoplay on.") : localize('unwrapped.autoplayOff', "Autoplay paused."));
		}
		if (this.pages.length && this.current) {
			this.renderSegments();
			this.scheduleAutoplay(true);
		}
	}

	/** Turns to the next page when the current one's time is up. Pausing keeps the unused time. */
	private scheduleAutoplay(reset = false): void {
		this.autoplay.clear();
		const page = this.pages[this.index];
		if (reset) {
			this.remaining = page?.duration ?? 0;
		}
		this.card?.classList.toggle('paused', !this.playing || this.held);
		if (!page?.duration || !this.playing || this.held || this.index >= this.pages.length - 1) {
			return;
		}
		const targetWindow = DOM.getWindow(this.root);
		this.startedAt = Date.now();
		const handle = targetWindow.setTimeout(() => this.go(this.index + 1, 'auto'), this.remaining);
		this.autoplay.value = toDisposable(() => targetWindow.clearTimeout(handle));
	}

	private pauseTimer(): void {
		if (this.autoplay.value) {
			this.remaining = Math.max(0, this.remaining - (Date.now() - this.startedAt));
			this.autoplay.clear();
		}
	}

	private registerPointer(card: HTMLElement): void {
		const toCard = (e: PointerEvent | MouseEvent) => {
			const rect = card.getBoundingClientRect();
			return { x: (e.clientX - rect.left) / this.scale, y: (e.clientY - rect.top) / this.scale };
		};
		const interactive = (target: EventTarget | null) => DOM.isHTMLElement(target) && !!target.closest('button, a, input, .unwrapped-action');
		this._register(DOM.addDisposableListener(card, DOM.EventType.POINTER_LEAVE, () => {
			this.readout.textContent = '';
		}));
		this._register(DOM.addDisposableListener(card, DOM.EventType.POINTER_DOWN, (e: PointerEvent) => {
			if (e.button !== 0 || interactive(e.target)) {
				return;
			}
			const targetWindow = DOM.getWindow(card);
			const handle = targetWindow.setTimeout(() => {
				// Holding the page pauses it, like a story.
				this.held = true;
				this.pauseTimer();
				this.card.classList.add('paused');
			}, holdDelay);
			this.hold.value = toDisposable(() => targetWindow.clearTimeout(handle));
		}));
		const release = () => {
			this.hold.clear();
			if (this.held) {
				this.held = false;
				this.scheduleAutoplay();
				// The click that ends a hold does not turn the page.
				return true;
			}
			return false;
		};
		let suppressClick = false;
		this._register(DOM.addDisposableListener(card, DOM.EventType.POINTER_UP, () => { suppressClick = release(); }));
		this._register(DOM.addDisposableListener(card, 'pointercancel', () => { release(); }));
		this._register(DOM.addDisposableListener(card, DOM.EventType.CLICK, (e: MouseEvent) => {
			if (suppressClick) {
				suppressClick = false;
				return;
			}
			if (interactive(e.target) || !this.pages.length) {
				return;
			}
			const page = this.pages[this.index];
			const point = toCard(e);
			if (page.kind === 'finale') {
				// A click on the last page sparks, like the cursors did.
				if (!this.isReduced()) {
					unwrappedSparks(this.motifContext(this.current?.element ?? card, card, card, undefined), this.current?.element ?? card, point.x, point.y, 14);
				}
				return;
			}
			if (page.kind !== 'gift' && point.x < unwrappedCardWidth * backZone) {
				this.go(this.index - 1, 'pointer');
			} else {
				this.go(this.index + 1, 'pointer');
			}
		}));
	}

	private onKeyDown(e: KeyboardEvent): void {
		const event = new StandardKeyboardEvent(e);
		// Keys typed into a text field, such as the palette's, stay there.
		if (DOM.isHTMLInputElement(e.target)) {
			return;
		}
		const onButton = DOM.isHTMLElement(e.target) && !!e.target.closest('button, a, summary');
		// A page's feature takes keys, such as Tab to accept a suggestion, only while focus is on the story itself.
		if (!onButton && this.current?.motif?.onKeyDown?.(event)) {
			DOM.EventHelper.stop(e, true);
			return;
		}
		if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey || !this.pages.length) {
			return;
		}
		let target: number | undefined;
		switch (event.keyCode) {
			case KeyCode.RightArrow: target = this.index + 1; break;
			case KeyCode.LeftArrow: target = this.index - 1; break;
			case KeyCode.Home: target = 0; break;
			case KeyCode.End: target = this.pages.length - 1; break;
			case KeyCode.Enter:
				if (!onButton && this.pages[this.index].kind === 'gift') {
					target = this.index + 1;
				}
				break;
			case KeyCode.Space:
				if (!onButton && this.pages[this.index].duration) {
					DOM.EventHelper.stop(e, true);
					this.setPlaying(!this.playing, true);
				}
				return;
		}
		if (target === undefined || target < 0 || target >= this.pages.length) {
			return;
		}
		DOM.EventHelper.stop(e, true);
		this.go(target, 'keyboard');
	}

	private renderBlobby(page: IUnwrappedPage): void {
		const show = page.id === 'blobby';
		this.blobby.hidden = !show;
		if (!show) {
			return;
		}
		this.blobbyBusy = false;
		const variant = () => getChatPetColorVariant(this.chatPetService.color.get());
		const idle = () => {
			this.blobbyBusy = false;
			this.blobbyAnimation.value = this.animateBlobby('idle', variant());
		};
		// Blobby arrives with a jump.
		this.blobbyBusy = true;
		this.blobbyAnimation.value = this.animateBlobby(this.isReduced() ? 'idle' : 'jump', variant(), idle);
		this.pageStore.add(DOM.addDisposableListener(this.blobby, DOM.EventType.CLICK, e => {
			DOM.EventHelper.stop(e, true);
			if (this.blobbyBusy) {
				return;
			}
			const reaction = blobbyReactions[this.blobbyReaction++ % blobbyReactions.length];
			this.blobbyBusy = true;
			this.blobbyAnimation.value = this.animateBlobby(reaction, variant(), idle);
			status(localize('unwrapped.blobby.reacted', "Blobby reacts."));
		}));
	}

	private animateBlobby(state: ChatPetState, variant: ChatPetVariant, onDidPlayOnce?: () => void): IDisposable {
		const sprite = this.blobby;
		const sources = getChatPetSpriteSources(variant)[state];
		const source = this.isReduced() ? sources.reducedMotion : sources.animated;
		const size = 72;
		const frameHeight = source.frameHeight ?? source.frameWidth;
		const scale = size / frameHeight * blobbyScale;
		sprite.style.width = `${source.frameWidth * scale}px`;
		sprite.style.height = `${frameHeight * scale}px`;
		sprite.style.backgroundImage = `url(${JSON.stringify(source.url)})`;
		sprite.style.backgroundSize = `${source.frameWidth * source.frameCount * scale}px ${frameHeight * scale}px`;
		sprite.style.backgroundPosition = '0 0';
		const targetWindow = DOM.getWindow(sprite);
		if (source.frameCount <= 1) {
			if (!onDidPlayOnce) {
				return Disposable.None;
			}
			const timeout = targetWindow.setTimeout(onDidPlayOnce, 900);
			return toDisposable(() => targetWindow.clearTimeout(timeout));
		}
		let frame = 0;
		let timeout: number | undefined;
		const step = () => {
			sprite.style.backgroundPosition = `${-frame * source.frameWidth * scale}px 0`;
			timeout = targetWindow.setTimeout(() => {
				frame = (frame + 1) % source.frameCount;
				if (frame === 0 && onDidPlayOnce) {
					onDidPlayOnce();
					return;
				}
				step();
			}, source.frameDurations[frame]);
		};
		step();
		return toDisposable(() => targetWindow.clearTimeout(timeout));
	}

	/** Counts a page's number up from zero; values without a number, and reduced motion, show right away. */
	private countUp(target: HTMLElement, page: IUnwrappedPage): void {
		const { amount, value } = page;
		const format = page.format ?? formatUnwrappedNumber;
		if (amount === undefined || !Number.isFinite(amount) || amount <= 0 || this.isReduced() || value === undefined) {
			target.textContent = value ?? '';
			return;
		}
		const targetWindow = DOM.getWindow(target);
		const frame = this.pageStore.add(new MutableDisposable());
		const start = Date.now();
		const step = () => {
			const progress = Math.min(1, (Date.now() - start) / 1100);
			target.textContent = progress < 1 ? format(Math.round(amount * (1 - Math.pow(1 - progress, 4)))) : value;
			if (progress < 1) {
				frame.value = DOM.scheduleAtNextAnimationFrame(targetWindow, step);
			}
		};
		step();
	}

	private palette(accent: UnwrappedAccent): IUnwrappedStoryPalette {
		const theme = this.themeService.getColorTheme();
		const color = (id: string, fallback: string) => theme.getColor(id)?.toString() ?? fallback;
		const fg = color(foreground, '#cccccc');
		const charts = {
			blue: color(chartsBlue, '#3794ff'),
			purple: color(chartsPurple, '#b180d7'),
			green: color(chartsGreen, '#89d185'),
			orange: color(chartsOrange, '#d18616'),
			yellow: color(chartsYellow, '#cca700'),
			red: color(chartsRed, '#f14c4c'),
		};
		const highContrast = isHighContrast(theme.type);
		// Light themes' yellow reads as olive, so gold becomes orange there.
		const gold = theme.type === ColorScheme.LIGHT ? charts.orange : charts.yellow;
		return {
			accent: highContrast ? fg : accent === 'yellow' ? gold : charts[accent],
			fg,
			muted: color(descriptionForeground, fg),
			lineNumber: color(editorLineNumbers, color(descriptionForeground, fg)),
			// The same order as the finale's cursors in unwrapped.css.
			inks: [charts.blue, charts.purple, charts.green, charts.orange, charts.yellow],
		};
	}

	private cardBackground(): string {
		return DOM.getWindow(this.card).getComputedStyle(this.card).getPropertyValue('--unwrapped-card-background').trim() || '#1f1f1f';
	}

	private applyPalette(): void {
		if (!this.card) {
			return;
		}
		const accent = (this.card.dataset.accent as UnwrappedAccent | undefined) ?? 'blue';
		this.card.style.setProperty('--unwrapped-accent', this.palette(accent).accent);
	}

	private button(parent: HTMLElement, label: string, store: DisposableStore, action: () => void, options: IButtonOptions = {}): Button {
		const button = store.add(new Button(parent, { ...defaultButtonStyles, ...options }));
		button.label = label;
		store.add(button.onDidClick(action));
		return button;
	}

	/** Explains where the recap's data comes from and how each number is calculated. */
	private renderAbout(container: HTMLElement): void {
		const about = this.about = DOM.append(container, DOM.$<HTMLDetailsElement>('details.unwrapped-about'));
		DOM.append(about, DOM.$('summary')).textContent = localize('unwrapped.about.title', "How your recap is calculated");
		DOM.append(about, DOM.$('h3')).textContent = localize('unwrapped.about.privacy.heading', "Your data");
		const privacy = DOM.append(about, DOM.$('ul'));
		for (const line of [
			localize('unwrapped.about.privacy.local', "Your recap is calculated on this device from history VS Code already keeps. Nothing is uploaded to build it, and it is cached only in your profile."),
			localize('unwrapped.about.privacy.github', "GitHub stats use public activity only: pull requests and issues in public repositories, found with GitHub search. Private repositories are never counted. They are skipped when you are signed out or offline."),
			localize('unwrapped.about.privacy.content', "Prompts, responses, file contents, file paths, and commit messages are never stored in or shown by the recap. Projects are shown by repository or folder name only."),
			localize('unwrapped.about.privacy.export', "The shared image and text show totals, your top language and your coding personality. They leave out prompts, paths, account details, session titles, and the names of projects, models, skills, and MCP servers."),
		]) {
			DOM.append(privacy, DOM.$('li')).textContent = line;
		}
		DOM.append(about, DOM.$('h3')).textContent = localize('unwrapped.about.method.heading', "How the numbers are calculated");
		const method = DOM.append(about, DOM.$('dl'));
		for (const [term, detail] of [
			[localize('unwrapped.about.method.period.term', "Time period"), localize('unwrapped.about.method.period', "Activity from January 1, 2026 until now, in your local time zone. Undated records are left out, and a turn seen twice is counted once.")],
			[localize('unwrapped.about.method.minimap.term', "Your year as a minimap"), localize('unwrapped.about.method.minimap', "One column per month and one line per day. A line's length shows how busy that day was, and days without a chat turn are blank. The highlight marks your longest streak. Days still ahead are empty.")],
			[localize('unwrapped.about.method.chats.term', "Chats included"), localize('unwrapped.about.method.chats', "Both local editor chats and Copilot sessions are counted, including Copilot CLI, Copilot app, and other local agent harness sessions saved on this device. Deleted chats, chats from other devices, and cloud-only sessions are not included.")],
			[localize('unwrapped.about.method.sessions.term', "Turns, sessions, and active days"), localize('unwrapped.about.method.sessions', "A turn is one request and its response. Sessions are counted if they had a turn this year. Active days are calendar days with at least one turn; your streak is the most consecutive active days.")],
			[localize('unwrapped.about.method.tokens.term', "Tokens"), localize('unwrapped.about.method.tokens', "The total is recorded input plus output tokens, from turns that recorded complete token usage. Cache-read tokens are shown separately and are not added to the total.")],
			[localize('unwrapped.about.method.time.term', "Busiest times and parallel sessions"), localize('unwrapped.about.method.time', "Turns are grouped by the hour and weekday they started. Peak parallel sessions is the most sessions whose completed turns overlapped in time. Longest turn is the longest recorded duration of a completed turn.")],
			[localize('unwrapped.about.method.rankings.term', "Harnesses, models, skills, and MCP servers"), localize('unwrapped.about.method.rankings', "Ranked by the number of turns that used them. A skill counts once per turn. Projects are ranked by number of sessions.")],
			[localize('unwrapped.about.method.editor.term', "Editor and languages"), localize('unwrapped.about.method.editor', "From Local History save times: saves, distinct files saved, active days, and your busiest day. Languages are ranked by distinct files saved.")],
			[localize('unwrapped.about.method.extensions.term', "Extensions"), localize('unwrapped.about.method.extensions', "While a VS Code window is focused, usage is sampled once a minute. Extensions are ranked by the number of days they were active.")],
			[localize('unwrapped.about.method.commits.term', "Commits and lines"), localize('unwrapped.about.method.commits', "Commits by your configured Git author in local repositories, counted once even if they appear in several clones or worktrees. Only commit times and line counts are used.")],
			[localize('unwrapped.about.method.github.term', "GitHub"), localize('unwrapped.about.method.github', "Totals are GitHub search result counts for public pull requests you opened and merged, public pull requests opened this year that you reviewed, and public issues you opened. Reviews submitted in another year are included. Top repositories come from up to 100 of your public pull requests.")],
		]) {
			DOM.append(method, DOM.$('dt')).textContent = term;
			DOM.append(method, DOM.$('dd')).textContent = detail;
		}
	}

	createAccessibleProvider(type: AccessibleViewType): AccessibleContentProvider {
		const previous = DOM.getActiveElement();
		const content = type === AccessibleViewType.Help ? [
			localize('unwrapped.help.orientation', "VS Code Unwrapped tells the story of your year one page at a time, starting with a gift to unwrap. Press Enter or Right Arrow to unwrap it."),
			localize('unwrapped.help.arrows', "Press Right Arrow or Left Arrow for the next or previous page, and Home or End for the first or last page. Focus moves to the new page's heading. The Previous Page and Next Page buttons beside the story do the same."),
			localize('unwrapped.help.autoplay', "Pages turn on their own every few seconds unless reduced motion or a screen reader is active. Press Space or use Pause to stop autoplay, and Play to resume it."),
			localize('unwrapped.help.features', "Some pages play a VS Code feature. Press Tab to accept a number shown as an inline suggestion, and use Keep to accept the proposed edit on the verdict page."),
			localize('unwrapped.help.view', "Read the current page in Accessible View with {0}.", '<keybinding:editor.action.accessibleView>'),
			localize('unwrapped.help.share', "On the last page, use Copy Image or Save Image to share your year as a picture, Copy Text for a short post, or Replay to start over."),
			localize('unwrapped.help.switch', "Press [ or ] to switch to a celebration of your year, or use the switcher in the top left corner."),
		].join('\n\n') : this.current?.page.text ?? this.root?.textContent ?? '';
		return new AccessibleContentProvider(AccessibleViewProviderId.SessionsUnwrapped, { type }, () => content, () => {
			if (DOM.isHTMLElement(previous) && previous.isConnected) {
				previous.focus();
			} else {
				this.focus();
			}
		}, AccessibilityVerbositySettingId.SessionsUnwrapped);
	}

	override focus(): void {
		(this.current?.heading ?? this.root)?.focus();
	}

	layout(width: number, height: number): void {
		if (!this.root) {
			return;
		}
		const parent = this.root.parentElement;
		if (parent) {
			const style = DOM.getWindow(parent).getComputedStyle(parent);
			width -= parseFloat(style.paddingLeft) + parseFloat(style.paddingRight) || 0;
			height -= parseFloat(style.paddingTop) + parseFloat(style.paddingBottom) || 0;
		}
		this.root.style.height = `${Math.max(0, height)}px`;
		if (!this.about.open && this.below.offsetHeight) {
			// Opening About may scroll the page, but never shrinks the card.
			this.belowHeight = this.below.offsetHeight + (parseFloat(DOM.getWindow(this.below).getComputedStyle(this.below).marginTop) || 0);
		}
		const available = {
			width: width - 2 * (navWidth + stageGap) - 2 * stagePadding,
			height: height - this.belowHeight - 2 * stagePadding,
		};
		const scale = Math.max(0.5, Math.min(1.6, available.width / unwrappedCardWidth, available.height / unwrappedCardHeight));
		this.scale = scale;
		this.frame.style.width = `${unwrappedCardWidth * scale}px`;
		this.frame.style.height = `${unwrappedCardHeight * scale}px`;
		this.card.style.transform = `scale(${scale})`;
	}

	override dispose(): void {
		this.scan.value?.cancel();
		super.dispose();
	}
}

