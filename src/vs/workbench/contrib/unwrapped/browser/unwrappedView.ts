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
import { AccessibilityVerbositySettingId } from '../../../../workbench/contrib/accessibility/browser/accessibilityConfiguration.js';
import { IChatPetService } from '../../../../workbench/contrib/chat/browser/chatPetService.js';
import { ChatPetVariant, getChatPetColorVariant } from '../../../../workbench/contrib/chat/browser/chatPetColors.js';
import { ChatPetState, getChatPetAnimationFrame, getChatPetSpriteSources } from '../../../../workbench/contrib/chat/browser/widget/chatPetWidget.js';
import { AbstractCustomView } from '../../../../workbench/contrib/sessions/browser/customView.js';
import { CHAT_OPEN_ACTION_ID } from '../../chat/browser/actions/chatActions.js';
import { ChatContextKeys } from '../../chat/common/actions/chatContextKeys.js';
import { aggregateUnwrapped } from '../common/unwrapped.js';
import { IUnwrappedEffects, IUnwrappedPoint, IUnwrappedScene, IUnwrappedToy, UnwrappedField, UnwrappedPalette, UnwrappedTone, unwrappedCardHeight, unwrappedCardWidth, unwrappedCellHeight, unwrappedCellWidth, unwrappedCols, unwrappedRows } from './unwrappedField.js';
import { IUnwrappedHistory, IUnwrappedHistoryService } from './unwrappedHistory.js';
import { UnwrappedImageExport, unwrappedExportFileName } from './unwrappedImageExport.js';
import { IUnwrappedImageText, renderUnwrappedPageImage, renderUnwrappedStoryImage } from './unwrappedStoryImage.js';
import { formatUnwrappedNumber, hasUnwrappedActivity, unwrappedChapterDetails, unwrappedChapters, unwrappedShareCaption, unwrappedShareHashtag } from './unwrappedPresentation.js';
import { IUnwrappedSceneLayout, isUnwrappedRibbon, unwrappedFireworkTones, unwrappedGiftScene, UnwrappedGiftState, unwrappedTrophyTop, unwrappedVortexScene } from './unwrappedScenes.js';
import { IUnwrappedPage, UnwrappedAccent, unwrappedStoryPages } from './unwrappedStory.js';
import { IUnwrappedQuote, unwrappedQuoteAttribution, unwrappedQuotes, unwrappedQuotesForPages } from './unwrappedQuotes.js';

export const UNWRAPPED_VIEW_ID = 'sessions.unwrapped';
export const UnwrappedFocused = new RawContextKey<boolean>('sessionsUnwrappedFocused', false);
let focusedView: UnwrappedView | undefined;

export function getFocusedUnwrappedView(): UnwrappedView | undefined {
	return focusedView;
}

type UnwrappedState =
	| { readonly kind: 'loading' }
	| { readonly kind: 'ready'; readonly history: IUnwrappedHistory }
	| { readonly kind: 'error' };

/** Room around the card for the page buttons beside it and the controls below it. */
const navWidth = 40;
const stageGap = 20;
/**
 * The controls under the card: their top margin, the row of learn-more links, one row of buttons and the About summary,
 * with a little slack. Every page leaves room for the links, so the card keeps one size from page to page.
 */
const belowHeight = 96;
const stagePadding = 20;
/** The quote beside the stage: its distance from the page button, and how narrow or wide it can be. */
const quoteGap = 32;
const quoteMinWidth = 200;
const quoteMaxWidth = 320;
/** How long the drumroll before the verdict lasts, in milliseconds. */
const drumroll = 950;
/** How long after a page arrives its toy's hint appears, once the art has settled enough to play with. */
const toyDelay = 1100;
/** Bouncing bits land on the art's last row, so the hint under it stays clear. */
const toyFloor = (unwrappedRows - 4) * unwrappedCellHeight;
/** A press shorter than this is a tap that turns the page; longer, it holds the page and pauses. */
const holdDelay = 220;
/** The share of the card, from the left, that goes back a page when clicked. */
const backZone = 0.3;
/** Must match the sprite size multiplier in unwrapped.css so exactly one frame is visible. */
const blobbyScale = 1;
const blobbyReactions: readonly ChatPetState[] = ['love', 'jump', 'cool', 'clapping', 'sing'];
/** Reactions that loop play a few times before Blobby settles. */
const blobbyReactionPlays: Partial<Record<ChatPetState, number>> = { clapping: 3, sing: 2 };
const celebrationTones: readonly UnwrappedTone[] = ['blue', 'purple', 'green', 'orange', 'gold', 'red'];

interface IPageView {
	readonly page: IUnwrappedPage;
	readonly text: HTMLElement;
	readonly heading: HTMLElement;
	readonly caption: HTMLElement | undefined;
	readonly layout: IUnwrappedSceneLayout;
	readonly scene: IUnwrappedScene;
}

/**
 * VS Code Reflections as a story: a gift to open, then one page per chapter on a card that sits on a soft backdrop like
 * a small window. Every page is drawn from one field of characters that dissolves into the next, and moves at the
 * reader's pace: click the right side to go on, the left side to go back, or let autoplay turn the pages.
 */
export class UnwrappedView extends AbstractCustomView {
	readonly title = constObservable(localize('unwrapped.title', "VS Code Reflections"));
	override readonly maxWidth = 4096;
	private readonly state = observableValue<UnwrappedState>(this, { kind: 'loading' });
	private readonly scan = this._register(new MutableDisposable<CancellationTokenSource>());
	private readonly pageStore = this._register(new DisposableStore());
	private readonly autoplay = this._register(new MutableDisposable());
	private readonly hold = this._register(new MutableDisposable());
	/** The finale's occasional firework, kept apart from the page's timers so it can stop while the view is hidden. */
	private readonly encore = this._register(new MutableDisposable());
	private encores = 0;
	private readonly blobbyAnimation = this._register(new MutableDisposable());
	private readonly imageExport: UnwrappedImageExport;
	private root!: HTMLElement;
	private card!: HTMLElement;
	private frame!: HTMLElement;
	private pageHost!: HTMLElement;
	private segments!: HTMLElement;
	private readout!: HTMLElement;
	private toyButton!: HTMLButtonElement;
	private toyIcon!: HTMLElement;
	private toyLabel!: HTMLElement;
	private below!: HTMLElement;
	private middle!: HTMLElement;
	private links!: HTMLElement;
	private blobby!: HTMLButtonElement;
	private field!: UnwrappedField;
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
	/** A game on the page is running, so the story waits for it. */
	private gaming = false;
	/** A detail is showing under the pointer. */
	private reading = false;
	private frozen = false;
	private scale = 1;
	private blobbyBusy = false;
	private blobbyReaction = 0;
	/** When the current page's toy can be played, after its hint has arrived. */
	private toyReadyAt = 0;
	private toyEntrance: Animation | undefined;
	private helpHintAnnounced = false;
	/** Picks the notes from the team for each recap. Fixtures and stills fix it so the story is the same every time. */
	quoteRandom: () => number = Math.random;
	/** A note from the team for each page, beside the card when there is room. */
	private quotes: readonly IUnwrappedQuote[] = [];
	private quoteAside!: HTMLElement;
	private quoteRoom = false;
	private readonly viewportObserver = this._register(new MutableDisposable<DisposableStore>());
	/** What toys can do to the card and the page: shake it, or do something later unless the page changes first. */
	private readonly effects: IUnwrappedEffects = {
		shake: strength => this.shake(strength),
		later: (ms, callback) => this.later(ms, callback),
		announce: message => status(message),
		hint: label => {
			const toy = this.current?.scene.toy;
			if (toy) {
				this.toyLabel.textContent = label ?? this.toyText(toy);
			}
		},
		hold: held => {
			this.gaming = held;
			if (this.current) {
				this.renderSegments();
				this.scheduleAutoplay(true);
			}
		},
	};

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
			const store = this.viewportObserver.value = new DisposableStore();
			const observer = store.add(new DOM.DisposableResizeObserver('unwrappedView', () => this.layout(viewport.clientWidth, viewport.clientHeight), DOM.getWindow(viewport)));
			store.add(observer.observe(viewport));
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
		this.field = this._register(new UnwrappedField(card, () => this.isReduced(), now => this.onDidRenderField(now)));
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
		this.toyButton = DOM.append(card, DOM.$<HTMLButtonElement>('button.unwrapped-toy'));
		this.toyButton.type = 'button';
		this.toyButton.hidden = true;
		this.toyIcon = DOM.append(this.toyButton, DOM.$('span', { 'aria-hidden': 'true' }));
		this.toyLabel = DOM.append(this.toyButton, DOM.$('span'));
		this._register(DOM.addDisposableListener(this.toyButton, DOM.EventType.CLICK, e => {
			DOM.EventHelper.stop(e, true);
			const button = this.toyButton.getBoundingClientRect();
			const cardRect = this.card.getBoundingClientRect();
			this.field.sparks((button.left + button.width / 2 - cardRect.left) / this.scale, (button.top - cardRect.top) / this.scale, ['accent', 'gold']);
			this.playToy();
		}));
		this.nextButton = this.navButton(stage, 'next', Codicon.chevronRight, localize('unwrapped.nextPage', "Next Page"), () => this.go(this.index + 1, 'button'));
		this.quoteAside = DOM.append(stage, DOM.$('aside.unwrapped-quote'));
		this.quoteAside.setAttribute('aria-label', localize('unwrapped.quote.label', "From the VS Code team"));
		this.quoteAside.hidden = true;

		this.below = DOM.append(root, DOM.$('.unwrapped-below'));
		// Links and hints sit above the buttons, so the buttons stay in one place from page to page.
		this.links = DOM.append(this.below, DOM.$('.unwrapped-links'));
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
			if (this.isReduced()) {
				this.encore.clear();
			}
			this.field.render();
			this.setPlaying(this.playing && !this.isReduced(), false);
			this.renderToy();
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
					status(localize('unwrapped.ready', "Your VS Code Reflections is ready."));
				}
			} catch (error) {
				if (!isCancellationError(error) && !scan.token.isCancellationRequested) {
					this.logService.error('[Unwrapped] History scan failed.');
					this.state.set({ kind: 'error' }, undefined);
					status(localize('unwrapped.loadFailed', "VS Code Reflections could not read local history. Use Refresh to try again."));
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
				this.showMessage('loading', localize('unwrapped.loading.title', "Looking back on your year…"), localize('unwrapped.scanning', "Reading history on this device…"));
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
			const chatEnabled = this.contextKeyService.contextMatchesRules(ChatContextKeys.enabled);
			const chapters = unwrappedChapters(state.history.snapshot, state.history.github, state.history.blobby, { suggestChat: chatEnabled });
			this.pages = unwrappedStoryPages(state.history, chapters);
			// Every load, including Refresh, deals the quotes out again.
			this.quotes = unwrappedQuotesForPages(this.pages.map(page => page.id), unwrappedQuotes().filter(quote => chatEnabled || !quote.ai), this.quoteRandom);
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
		this.field.freeze(frozen);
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
		this.field?.setVisible(visible);
		if (!visible) {
			this.pauseTimer();
			this.encore.clear();
		} else if (this.current) {
			// Hiding the editor drops the progress animation, so draw it again from where the timer stopped.
			this.relayoutScene();
			this.renderSegments((this.current.page.duration ?? 0) - this.remaining);
			this.scheduleAutoplay();
			if (this.current.page.kind === 'finale' && !this.isReduced() && !this.frozen) {
				this.scheduleEncore();
			}
		}
	}

	/** Lays the artwork out again once the page can be measured, for pages rendered while the view was detached. */
	private relayoutScene(): void {
		const current = this.current;
		if (!current?.text.offsetParent) {
			return;
		}
		const layout = this.sceneLayout(current.page, current.text);
		if (layout.top === current.layout.top && layout.bottom === current.layout.bottom) {
			return;
		}
		const scene = current.page.scene(layout);
		this.current = { ...current, layout, scene };
		this.field.show(scene, true);
	}

	private isReduced(): boolean {
		return this.frozen || this.accessibilityService.isMotionReduced();
	}

	private trackFocus(root: HTMLElement): void {
		const focused = UnwrappedFocused.bindTo(this.contextKeyService);
		const tracker = this._register(DOM.trackFocus(root));
		this._register(tracker.onDidFocus(() => {
			focused.set(true);
			focusedView = this;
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
			if (focusedView === this) {
				focusedView = undefined;
			}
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

	/** The loading, empty and error states: the gift itself, waiting, with a line of status on its panel. */
	private showMessage(state: UnwrappedGiftState, title: string, caption: string): void {
		this.pages = [];
		this.setPlaying(false, false);
		const page: IUnwrappedPage = {
			id: state === 'loading' ? 'loading' : 'empty', kind: 'gift', accent: 'blue',
			eyebrow: this.title.get(), title, caption,
			scene: layout => unwrappedGiftScene(state, layout),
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
		const from = this.current?.page;
		const leavingGift = from?.kind === 'gift' && this.pages[index]?.kind === 'intro';
		if (leavingGift) {
			this.unwrap();
		}
		const forward = index > this.index;
		this.index = index;
		this.renderPage(this.pages[index], how, from, forward);
		if (how === 'keyboard' || how === 'button') {
			this.current?.heading.focus();
		}
		if (how === 'auto' || how === 'pointer') {
			const page = this.pages[index];
			status(localize('unwrapped.pageShown', "Page {0} of {1}: {2}", index + 1, this.pages.length, page.title));
		}
	}

	/** The ribbon snaps off, confetti fires from both corners, and the box's own bits fountain up into the year. */
	private unwrap(): void {
		if (this.isReduced()) {
			return;
		}
		const center = { x: unwrappedCardWidth / 2, y: unwrappedCardHeight * 0.36 };
		this.field.shatter(isUnwrappedRibbon, center, 0.4, { hide: 5000, bounce: 0.3 });
		this.field.burst(center.x, center.y, 70, ['gold', 'accent', 'purple', 'green', 'orange'], { speed: 0.42, up: 0.22 });
		this.cannons(150, 70);
		// A delay on the animation itself, since turning to the next page clears the page's timers.
		this.shake(0.7, 120);
	}

	/** Confetti made of bits from both bottom corners of the card. */
	private cannons(delay: number, count: number): void {
		const y = unwrappedCardHeight - 16;
		this.field.cannon(10, y, -1.08, count, celebrationTones, { delay });
		this.field.cannon(unwrappedCardWidth - 10, y, -2.06, count, celebrationTones, { delay });
	}

	/** Shakes the card, from a nudge (0.3) to a thump (1). */
	private shake(strength = 0.5, delay = 0): void {
		if (this.isReduced()) {
			return;
		}
		const d = 2 + 6 * strength;
		this.frame.animate([
			{ transform: 'translate(0, 0)' },
			{ transform: `translate(${-d}px, ${d * 0.5}px)` },
			{ transform: `translate(${d * 0.8}px, ${-d * 0.4}px)` },
			{ transform: `translate(${-d * 0.5}px, ${d * 0.3}px)` },
			{ transform: `translate(${d * 0.25}px, 0)` },
			{ transform: 'translate(0, 0)' },
		], { duration: 260 + 140 * strength, delay, easing: 'ease-out' });
	}

	/** Runs a callback after a delay, unless the page changes first. */
	private later(ms: number, callback: () => void): void {
		const targetWindow = DOM.getWindow(this.card);
		const store = this.pageStore;
		const timer = toDisposable(() => {
			targetWindow.clearTimeout(handle);
			store.delete(timer);
		});
		const handle = targetWindow.setTimeout(() => {
			// Leave the store as it fires, so a page that stays open for long does not collect spent timers.
			timer.dispose();
			callback();
		}, ms);
		store.add(timer);
	}

	/** How the artwork arrives: bits fly from one page's art into the next, fall away, or sweep through. */
	private enterScene(page: IUnwrappedPage, scene: IUnwrappedScene, layout: IUnwrappedSceneLayout, how: 'init' | 'pointer' | 'keyboard' | 'button' | 'auto', from: IUnwrappedPage | undefined, forward: boolean): void {
		if (how === 'init' || !from || this.isReduced()) {
			this.field.show(scene, how === 'init' && page.kind !== 'gift');
			return;
		}
		if (from.kind === 'gift' && page.kind === 'intro') {
			// The gift's bits fountain up and land as the year.
			this.field.morph(scene, { arc: 170, duration: 1150, stagger: 220 });
			return;
		}
		if (from.kind === 'intro' && forward) {
			this.field.morph(scene, { arc: 40, duration: 1000 });
			return;
		}
		if (page.kind === 'verdict' && forward) {
			// A drumroll: every bit on the card gathers into a ring with a chasing gold arc, then bursts out as the trophy.
			this.field.morph(unwrappedVortexScene(), { gather: true, duration: 700, arc: 0, stagger: 90 });
			this.later(drumroll, () => {
				this.field.morph(scene, { arc: 50, duration: 950, stagger: 120 });
				this.cannons(0, 60);
				this.shake(0.9);
			});
			this.later(drumroll + 650, () => this.field.burst(unwrappedCardWidth / 2, (unwrappedTrophyTop(layout) + 1) * unwrappedCellHeight, 36, ['gold', 'accent'], { speed: 0.3, up: 0.24 }));
			return;
		}
		if ((page.kind === 'next' || page.kind === 'finale') && (from.kind === 'verdict' || from.kind === 'next')) {
			this.field.morph(scene, { arc: 60, duration: 1000 });
			return;
		}
		if (forward) {
			this.field.drop(scene);
		} else {
			this.field.show(scene);
		}
	}

	/** The last page's show: confetti cannons, then a string of fireworks, then one now and then while it stays open. */
	private finaleShow(): void {
		if (this.isReduced()) {
			return;
		}
		// Each launch waits on the page's timers, so leaving the finale early never sets them off over the next page.
		this.later(300, () => this.cannons(0, 80));
		this.later(320, () => this.shake(0.5));
		const rockets: readonly (readonly [number, number, number])[] = [[90, 160, 900], [290, 130, 1250], [190, 90, 1650], [120, 220, 2100], [260, 210, 2450], [190, 150, 2800]];
		rockets.forEach(([x, y, delay], i) => this.later(delay, () => this.field.firework(x, y, { tones: unwrappedFireworkTones[i % unwrappedFireworkTones.length], size: i === 2 ? 96 : 64 })));
		this.scheduleEncore();
	}

	/** Another firework now and then while the finale stays open and visible. */
	private scheduleEncore(): void {
		const targetWindow = DOM.getWindow(this.card);
		const handle = targetWindow.setTimeout(() => {
			if (this.isReduced()) {
				return;
			}
			this.field.firework(70 + Math.random() * (unwrappedCardWidth - 140), 90 + Math.random() * 150, { tones: unwrappedFireworkTones[this.encores++ % unwrappedFireworkTones.length] });
			this.scheduleEncore();
		}, 4800 + Math.random() * 1800);
		this.encore.value = toDisposable(() => targetWindow.clearTimeout(handle));
	}

	/** The page's toy, played from a click at a point on the card, or from the button or keyboard without one. */
	private playToy(at?: IUnwrappedPoint): void {
		const current = this.current;
		const toy = current?.scene.toy;
		if (!current || !toy || this.isReduced() || !this.toyReady()) {
			return;
		}
		if (current.page.id === 'blobby') {
			this.pokeBlobby();
		} else {
			const message = toy.play(this.field, this.effects, this.field.sceneTime, at);
			if (message) {
				status(message);
			}
		}
		// The story waits while you play.
		if (this.playing) {
			this.renderSegments();
			this.scheduleAutoplay(true);
		}
	}

	/** Shows the page's toy, if it has one. With a delay, the hint waits until there is something to play with. */
	private renderToy(delay = 0): void {
		const toy = this.current?.scene.toy;
		this.toyEntrance?.cancel();
		this.toyEntrance = undefined;
		this.toyReadyAt = 0;
		this.toyButton.hidden = !toy || this.isReduced();
		if (!toy || this.toyButton.hidden) {
			return;
		}
		this.toyIcon.className = ThemeIcon.asClassName(toy.icon);
		this.toyLabel.textContent = this.toyText(toy);
		if (delay > 0) {
			this.toyReadyAt = Date.now() + delay;
			this.toyEntrance = this.toyButton.animate([
				{ opacity: 0, transform: 'translate(-50%, 6px)', visibility: 'hidden' },
				{ opacity: 1, transform: 'translate(-50%, 0)', visibility: 'visible' },
			], { duration: 420, delay, easing: 'cubic-bezier(0.2, 0.7, 0.2, 1)', fill: 'backwards' });
		}
	}

	private toyReady(): boolean {
		return Date.now() >= this.toyReadyAt;
	}

	private toyText(toy: IUnwrappedToy): string {
		const key = toy.key === 'save' ? this.keybindingService.lookupKeybinding('workbench.action.files.save')?.getLabel() : undefined;
		return key ? localize('unwrapped.toy.withKey', "{0} ({1})", toy.label, key) : toy.label;
	}

	private renderPage(page: IUnwrappedPage, how: 'init' | 'pointer' | 'keyboard' | 'button' | 'auto', from?: IUnwrappedPage, forward = true): void {
		// Re-rendering removes whatever had focus in the page or the controls below it, so focus moves to the new page.
		const hadFocus = DOM.isAncestorOfActiveElement(this.pageHost) || DOM.isAncestorOfActiveElement(this.middle) || DOM.isAncestorOfActiveElement(this.toyButton);
		this.pageStore.clear();
		this.encore.clear();
		this.gaming = false;
		this.blobbyAnimation.clear();
		this.reading = false;
		DOM.clearNode(this.pageHost);
		this.card.dataset.page = page.id;
		this.card.dataset.kind = page.kind;
		this.card.dataset.accent = page.accent;
		this.applyPalette();
		this.renderSegments();
		const element = DOM.append(this.pageHost, DOM.$(`.unwrapped-page.${page.kind}`));
		const drumrolling = page.kind === 'verdict' && how !== 'init' && forward && !this.isReduced();
		if (!this.isReduced() && how !== 'init') {
			element.classList.add('entering');
			// The words wait for the drumroll to end.
			element.style.setProperty('--unwrapped-delay', `${drumrolling ? drumroll : 0}ms`);
		}
		const text = DOM.append(element, DOM.$('.unwrapped-text'));
		DOM.append(text, DOM.$('div.unwrapped-eyebrow')).textContent = page.eyebrow;
		const heading = DOM.append(text, DOM.$('h2.unwrapped-title'));
		heading.tabIndex = -1;
		if (page.kind === 'verdict') {
			this.decode(heading, page.title, drumrolling ? drumroll : 0);
		} else {
			this.renderTitle(heading, page.title);
		}
		if (page.value !== undefined) {
			const value = DOM.append(text, DOM.$('div.unwrapped-value'));
			const visible = DOM.append(value, DOM.$('span', { 'aria-hidden': 'true' }));
			DOM.append(value, DOM.$('span.unwrapped-sr-only')).textContent = page.value;
			this.countUp(visible, page);
		}
		let caption: HTMLElement | undefined;
		if (page.caption) {
			caption = DOM.append(text, DOM.$('p.unwrapped-caption'));
			caption.textContent = page.caption;
		}
		if (page.note) {
			DOM.append(text, DOM.$('p.unwrapped-note')).textContent = page.note;
		}
		// The artwork draws these figures, but it is hidden from screen readers.
		const details = page.chapter ? unwrappedChapterDetails(page.chapter) : [];
		if (details.length) {
			const list = DOM.append(text, DOM.$('ul.unwrapped-sr-only'));
			for (const line of details) {
				DOM.append(list, DOM.$('li')).textContent = line;
			}
		}
		if (page.stats?.length) {
			const list = DOM.append(text, DOM.$(page.kind === 'finale' ? 'dl.unwrapped-stats' : 'ul.unwrapped-evidence'));
			for (const stat of page.stats) {
				if (page.kind === 'finale') {
					const row = DOM.append(list, DOM.$('div'));
					DOM.append(row, DOM.$('dt')).textContent = stat.label;
					DOM.append(row, DOM.$('dd')).textContent = stat.value;
				} else {
					const item = DOM.append(list, DOM.$('li'));
					item.setAttribute('aria-label', stat.text);
					DOM.append(item, DOM.$('strong', { 'aria-hidden': 'true' })).textContent = stat.value;
					DOM.append(item, DOM.$('span', { 'aria-hidden': 'true' })).textContent = stat.label;
				}
			}
		}
		if (page.steps?.length) {
			const list = DOM.append(text, DOM.$('ul.unwrapped-next'));
			for (const step of page.steps) {
				const link = DOM.append(DOM.append(list, DOM.$('li')), DOM.$<HTMLAnchorElement>('a'));
				link.href = step.link;
				DOM.append(link, DOM.$('strong')).textContent = step.title;
				DOM.append(link, DOM.$('span')).textContent = step.detail;
				this.pageStore.add(DOM.addDisposableListener(link, DOM.EventType.CLICK, e => {
					DOM.EventHelper.stop(e, true);
					this.openerService.open(URI.parse(step.link), { openExternal: true }).catch(error => this.logService.error(error));
				}));
			}
		}
		if (page.kind === 'finale') {
			const sign = DOM.append(text, DOM.$('.unwrapped-sign'));
			const logo = DOM.append(sign, DOM.$<HTMLImageElement>('img.unwrapped-logo', { alt: '' }));
			logo.src = this.logoUrl();
			DOM.append(sign, DOM.$('span')).textContent = unwrappedShareHashtag;
		}
		this.renderActions(text, page);

		// The artwork fills what the text leaves free.
		const layout = this.sceneLayout(page, text);
		const scene = page.scene(layout);
		this.current = { page, text, heading, caption, layout, scene };
		this.field.setFloor(scene.toy ? toyFloor : undefined);
		this.enterScene(page, scene, layout, how, from, forward);
		this.renderBlobby(page);
		this.renderBelow(page);
		this.renderToy(how === 'init' ? 0 : (drumrolling ? drumroll : 0) + toyDelay);
		this.readout.textContent = '';
		this.card.classList.remove('reading');
		if (hadFocus) {
			// An automatic turn is announced on its own, so focus waits on the story instead of reading the heading again.
			(how === 'auto' ? this.root : heading).focus();
		}
		if (page.kind === 'finale' && how !== 'init') {
			this.finaleShow();
		}
		this.scheduleAutoplay(true);
	}

	private sceneLayout(page: IUnwrappedPage, text: HTMLElement): IUnwrappedSceneLayout {
		const chromeRows = 5;
		switch (page.kind) {
			case 'gift':
			case 'intro': {
				const textTop = Math.floor(text.offsetTop / unwrappedCellHeight);
				return { top: chromeRows + 1, bottom: Math.max(chromeRows + 12, textTop - 1) };
			}
			case 'finale':
				// The frame stops short of the card's foot, where the toy's hint goes.
				return { top: chromeRows, bottom: unwrappedRows - 3 };
			default: {
				const textBottom = Math.ceil((text.offsetTop + text.offsetHeight) / unwrappedCellHeight);
				return { top: Math.min(unwrappedRows - 14, textBottom + 1), bottom: unwrappedRows - 3 };
			}
		}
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

	/** Shows the quote when there is one and room for it, and centers the card and the quote as a pair. */
	private updateQuoteVisibility(): void {
		const shown = this.quoteRoom && this.quoteAside.classList.contains('has-quote');
		this.quoteAside.hidden = !shown;
		this.root.classList.toggle('with-quote', shown);
	}

	/** The page's note from the team, beside the card. Loading, empty and error states have none. */
	private renderQuote(page: IUnwrappedPage): void {
		const quote = this.pages[this.index] === page ? this.quotes[this.index] : undefined;
		const aside = this.quoteAside;
		DOM.clearNode(aside);
		aside.classList.toggle('has-quote', !!quote);
		this.updateQuoteVisibility();
		if (!quote) {
			return;
		}
		const figure = DOM.append(aside, DOM.$('figure'));
		DOM.append(figure, DOM.$('div.unwrapped-quote-eyebrow', { 'aria-hidden': 'true' })).textContent = localize('unwrapped.quote.eyebrow', "From the VS Code team");
		DOM.append(DOM.append(figure, DOM.$('blockquote')), DOM.$('p')).textContent = quote.text;
		const caption = DOM.append(figure, DOM.$('figcaption'));
		caption.setAttribute('aria-label', unwrappedQuoteAttribution(quote));
		const avatar = DOM.append(caption, DOM.$('.unwrapped-quote-avatar', { 'aria-hidden': 'true' }));
		const initials = () => {
			DOM.clearNode(avatar);
			avatar.textContent = quote.name.split(/\s+/).filter(Boolean).map(word => word[0]).slice(0, 2).join('').toLocaleUpperCase();
		};
		if (quote.placeholder) {
			initials();
		} else {
			const image = DOM.append(avatar, DOM.$<HTMLImageElement>('img', { alt: '' }));
			image.referrerPolicy = 'no-referrer';
			this.pageStore.add(DOM.addDisposableListener(image, 'error', initials));
			// GitHub redirects a profile's `.png` to that account's current avatar.
			image.src = `https://github.com/${encodeURIComponent(quote.handle)}.png?size=96`;
		}
		const who = DOM.append(caption, DOM.$('.unwrapped-quote-who'));
		DOM.append(who, DOM.$('strong', { 'aria-hidden': 'true' })).textContent = quote.name;
		DOM.append(who, DOM.$('span', { 'aria-hidden': 'true' })).textContent = quote.role;
		DOM.append(who, DOM.$('span', { 'aria-hidden': 'true' })).textContent = `@${quote.handle}`;
	}

	private renderBelow(page: IUnwrappedPage): void {
		this.renderQuote(page);
		const first = this.pages.length === 0 || this.index === 0;
		this.previousButton.disabled = !this.pages.length || this.index === 0;
		this.nextButton.disabled = !this.pages.length || this.index >= this.pages.length - 1;
		this.playButton.element.hidden = !this.pages.length || page.kind === 'gift' || page.kind === 'finale';
		DOM.clearNode(this.middle);
		DOM.clearNode(this.links);
		this.middle.classList.toggle('share', page.kind === 'finale');
		if (page.kind === 'finale') {
			this.renderShare();
			return;
		}
		if (page.kind !== 'gift' && this.state.get().kind === 'ready') {
			this.renderPageShare(page);
		}
		const learnMore = page.chapter?.learnMore;
		if (learnMore) {
			const link = DOM.append(this.links, DOM.$<HTMLAnchorElement>('a.unwrapped-learn-more'));
			link.href = learnMore.link;
			link.textContent = learnMore.label;
			this.pageStore.add(DOM.addDisposableListener(link, DOM.EventType.CLICK, e => {
				DOM.EventHelper.stop(e, true);
				this.openerService.open(URI.parse(learnMore.link), { openExternal: true }).catch(error => this.logService.error(error));
			}));
		} else if (first || page.kind === 'intro') {
			DOM.append(this.links, DOM.$('p.unwrapped-hint')).textContent = localize('unwrapped.hint', "Click the right side to go forward and the left side to go back. Arrow keys work too.");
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
		// The image waits for the logo, so a quick share still matches the card. A logo that fails to load is left out.
		const exportImage = async () => {
			await logo.decode().catch(() => undefined);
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
			void this.clipboardService.writeImage(exportImage().then(canvas => this.imageExport.encode(canvas))).then(() => status(localize('unwrapped.imageCopied', "Image copied.")), error => this.notificationService.error(error));
		});
		copy.element.classList.add('unwrapped-share-primary');
		this.button(this.middle, localize('unwrapped.share.save', "Save Image..."), this.pageStore, () => {
			void exportImage().then(canvas => this.imageExport.save(canvas, unwrappedExportFileName(history.snapshot.year))).catch(error => this.notificationService.error(error));
		}, { secondary: true });
		this.button(this.middle, localize('unwrapped.share.copyText', "Copy Text"), this.pageStore, () => {
			void this.clipboardService.writeText(unwrappedShareCaption(history.snapshot)).then(() => status(localize('unwrapped.textCopied', "Text copied.")), error => this.notificationService.error(error));
		}, { secondary: true });
		this.button(this.middle, localize('unwrapped.replay', "Replay"), this.pageStore, () => this.restart(), { secondary: true });
	}

	/** Copy Image and Save Image for any story page, drawn from the page's settled artwork and the words it shows. */
	private renderPageShare(page: IUnwrappedPage): void {
		const state = this.state.get();
		if (state.kind !== 'ready') {
			return;
		}
		const year = state.history.snapshot.year;
		const logo = this.shareLogo();
		// The buttons go with the page, so the current page is this one. It is read before anything waits.
		const exportImage = async () => {
			const current = this.current;
			if (current?.page !== page) {
				throw new Error('Only the current page can be exported');
			}
			const scene = current.scene;
			const text = this.pageImageText(page, current.text);
			await logo.decode().catch(() => undefined);
			const canvas = DOM.$<HTMLCanvasElement>('canvas');
			renderUnwrappedPageImage(canvas, {
				brand: this.title.get(),
				palette: this.palette(page.accent),
				background: this.cardBackground(),
				logo,
				scene,
				text,
			});
			return canvas;
		};
		const host = DOM.append(this.middle, DOM.$('.unwrapped-page-share'));
		this.iconButton(host, Codicon.copy, localize('unwrapped.share.copyPageImage', "Copy Page Image"), () => {
			if (this.playing) {
				this.setPlaying(false, false);
			}
			// Hand over the pending image so the write starts during the click, which some browsers require.
			void this.clipboardService.writeImage(exportImage().then(canvas => this.imageExport.encode(canvas))).then(() => status(localize('unwrapped.imageCopied', "Image copied.")), error => this.notificationService.error(error));
		});
		this.iconButton(host, Codicon.save, localize('unwrapped.share.savePageImage', "Save Page Image..."), () => {
			// The story stays on this page while the save dialog is open.
			if (this.playing) {
				this.setPlaying(false, false);
			}
			void exportImage().then(canvas => this.imageExport.save(canvas, unwrappedExportFileName(year, page.id))).catch(error => this.notificationService.error(error));
		});
	}

	private iconButton(parent: HTMLElement, icon: ThemeIcon, label: string, action: () => void): void {
		const button = this.pageStore.add(new Button(parent, { ...defaultButtonStyles, secondary: true, supportIcons: true, title: label, ariaLabel: label }));
		button.label = `$(${icon.id})`;
		button.element.classList.add('unwrapped-icon-button');
		this.pageStore.add(button.onDidClick(action));
	}

	/**
	 * The page's visible words, one entry per laid-out line, in card pixels. Screen-reader-only text and buttons are
	 * left out. Numbers that count up and the reveal's scrambled title are drawn as they end.
	 */
	private pageImageText(page: IUnwrappedPage, root: HTMLElement): IUnwrappedImageText[] {
		const targetWindow = DOM.getWindow(root);
		const cardRect = this.card.getBoundingClientRect();
		const scale = cardRect.width / unwrappedCardWidth || 1;
		const lines: IUnwrappedImageText[] = [];
		const walker = targetWindow.document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
		const range = targetWindow.document.createRange();
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			const parent = node.parentElement;
			if (!parent || parent.closest('.unwrapped-sr-only, .unwrapped-action, button') || !node.textContent?.trim()) {
				continue;
			}
			const style = targetWindow.getComputedStyle(parent);
			if (style.visibility === 'hidden' || style.display === 'none') {
				continue;
			}
			const shown = node.textContent;
			// The count-up and the reveal change their text as they play; the image shows where they end.
			const final = parent.parentElement?.classList.contains('unwrapped-value') && page.value !== undefined
				? page.value
				: page.kind === 'verdict' && parent.parentElement?.classList.contains('unwrapped-title') && shown.length === page.title.length ? page.title : shown;
			const font = { fontStyle: style.fontStyle, fontWeight: style.fontWeight, fontSize: parseFloat(style.fontSize), fontFamily: style.fontFamily, color: style.color, letterSpacing: parseFloat(style.letterSpacing) || 0 };
			const upper = (text: string) => style.textTransform === 'uppercase' ? text.toLocaleUpperCase() : text;
			if (final !== shown && final.length !== shown.length) {
				range.selectNodeContents(node);
				const rect = range.getBoundingClientRect();
				lines.push({ ...font, text: upper(final), x: (rect.left - cardRect.left) / scale, y: (rect.top + rect.height / 2 - cardRect.top) / scale });
				continue;
			}
			// Wrapped text is split where the page breaks its lines.
			let start = 0;
			let top: number | undefined;
			let left = 0;
			let middle = 0;
			const flush = (end: number) => {
				const text = final.slice(start, end).trim();
				if (text && top !== undefined) {
					lines.push({ ...font, text: upper(text), x: left, y: middle });
				}
			};
			for (let i = 0; i < shown.length; i++) {
				range.setStart(node, i);
				range.setEnd(node, i + 1);
				const rect = range.getBoundingClientRect();
				if (!rect.width && !rect.height) {
					continue;
				}
				if (top === undefined || Math.abs(rect.top - top) > rect.height / 2) {
					flush(i);
					start = i;
					top = rect.top;
					left = (rect.left - cardRect.left) / scale;
					middle = (rect.top + rect.height / 2 - cardRect.top) / scale;
					if (shown[i] === ' ') {
						start = i + 1;
						top = undefined;
					}
				}
			}
			flush(shown.length);
		}
		range.detach();
		return lines;
	}

	/** Draws the progress segments; `elapsed` starts the current one part way, when a page resumes. */
	private renderSegments(elapsed = 0): void {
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
					fill.style.animationDelay = `${-Math.max(0, Math.min(duration, elapsed))}ms`;
					segment.classList.add('timed');
				} else {
					segment.classList.add('done');
				}
			}
		}
		this.card.classList.toggle('paused', !this.playing || this.held || this.reading || this.gaming);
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
		this.card?.classList.toggle('paused', !this.playing || this.held || this.reading || this.gaming);
		if (!page?.duration || !this.playing || this.held || this.reading || this.gaming || this.index >= this.pages.length - 1) {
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

	/** Reading a detail under the pointer pauses the story, so the page does not turn mid-read. */
	private setReading(reading: boolean): void {
		if (this.reading === reading) {
			return;
		}
		this.reading = reading;
		if (reading) {
			this.pauseTimer();
			this.card.classList.add('paused');
		} else {
			this.scheduleAutoplay();
		}
	}

	private registerPointer(card: HTMLElement): void {
		const toCard = (e: PointerEvent | MouseEvent) => {
			const rect = card.getBoundingClientRect();
			return { x: (e.clientX - rect.left) / this.scale, y: (e.clientY - rect.top) / this.scale };
		};
		const interactive = (target: EventTarget | null) => DOM.isHTMLElement(target) && !!target.closest('button, a, .unwrapped-action');
		this._register(DOM.addDisposableListener(card, DOM.EventType.POINTER_MOVE, (e: PointerEvent) => {
			const point = toCard(e);
			this.field.setPointer(point.x, point.y);
		}));
		this._register(DOM.addDisposableListener(card, DOM.EventType.POINTER_LEAVE, () => {
			this.field.setPointer(undefined);
			this.readout.textContent = '';
			this.card.classList.remove('reading');
			this.setReading(false);
		}));
		let suppressClick = false;
		this._register(DOM.addDisposableListener(card, DOM.EventType.POINTER_DOWN, (e: PointerEvent) => {
			if (e.button !== 0 || interactive(e.target)) {
				return;
			}
			suppressClick = false;
			// The card keeps the pointer until it is released, so a hold that ends off the card still ends.
			card.setPointerCapture(e.pointerId);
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
		this._register(DOM.addDisposableListener(card, DOM.EventType.POINTER_UP, () => { suppressClick = release(); }));
		this._register(DOM.addDisposableListener(card, 'pointercancel', () => { release(); }));
		this._register(DOM.addDisposableListener(card, 'lostpointercapture', () => { release(); }));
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
			const game = this.current?.scene.game;
			if (game?.capturesKeys && !this.isReduced()) {
				// A click during a game steers it, and never turns the page out from under it.
				game.point?.(Math.floor(point.x / unwrappedCellWidth), Math.floor(point.y / unwrappedCellHeight));
				return;
			}
			const toy = this.current?.scene.toy;
			if (toy && !this.isReduced() && this.toyReady() && toy.hit(Math.floor(point.x / unwrappedCellWidth), Math.floor(point.y / unwrappedCellHeight))) {
				this.playToy(point);
				return;
			}
			if (page.kind === 'finale') {
				return;
			}
			if (page.kind !== 'gift' && point.x < unwrappedCardWidth * backZone) {
				this.go(this.index - 1, 'pointer');
			} else {
				this.go(this.index + 1, 'pointer');
			}
		}));
	}

	/** The way an arrow key, or W, A, S or D, points a game. */
	private gameDirection(keyCode: KeyCode): IUnwrappedPoint | undefined {
		switch (keyCode) {
			case KeyCode.UpArrow:
			case KeyCode.KeyW:
				return { x: 0, y: -1 };
			case KeyCode.DownArrow:
			case KeyCode.KeyS:
				return { x: 0, y: 1 };
			case KeyCode.LeftArrow:
			case KeyCode.KeyA:
				return { x: -1, y: 0 };
			case KeyCode.RightArrow:
			case KeyCode.KeyD:
				return { x: 1, y: 0 };
		}
		return undefined;
	}

	private onKeyDown(e: KeyboardEvent): void {
		const event = new StandardKeyboardEvent(e);
		if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.keyCode === KeyCode.KeyS && this.current?.scene.toy?.key === 'save' && !this.isReduced()) {
			// On the saves page, saving is the toy.
			DOM.EventHelper.stop(e, true);
			this.playToy();
			return;
		}
		if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey || !this.pages.length) {
			return;
		}
		const onButton = DOM.isHTMLElement(e.target) && !!e.target.closest('button, a, summary, input');
		const game = this.isReduced() ? undefined : this.current?.scene.game;
		if (game) {
			const direction = this.gameDirection(event.keyCode);
			if (game.capturesKeys) {
				// While a game runs, the arrow keys steer and Escape stops it, instead of turning the page.
				if (direction) {
					DOM.EventHelper.stop(e, true);
					game.steer(direction);
					return;
				}
				if (event.keyCode === KeyCode.Escape) {
					DOM.EventHelper.stop(e, true);
					game.stop();
					return;
				}
			} else if (direction && direction.y !== 0 && !onButton) {
				// Left and Right still turn the page; Up and Down start a game and steer it.
				DOM.EventHelper.stop(e, true);
				this.playToy();
				game.steer(direction);
				return;
			}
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
				} else if (!onButton && this.current?.scene.toy && !this.isReduced()) {
					DOM.EventHelper.stop(e, true);
					this.playToy();
					return;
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

	private onDidRenderField(now: number): void {
		const scene = this.current?.scene;
		if (!scene) {
			return;
		}
		const cell = this.field.pointerCell;
		const description = cell ? scene.describe?.(cell.c, cell.r) : undefined;
		if (this.readout.textContent !== (description ?? '')) {
			this.readout.textContent = description ?? '';
		}
		this.card.classList.toggle('reading', !!description);
		this.setReading(!!description);
		if (!this.blobby.hidden && scene.surface) {
			// Blobby rides the wave.
			const column = Math.floor(unwrappedCols * 0.66);
			const top = scene.surface(column, this.field.sceneTime, this.isReduced()) * unwrappedCellHeight;
			const size = this.blobby.offsetHeight || 72;
			this.blobby.style.transform = `translate(${column * unwrappedCellWidth - size / 2}px, ${top - size + 14}px)`;
		}
		void now;
	}

	private renderBlobby(page: IUnwrappedPage): void {
		const show = page.id === 'blobby';
		this.blobby.hidden = !show;
		if (!show) {
			return;
		}
		// Blobby arrives with a jump.
		this.blobbyBusy = true;
		this.blobbyAnimation.value = this.animateBlobby(this.isReduced() ? 'idle' : 'jump', this.blobbyVariant(), 1, () => this.blobbyIdle());
		this.pageStore.add(DOM.addDisposableListener(this.blobby, DOM.EventType.CLICK, e => {
			DOM.EventHelper.stop(e, true);
			this.pokeBlobby();
		}));
	}

	private blobbyVariant(): ChatPetVariant {
		return getChatPetColorVariant(this.chatPetService.color.get());
	}

	private blobbyIdle(): void {
		this.blobbyBusy = false;
		this.blobbyAnimation.value = this.animateBlobby('idle', this.blobbyVariant());
	}

	/** Blobby reacts, bits pop off his head, and his wave swells. */
	private pokeBlobby(): void {
		if (this.blobbyBusy || this.blobby.hidden) {
			return;
		}
		const reaction = blobbyReactions[this.blobbyReaction++ % blobbyReactions.length];
		this.blobbyBusy = true;
		this.blobbyAnimation.value = this.animateBlobby(reaction, this.blobbyVariant(), blobbyReactionPlays[reaction] ?? 1, () => this.blobbyIdle());
		const rect = this.blobby.getBoundingClientRect();
		const cardRect = this.card.getBoundingClientRect();
		this.field.sparks((rect.left + rect.width / 2 - cardRect.left) / this.scale, (rect.top - cardRect.top) / this.scale + 10, ['gold', 'accent']);
		this.current?.scene.toy?.play(this.field, this.effects, this.field.sceneTime);
		status(localize('unwrapped.blobby.reacted', "Blobby reacts."));
	}

	/**
	 * Plays one of Blobby's sprite animations with its own frame timings, the way the chat pet does. Steps can reuse
	 * sheet frames, so each step looks its frame up in the sheet. Calls `onDone` after `plays` runs.
	 */
	private animateBlobby(state: ChatPetState, variant: ChatPetVariant, plays = Infinity, onDone?: () => void): IDisposable {
		const sprite = this.blobby;
		const sources = getChatPetSpriteSources(variant)[state];
		const source = this.isReduced() ? sources.reducedMotion : sources.animated;
		const size = 72;
		const frameHeight = source.frameHeight ?? source.frameWidth;
		const scale = size / frameHeight * blobbyScale;
		const show = (step: number) => {
			const frame = source.frameIndices?.[step] ?? step;
			sprite.style.backgroundPosition = `${-frame * source.frameWidth * scale}px 0`;
		};
		sprite.style.width = `${source.frameWidth * scale}px`;
		sprite.style.height = `${frameHeight * scale}px`;
		sprite.style.backgroundImage = `url(${JSON.stringify(source.url)})`;
		sprite.style.backgroundSize = `${source.frameWidth * source.frameCount * scale}px ${frameHeight * scale}px`;
		show(0);
		const targetWindow = DOM.getWindow(sprite);
		if (source.frameDurations.length <= 1) {
			if (!onDone) {
				return Disposable.None;
			}
			const timeout = targetWindow.setTimeout(onDone, 900);
			return toDisposable(() => targetWindow.clearTimeout(timeout));
		}
		const start = targetWindow.performance.now();
		const iterations = Math.min(plays, source.iterations === Infinity ? plays : source.iterations);
		let timeout: number | undefined;
		const step = () => {
			const frame = getChatPetAnimationFrame(source.frameDurations, targetWindow.performance.now() - start, iterations);
			show(frame.frameIndex);
			if (frame.complete) {
				onDone?.();
				return;
			}
			timeout = targetWindow.setTimeout(step, Math.max(16, frame.nextFrameDelay ?? 100));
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
			} else {
				this.land(target);
			}
		};
		step();
	}

	/** A number lands with a little bounce and a fan of sparks. */
	private land(target: HTMLElement): void {
		target.parentElement?.classList.add('landed');
		const rect = target.getBoundingClientRect();
		const cardRect = this.card.getBoundingClientRect();
		if (rect.width) {
			this.field.sparks((rect.left + rect.width * 0.5 - cardRect.left) / this.scale, (rect.top + rect.height * 0.3 - cardRect.top) / this.scale, ['accent', 'gold'], 11);
		}
	}

	/** Titles arrive a word at a time; each word is its own span so it can pop in. */
	private renderTitle(heading: HTMLElement, title: string): void {
		const words = title.split(' ');
		words.forEach((word, i) => {
			const span = DOM.append(heading, DOM.$('span.unwrapped-word'));
			span.textContent = word;
			span.style.setProperty('--unwrapped-word', String(i));
			if (i < words.length - 1) {
				heading.append(' ');
			}
		});
	}

	/** The reveal: the title scrambles through bits, then each letter resolves through = + * # from left to right. */
	private decode(heading: HTMLElement, title: string, delay = 0): void {
		DOM.append(heading, DOM.$('span.unwrapped-sr-only')).textContent = title;
		const visible = DOM.append(heading, DOM.$('span', { 'aria-hidden': 'true' }));
		if (this.isReduced()) {
			visible.textContent = title;
			return;
		}
		const targetWindow = DOM.getWindow(heading);
		const frame = this.pageStore.add(new MutableDisposable());
		const start = Date.now() + delay;
		const ramp = ['=', '+', '*', '#'];
		const step = () => {
			const elapsed = Date.now() - start;
			// Until the drumroll ends, the title holds its place unseen, so the art under it is laid out where it stays.
			visible.style.visibility = elapsed < 0 ? 'hidden' : '';
			const front = Math.max(0, elapsed - 500) / 45;
			visible.textContent = elapsed < 0 ? title : [...title].map((ch, i) => {
				if (ch === ' ' || i < front - ramp.length) {
					return ch;
				}
				// Just behind the front, a letter steps through the ramp; ahead of it, it is still a bit.
				const k = Math.floor(front - i + ramp.length);
				return k >= 0 && k < ramp.length ? ramp[k] : Math.random() < 0.5 ? '0' : '1';
			}).join('');
			if (front < title.length + ramp.length) {
				frame.value = DOM.scheduleAtNextAnimationFrame(targetWindow, step);
			}
		};
		step();
	}

	private palette(accent: UnwrappedAccent): UnwrappedPalette {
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
			add: charts.green,
			remove: charts.red,
			// High contrast themes still define a strong gold (their warning color), so streaks and trophies keep standing out.
			gold,
			blue: charts.blue,
			purple: charts.purple,
			green: charts.green,
			orange: charts.orange,
			red: charts.red,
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
		const palette = this.palette(accent);
		this.card.style.setProperty('--unwrapped-accent', palette.accent);
		this.field.setPalette(palette);
	}

	private button(parent: HTMLElement, label: string, store: DisposableStore, action: () => void, options: IButtonOptions = {}): Button {
		const button = store.add(new Button(parent, { ...defaultButtonStyles, ...options }));
		button.label = label;
		store.add(button.onDidClick(action));
		return button;
	}

	/** Explains where the recap's data comes from and how each number is calculated. */
	private renderAbout(container: HTMLElement): void {
		const about = DOM.append(container, DOM.$('details.unwrapped-about'));
		DOM.append(about, DOM.$('summary')).textContent = localize('unwrapped.about.title', "How your recap is calculated");
		DOM.append(about, DOM.$('h3')).textContent = localize('unwrapped.about.privacy.heading', "Your data");
		const privacy = DOM.append(about, DOM.$('ul'));
		for (const line of [
			localize('unwrapped.about.privacy.local', "Your recap is calculated on this device from history VS Code already keeps. Nothing is uploaded to build it, and it is cached only in your profile."),
			localize('unwrapped.about.privacy.github', "GitHub stats use public activity only: pull requests and issues in public repositories, found with GitHub search. Private repositories are never counted. They are skipped when you are signed out or offline."),
			localize('unwrapped.about.privacy.content', "Prompts, responses, file contents, file paths, and commit messages are never stored in or shown by the recap. Projects are shown by repository or folder name only."),
			localize('unwrapped.about.privacy.export', "The summary image and text show totals, your top language and your coding personality. They leave out prompts, paths, account details, session titles, and the names of projects, models, skills, and MCP servers."),
			localize('unwrapped.about.privacy.pageExport', "An image of a single page shows exactly what that page shows, which can include the names of projects, models, skills, and MCP servers."),
			localize('unwrapped.about.privacy.avatars', "The notes from the VS Code team beside each page load their authors' profile pictures from GitHub. Nothing about you is sent."),
		]) {
			DOM.append(privacy, DOM.$('li')).textContent = line;
		}
		DOM.append(about, DOM.$('h3')).textContent = localize('unwrapped.about.method.heading', "How the numbers are calculated");
		const method = DOM.append(about, DOM.$('dl'));
		for (const [term, detail] of [
			[localize('unwrapped.about.method.period.term', "Time period"), localize('unwrapped.about.method.period', "Activity from January 1, 2026 until now, in your local time zone. Undated records are left out, and a turn seen twice is counted once.")],
			[localize('unwrapped.about.method.bits.term', "Your year in bits"), localize('unwrapped.about.method.bits', "One row per month and one character per day: a 1 for each day with at least one chat turn and a 0 for each day without. Brighter 1s are busier days, and gold marks your longest streak. Dots are days still ahead.")],
			[localize('unwrapped.about.method.chats.term', "Chats included"), localize('unwrapped.about.method.chats', "Both local editor chats and Copilot sessions are counted, including Copilot CLI, Copilot app, and other local agent harness sessions saved on this device. Deleted chats, chats from other devices, and cloud-only sessions are not included.")],
			[localize('unwrapped.about.method.sessions.term', "Turns, sessions, and active days"), localize('unwrapped.about.method.sessions', "A turn is one request and its response. Sessions are counted if they had a turn this year. Active days are calendar days with at least one turn; your streak is the most consecutive active days.")],
			[localize('unwrapped.about.method.tokens.term', "Tokens"), localize('unwrapped.about.method.tokens', "The total is recorded input plus output tokens, from turns that recorded complete token usage. Cache-read tokens are shown separately and are not added to the total.")],
			[localize('unwrapped.about.method.time.term', "Busiest times and parallel sessions"), localize('unwrapped.about.method.time', "Turns are grouped by the hour and weekday they started. Peak parallel sessions is the most sessions whose completed turns overlapped in time. Longest turn is the longest recorded duration of a completed turn.")],
			[localize('unwrapped.about.method.rankings.term', "Harnesses, models, skills, and MCP servers"), localize('unwrapped.about.method.rankings', "Ranked by the number of turns that used them. A skill counts once per turn. Projects are ranked by number of sessions.")],
			[localize('unwrapped.about.method.editor.term', "Editor and languages"), localize('unwrapped.about.method.editor', "From Local History save times: saves, distinct files saved, active days, and your busiest day. Languages are ranked by distinct files saved.")],
			[localize('unwrapped.about.method.extensions.term', "Extensions"), localize('unwrapped.about.method.extensions', "While a VS Code window is focused, usage is sampled once a minute. Extensions are ranked by the number of days they were active.")],
			[localize('unwrapped.about.method.commits.term', "Commits and lines"), localize('unwrapped.about.method.commits', "Commits by your configured Git author in local repositories, counted once even if they appear in several clones or worktrees. Only commit times and line counts are used. The pile of plus and minus signs is in proportion to the lines you added and removed.")],
			[localize('unwrapped.about.method.github.term', "GitHub"), localize('unwrapped.about.method.github', "Totals are GitHub search result counts for public pull requests you opened and merged, public pull requests opened this year that you reviewed, and public issues you opened. Reviews submitted in another year are included. Top repositories come from up to 100 of your public pull requests.")],
			[localize('unwrapped.about.method.next.term', "Ideas for next year"), localize('unwrapped.about.method.next', "Picked on this device from what your recap shows, such as AI features you haven't tried yet and your top language. Each idea opens documentation or a Marketplace search.")],
			[localize('unwrapped.about.method.texture.term', "The 0s and 1s"), localize('unwrapped.about.method.texture', "Where the bits are only texture, they spell HAPPY CODING! in binary.")],
		]) {
			DOM.append(method, DOM.$('dt')).textContent = term;
			DOM.append(method, DOM.$('dd')).textContent = detail;
		}
	}

	createAccessibleProvider(type: AccessibleViewType): AccessibleContentProvider {
		const previous = DOM.getActiveElement();
		const content = type === AccessibleViewType.Help ? [
			localize('unwrapped.help.orientation', "VS Code Reflections tells the story of your year one page at a time, then suggests where you could go next. It starts with a gift to unwrap. Press Enter or Right Arrow to unwrap it."),
			localize('unwrapped.help.arrows', "Press Right Arrow or Left Arrow for the next or previous page, and Home or End for the first or last page. Focus moves to the new page's heading. The Previous Page and Next Page buttons beside the story do the same."),
			localize('unwrapped.help.autoplay', "Pages turn on their own every few seconds unless reduced motion or a screen reader is active. Press Space or use Pause to stop autoplay, and Play to resume it."),
			localize('unwrapped.help.toy', "Some pages have something to play with, such as racing a ranking or flipping an hourglass, unless reduced motion is on. Press Enter or use the button at the foot of the page to play it. On the saves page, the Save keyboard shortcut plays it too."),
			localize('unwrapped.help.view', "Read the current page, including every figure its artwork draws, in Accessible View with {0}.", '<keybinding:editor.action.accessibleView>'),
			localize('unwrapped.help.share', "Below each page, use Copy Page Image or Save Page Image to share that page as a picture. On the last page, use Copy Image or Save Image to share your year as a picture, Copy Text for a short post, or Replay to start over."),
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
		const available = {
			width: width - 2 * (navWidth + stageGap) - 2 * stagePadding,
			height: height - belowHeight - 2 * stagePadding,
		};
		const scale = Math.max(0.5, Math.min(1.6, available.width / unwrappedCardWidth, available.height / unwrappedCardHeight));
		this.scale = scale;
		this.frame.style.width = `${unwrappedCardWidth * scale}px`;
		this.frame.style.height = `${unwrappedCardHeight * scale}px`;
		this.card.style.transform = `scale(${scale})`;
		this.field.setScale(scale);
		// The quote takes the space beside the stage when there is enough of it. The card and the quote then move left
		// together, so the pair is centered rather than the card alone.
		const rootStyle = DOM.getWindow(this.root).getComputedStyle(this.root);
		const content = width - (parseFloat(rootStyle.paddingLeft) + parseFloat(rootStyle.paddingRight) || 0);
		const side = Math.min(quoteMaxWidth, content - unwrappedCardWidth * scale - 2 * (navWidth + stageGap) - quoteGap);
		this.quoteRoom = side >= quoteMinWidth;
		this.quoteAside.style.width = `${side}px`;
		this.root.style.setProperty('--unwrapped-quote-shift', `${Math.max(0, (side + quoteGap) / 2)}px`);
		this.updateQuoteVisibility();
		this.relayoutScene();
	}

	override dispose(): void {
		this.scan.value?.cancel();
		super.dispose();
	}
}

