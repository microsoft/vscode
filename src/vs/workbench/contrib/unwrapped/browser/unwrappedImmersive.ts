/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/unwrappedImmersive.css';
import * as DOM from '../../../../base/browser/dom.js';
import { status } from '../../../../base/browser/ui/aria/aria.js';
import { ActionBar } from '../../../../base/browser/ui/actionbar/actionbar.js';
import { AnchorAlignment } from '../../../../base/browser/ui/contextview/contextview.js';
import { StandardKeyboardEvent } from '../../../../base/browser/keyboardEvent.js';
import { Action, Separator } from '../../../../base/common/actions.js';
import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { KeyCode } from '../../../../base/common/keyCodes.js';
import { Disposable, DisposableStore, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { FileAccess, Schemas } from '../../../../base/common/network.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { IAccessibilityService } from '../../../../platform/accessibility/common/accessibility.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { CHAT_OPEN_ACTION_ID } from '../../chat/browser/actions/chatActions.js';
import { ChatContextKeys } from '../../chat/common/actions/chatContextKeys.js';
import { aggregateUnwrapped } from '../common/unwrapped.js';
import { UnwrappedLayout, unwrappedLayout, unwrappedLayoutSetting } from '../common/unwrappedConfiguration.js';
import { renderUnwrappedAbout } from './unwrappedAbout.js';
import { unwrappedCardHeight, unwrappedCardWidth } from './unwrappedField.js';
import { IUnwrappedHistory, IUnwrappedHistoryService } from './unwrappedHistory.js';
import { UnwrappedImageExport, unwrappedExportFileName } from './unwrappedImageExport.js';
import { IPondFrame, IPondPalette, IPondRect, PondRgb, PondTone, UnwrappedPond, pondCss, pondPalette, pondWipeSpeed } from './unwrappedPond.js';
import { IUnwrappedPondPage, unwrappedPondMessage, unwrappedPondPages } from './unwrappedPondPages.js';
import { createPondGame } from './unwrappedPondGameRegistry.js';
import { IPondGame, IPondGameRound, PondGameId, PondGameKey, pondGameFor } from './unwrappedPondGames.js';
import { formatUnwrappedNumber, hasUnwrappedActivity, unwrappedChapterDetails, unwrappedChapters } from './unwrappedPresentation.js';
import { IUnwrappedQuote, unwrappedQuoteAttribution, unwrappedQuotes, unwrappedQuotesForPages } from './unwrappedQuotes.js';

type UnwrappedTurn = 'init' | 'pointer' | 'keyboard' | 'button' | 'game';

/** The share of the card, from the left, that goes back a page when clicked. */
const backZone = 0.25;
/** How long how to play shows at the start of your own round, in milliseconds. */
const howToTime = 6000;
/** How long your own round waits for input before it stops by itself, in milliseconds. */
const idleRound = 15000;
/** Room beside the card for the page buttons, and around the stage. */
const navWidth = 32;
const stageGap = 16;
const stagePadding = 20;
/** Glyphs a decoding title cycles through before it settles. */
const decodeGlyphs = '01:.}*=>{<';

interface IPageView {
	readonly page: IUnwrappedPondPage;
	readonly element: HTMLElement;
	readonly text: HTMLElement;
	readonly extra: HTMLElement;
	readonly value: HTMLElement | undefined;
	readonly hint: HTMLElement | undefined;
	readonly heading: HTMLElement;
	readonly caption: HTMLElement | undefined;
}

function toneColor(palette: IPondPalette, tone: number): PondRgb {
	switch (tone) {
		case PondTone.blue: return palette.blue;
		case PondTone.green: return palette.green;
		case PondTone.yellow: return palette.yellow;
		case PondTone.orange: return palette.orange;
		case PondTone.red: return palette.red;
		case PondTone.purple: return palette.purple;
		case PondTone.warm: return palette.warm;
		case PondTone.rim: return palette.rim;
		case PondTone.bright: return palette.fg;
		default: return palette.desc;
	}
}

/**
 * VS Code Reflections: the story of your year on one card, one page at a time. Each page is a few words over a
 * picture drawn from its numbers, with water below that reflects it. Skip a stone across the water to turn the page,
 * or just click. The brand, the controls and a note from the team sit on the card, so a shared image reads as VS Code.
 */
export class UnwrappedImmersive extends Disposable {
	readonly root: HTMLElement;
	private readonly frame: HTMLElement;
	private readonly card: HTMLElement;
	private readonly pond: UnwrappedPond;
	/** The current page's game, and every game made so far. */
	private game: IPondGame;
	private readonly games = new Map<PondGameId, IPondGame>();
	/** The reader's best score in each game. */
	private readonly bests = new Map<PondGameId, number>();
	/** The current press went to the game. */
	private gamePress = false;
	private readonly scan = this._register(new MutableDisposable<CancellationTokenSource>());
	private readonly pageStore = this._register(new DisposableStore());
	private readonly aboutStore = this._register(new MutableDisposable<DisposableStore>());
	private readonly imageExport: UnwrappedImageExport;
	private readonly segments: HTMLElement;
	private readonly brand: HTMLElement;
	private readonly place: HTMLElement;
	private readonly logo: HTMLImageElement;
	private readonly actionBar: ActionBar;
	private readonly copyAction: Action;
	private readonly saveAction: Action;
	private readonly pageHost: HTMLElement;
	private readonly quoteHost: HTMLElement;
	private readonly readout: HTMLElement;
	private readonly toast: HTMLElement;
	/** Which game the page has, and how to play it while you do. */
	private readonly gameLine: HTMLElement;
	/** Until when the page's invitation to play shows, in milliseconds since the epoch. */
	private gameLineUntil = 0;
	/** When your own round started, and when you last gave it input, so how to play shows at the start of a round and
	 * a round left waiting for input stops by itself. */
	private roundStarted = 0;
	private lastGameInput = 0;
	private readonly previousButton: HTMLButtonElement;
	private readonly nextButton: HTMLButtonElement;
	private readonly aboutSheet: HTMLElement;
	private palette: IPondPalette;
	private history: IUnwrappedHistory | undefined;
	private pages: readonly IUnwrappedPondPage[] = [];
	private quotes: readonly IUnwrappedQuote[] = [];
	private index = 0;
	private current: IPageView | undefined;
	private frozen = false;
	private pressed: { x: number; y: number } | undefined;
	/** The page a round was played from, so it only turns that page. */
	private roundPage = -1;
	/** How the reader asked for the next page, while the computer plays the round that turns it. */
	private pendingTurn: UnwrappedTurn | undefined;
	/** The turn that follows a round, after a moment to see how it went. Asking for the next page takes it right away. */
	private readonly scheduledTurn = this._register(new MutableDisposable<{ dispose(): void; run(): void }>());
	/** Numbers counting up and titles decoding on this page, so they can settle at once, such as before a shared image. */
	private settlers: (() => void)[] = [];
	private scale = 1;
	private layoutName: UnwrappedLayout;
	/** The current page's color keys and pictures of the team, kept to recolor them and to draw them into shared images. */
	private swatches: HTMLElement[] = [];
	private avatars: HTMLElement[] = [];
	private images: HTMLImageElement[] = [];
	/** Picks the notes from the team for each recap. Fixtures fix it so the story is the same every time. */
	quoteRandom: () => number = Math.random;

	constructor(
		container: HTMLElement,
		private readonly title: string,
		@IInstantiationService instantiationService: IInstantiationService,
		@IUnwrappedHistoryService private readonly historyService: IUnwrappedHistoryService,
		@IContextKeyService private readonly contextKeyService: IContextKeyService,
		@IClipboardService private readonly clipboardService: IClipboardService,
		@INotificationService private readonly notificationService: INotificationService,
		@ILogService private readonly logService: ILogService,
		@IAccessibilityService private readonly accessibilityService: IAccessibilityService,
		@IThemeService private readonly themeService: IThemeService,
		@IContextMenuService private readonly contextMenuService: IContextMenuService,
		@IOpenerService private readonly openerService: IOpenerService,
		@ICommandService private readonly commandService: ICommandService,
		@IConfigurationService configurationService: IConfigurationService,
	) {
		super();
		this.layoutName = unwrappedLayout(configurationService);
		this.imageExport = instantiationService.createInstance(UnwrappedImageExport);
		const root = this.root = DOM.append(container, DOM.$('section.unwrapped-immersive'));
		root.tabIndex = -1;
		root.setAttribute('aria-label', title);
		root.setAttribute('aria-roledescription', localize('unwrapped.story', "story"));
		root.dataset.layout = this.layoutName;

		const stage = DOM.append(root, DOM.$('.unwrapped-pond-stage'));
		this.previousButton = this.navButton(stage, 'previous', Codicon.chevronLeft, localize('unwrapped.previousPage', "Previous Page"), () => this.go(this.index - 1, 'button'));
		this.frame = DOM.append(stage, DOM.$('.unwrapped-pond-frame'));
		const card = this.card = DOM.append(this.frame, DOM.$('.unwrapped-pond-card'));
		card.style.width = `${unwrappedCardWidth}px`;
		card.style.height = `${unwrappedCardHeight}px`;
		this.nextButton = this.navButton(stage, 'next', Codicon.chevronRight, localize('unwrapped.nextPage', "Next Page"), () => this.go(this.index + 1, 'button'));

		this.pond = this._register(new UnwrappedPond(DOM.append(card, DOM.$('.unwrapped-pond-art', { 'aria-hidden': 'true' })), () => this.isReduced()));
		this.game = this.gameFor('skip');
		this.pond.onWillDraw = () => this.game.tick();
		this.pond.overlay = frame => this.game.paint(frame);
		this.pond.onDidDraw = frame => this.onDidDraw(frame);

		const hud = DOM.append(card, DOM.$('header.unwrapped-pond-hud'));
		this.segments = DOM.append(hud, DOM.$('.unwrapped-pond-segments', { 'aria-hidden': 'true' }));
		const bar = DOM.append(hud, DOM.$('.unwrapped-pond-bar'));
		this.brand = DOM.append(bar, DOM.$('.unwrapped-pond-brand'));
		this.logo = DOM.append(this.brand, DOM.$<HTMLImageElement>('img', { alt: '' }));
		this.logo.src = FileAccess.asBrowserUri('vs/workbench/contrib/unwrapped/browser/media/vscode-icon.svg').toString(true);
		DOM.append(this.brand, DOM.$('span')).textContent = title;
		// Where the page is set, like the caption on a postcard. Its far shore shows it too.
		this.place = DOM.append(this.brand, DOM.$('span.unwrapped-pond-place', { 'aria-hidden': 'true' }));
		const actions = DOM.append(bar, DOM.$('.unwrapped-pond-actions'));
		this.actionBar = this._register(new ActionBar(actions, { ariaLabel: localize('unwrapped.lake.actions', "Reflections") }));
		this.copyAction = this._register(new Action('unwrapped.lake.copyImage', localize('unwrapped.lake.copyImage', "Copy Image"), ThemeIcon.asClassName(Codicon.copy), false, async () => this.copyImage()));
		this.saveAction = this._register(new Action('unwrapped.lake.saveImage', localize('unwrapped.lake.saveImage', "Save Image..."), ThemeIcon.asClassName(Codicon.save), false, async () => this.saveImage()));
		const more = this._register(new Action('unwrapped.lake.more', localize('unwrapped.lake.more', "More Actions..."), ThemeIcon.asClassName(Codicon.ellipsis), true, async () => this.showMore()));
		this.actionBar.push([this.copyAction, this.saveAction, more], { icon: true, label: false });

		this.pageHost = DOM.append(card, DOM.$('.unwrapped-pond-pages'));
		this.quoteHost = DOM.append(card, DOM.$('figure.unwrapped-pond-quote'));
		this.quoteHost.hidden = true;
		this.readout = DOM.append(card, DOM.$('.unwrapped-pond-readout', { 'aria-hidden': 'true' }));
		this.toast = DOM.append(card, DOM.$('.unwrapped-pond-toast', { 'aria-hidden': 'true' }));
		this.gameLine = DOM.append(card, DOM.$('.unwrapped-pond-game-line', { 'aria-hidden': 'true' }));
		this.aboutSheet = DOM.append(card, DOM.$('aside.unwrapped-pond-about'));
		this.aboutSheet.hidden = true;

		this.palette = pondPalette(this.themeService.getColorTheme());
		this.pond.setHorizonCap(this.layoutName === 'postcard' ? 0.54 : undefined);
		this._register(configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(unwrappedLayoutSetting)) {
				this.setLayout(unwrappedLayout(configurationService));
			}
		}));
		this.registerPointer();
		this._register(DOM.addDisposableListener(root, DOM.EventType.KEY_DOWN, e => this.onKeyDown(e)));
		this._register(this.themeService.onDidColorThemeChange(() => this.applyTheme()));
		this._register(this.accessibilityService.onDidChangeReducedMotion(() => {
			this.game.reset();
			if (this.current) {
				this.renderPage(this.current.page, 'init');
			}
			this.pond.requestDraw();
		}));
		this.applyTheme();
		void this.load();
	}

	private gameFor(id: PondGameId): IPondGame {
		let game = this.games.get(id);
		if (!game) {
			game = createPondGame(id, { pond: this.pond, done: round => this.onRoundDone(round) });
			this.games.set(id, game);
		}
		return game;
	}

	/** Switches to a page's game, ending whatever the last one was doing. */
	private useGame(id: PondGameId): void {
		const next = this.gameFor(id);
		if (next !== this.game) {
			this.game.reset();
			this.game.invite = false;
			this.game = next;
		}
	}

	private isReduced(): boolean {
		return this.frozen || this.accessibilityService.isMotionReduced();
	}

	private navButton(parent: HTMLElement, kind: 'previous' | 'next', icon: ThemeIcon, label: string, run: () => void): HTMLButtonElement {
		const button = DOM.append(parent, DOM.$<HTMLButtonElement>(`button.unwrapped-pond-nav.${kind}`));
		button.type = 'button';
		button.setAttribute('aria-label', label);
		button.title = label;
		DOM.append(button, DOM.$(ThemeIcon.asCSSSelector(icon)));
		this._register(DOM.addDisposableListener(button, DOM.EventType.CLICK, e => {
			DOM.EventHelper.stop(e, true);
			run();
		}));
		return button;
	}

	override dispose(): void {
		// A scan that finishes after the story closes must not draw again.
		this.scan.value?.cancel();
		super.dispose();
	}

	private async load(refresh = false): Promise<void> {
		this.scan.value?.cancel();
		const scan = this.scan.value = new CancellationTokenSource();
		this.showMessage('loading', localize('unwrapped.loading.title', "Looking back on your year…"), localize('unwrapped.scanning', "Reading history on this device…"));
		try {
			const result = await this.historyService.read(scan.token, {
				report: count => {
					if (!this.pages.length && this.current?.caption) {
						this.current.caption.textContent = count
							? localize('unwrapped.scanningProgress', "Reading history on this device… {0} chat turns so far.", formatUnwrappedNumber(count))
							: localize('unwrapped.scanning', "Reading history on this device…");
					}
				},
			}, refresh);
			if (scan.token.isCancellationRequested) {
				return;
			}
			const history = this.history = this.withoutAiIfDisabled(result);
			if (!hasUnwrappedActivity(history.snapshot)) {
				this.showMessage('empty', localize('unwrapped.empty', "Your story is still ahead of you."), localize('unwrapped.empty.detail', "We didn't find any activity from {0} on this device. Chats from other devices, deleted chats and cloud sessions aren't included.", history.snapshot.year));
				return;
			}
			this.buildPages(history);
			this.index = 0;
			this.renderPage(this.pages[0], 'init');
			status(localize('unwrapped.ready', "Your VS Code Reflections is ready."));
		} catch (error) {
			if (!isCancellationError(error) && !scan.token.isCancellationRequested) {
				this.logService.error('[Unwrapped] History scan failed.');
				this.showMessage('empty', localize('unwrapped.error.heading', "We couldn't read your history."), localize('unwrapped.error.detail', "Nothing was changed. Use Refresh to try again."));
			}
		}
	}

	/**
	 * Builds the pages for the layout. Today's layout puts a note from the team on every page; the others gather a
	 * few notes on a page of their own, before the summary.
	 */
	private buildPages(history: IUnwrappedHistory): void {
		const chatEnabled = this.contextKeyService.contextMatchesRules(ChatContextKeys.enabled);
		const chapters = unwrappedChapters(history.snapshot, history.github, history.blobby, { suggestChat: chatEnabled });
		const pool = unwrappedQuotes().filter(quote => chatEnabled || !quote.ai);
		if (this.layoutName === 'today') {
			this.pages = unwrappedPondPages(history, chapters);
			this.quotes = unwrappedQuotesForPages(this.pages.map(page => page.id), pool, this.quoteRandom);
			return;
		}
		const preview = unwrappedPondPages(history, chapters);
		const picked = unwrappedQuotesForPages(['team', ...preview.map(page => page.id)], pool, this.quoteRandom);
		const opening = pool.find(quote => quote.first);
		const notes = [...new Set([opening, ...picked].filter((quote): quote is IUnwrappedQuote => !!quote))].slice(0, 3);
		this.pages = unwrappedPondPages(history, chapters, { notes });
		this.quotes = [];
	}

	/** Switches layouts in place, on the same page when it still exists. */
	private setLayout(layout: UnwrappedLayout): void {
		if (layout === this.layoutName) {
			return;
		}
		this.layoutName = layout;
		this.root.dataset.layout = layout;
		this.pond.setHorizonCap(layout === 'postcard' ? 0.54 : undefined);
		if (!this.history || !this.pages.length) {
			return;
		}
		const id = this.pages[this.index]?.id;
		this.buildPages(this.history);
		this.index = Math.max(0, this.pages.findIndex(page => page.id === id));
		this.renderPage(this.pages[this.index], 'init');
	}

	/** People who turned off AI features only see their editor recap. */
	private withoutAiIfDisabled(history: IUnwrappedHistory): IUnwrappedHistory {
		if (this.contextKeyService.contextMatchesRules(ChatContextKeys.enabled)) {
			return history;
		}
		const { year, asOf, editor } = history.snapshot;
		return { ...history, snapshot: { ...aggregateUnwrapped([], year, asOf), editor } };
	}

	/** The loading, empty and error states: calm water and a line of status. */
	private showMessage(id: 'loading' | 'empty', title: string, caption: string): void {
		this.pages = [];
		this.quotes = [];
		this.renderPage(unwrappedPondMessage(id, this.title, title, caption), 'init');
	}

	/** Opens the story on a page, frozen at its settled moment. Used by fixtures and stills. */
	showPage(id: string, frozen = true): boolean {
		const index = this.pages.findIndex(page => page.id === id);
		if (index < 0) {
			return false;
		}
		this.frozen = frozen;
		this.game.reset();
		this.index = index;
		this.renderPage(this.pages[index], 'init');
		return true;
	}

	restart(): void {
		if (this.pages.length) {
			this.index = 0;
			this.renderPage(this.pages[0], 'init');
		}
	}

	setVisible(visible: boolean): void {
		this.pond.setVisible(visible);
	}

	focus(): void {
		(this.current?.heading ?? this.root).focus();
	}

	/** The current page as plain text, for the Accessible View. */
	accessibleText(): string {
		return this.current?.page.text ?? this.root.textContent ?? '';
	}

	accessibleHelp(): string {
		return [
			localize('unwrapped.pond.help.orientation', "VS Code Reflections tells the story of your year one page at a time. Each page has a picture drawn from its numbers, over water that reflects it."),
			localize('unwrapped.lake.help.arrows', "Press Right Arrow or Enter for the next page, Left Arrow for the previous one, and Home or End for the first or last. The Previous Page and Next Page buttons at the sides do the same."),
			localize('unwrapped.pond.help.game', "Unless reduced motion is on, every page has a game that turns it, such as skipping a stone or steering a koi. Press Space, or press on the water, to play it yourself: the arrow keys and Space are the game's while you play, and Escape stops. Win and the page turns; lose and you can try again. Otherwise moving on plays a quick round for you, and pressing again skips ahead. Clicking the left side of the card goes back."),
			localize('unwrapped.lake.help.view', "Read the current page, including every figure its art shows, in Accessible View with {0}.", '<keybinding:editor.action.accessibleView>'),
			localize('unwrapped.lake.help.share', "Copy Image and Save Image at the top share the page as you see it. More Actions has Refresh and how your recap is calculated."),
		].join('\n\n');
	}

	/** Fits the card to the space, between its page buttons, at up to 1.6 times its size. */
	layout(width: number, height: number): void {
		this.root.style.width = `${width}px`;
		this.root.style.height = `${height}px`;
		const available = {
			width: width - 2 * (navWidth + stageGap) - 2 * stagePadding,
			height: height - 2 * stagePadding,
		};
		const scale = this.scale = Math.max(0.5, Math.min(1.6, available.width / unwrappedCardWidth, available.height / unwrappedCardHeight));
		this.frame.style.width = `${unwrappedCardWidth * scale}px`;
		this.frame.style.height = `${unwrappedCardHeight * scale}px`;
		this.card.style.transform = `scale(${scale})`;
		const targetWindow = DOM.getWindow(this.root);
		const style = targetWindow.getComputedStyle(this.card);
		this.pond.setFont(style.getPropertyValue('--monaco-monospace-font').trim(), style.fontFamily || 'system-ui, sans-serif');
		this.pond.layout(unwrappedCardWidth, unwrappedCardHeight, (targetWindow.devicePixelRatio || 1) * scale);
		this.updateGeometry();
	}

	private applyTheme(): void {
		this.palette = pondPalette(this.themeService.getColorTheme());
		this.card.style.backgroundColor = pondCss(this.palette.bg);
		this.card.style.setProperty('--pond-bg', pondCss(this.palette.bg));
		this.pond.setPalette(this.palette);
		if (this.current) {
			for (const swatch of this.swatches) {
				swatch.style.backgroundColor = pondCss(toneColor(this.palette, Number(swatch.dataset.tone)));
			}
		}
	}

	/**
	 * Moves to a page. Going on to the next page plays a quick round of the game first, unless motion is reduced: the
	 * page turns from where the stone goes in. Asking again while it plays turns the page right away.
	 */
	private go(index: number, how: UnwrappedTurn, from?: { x: number; y: number }): void {
		if (!this.pages.length || index < 0 || index >= this.pages.length || index === this.index) {
			return;
		}
		const scheduled = this.scheduledTurn.value;
		if (scheduled && index === this.index + 1) {
			scheduled.run();
			return;
		}
		if (index === this.index + 1 && how !== 'game' && !this.isReduced()) {
			if (this.game.autoPlaying) {
				this.game.finish();
				return;
			}
			if (this.game.state !== 'idle') {
				// Moving on in the middle of your own round ends it.
				this.game.reset();
				this.turn(index, how, from);
				return;
			}
			// An idle game has no round to stop, and may show something the computer's round plays with.
			this.pendingTurn = how;
			this.roundPage = this.index;
			this.game.autoPlay();
			return;
		}
		this.game.reset();
		this.turn(index, how, from);
	}

	private turn(index: number, how: UnwrappedTurn, from?: { x: number; y: number }): void {
		this.scheduledTurn.clear();
		this.game.reset();
		this.roundPage = -1;
		this.pendingTurn = undefined;
		this.root.classList.remove('playing');
		this.index = index;
		this.toast.classList.remove('shown');
		this.renderPage(this.pages[index], how, from ?? this.waterCenter());
		if (how === 'keyboard' || how === 'button') {
			this.current?.heading.focus();
		} else if (how !== 'init') {
			status(localize('unwrapped.pageShown', "Page {0} of {1}: {2}", index + 1, this.pages.length, this.pages[index].title));
		}
	}

	private waterCenter(): { x: number; y: number } {
		const horizon = this.pond.horizonY;
		return { x: unwrappedCardWidth / 2, y: horizon + (unwrappedCardHeight - horizon) * 0.35 };
	}

	private renderPage(page: IUnwrappedPondPage, how: UnwrappedTurn, from?: { x: number; y: number }): void {
		const hadFocus = DOM.isAncestorOfActiveElement(this.pageHost);
		this.pageStore.clear();
		this.settlers = [];
		this.swatches = [];
		this.avatars = [];
		this.images = [];
		const reduced = this.isReduced();
		const previous = this.current?.element;
		const element = DOM.append(this.pageHost, DOM.$('.unwrapped-pond-page'));
		element.setAttribute('role', 'group');
		element.setAttribute('aria-label', page.label);
		element.dataset.page = page.id;
		this.root.dataset.page = page.id;
		const words = DOM.append(element, DOM.$('.unwrapped-pond-words'));
		const text = DOM.append(words, DOM.$('.unwrapped-pond-text'));
		if (page.eyebrow) {
			DOM.append(text, DOM.$('div.unwrapped-pond-eyebrow')).textContent = page.eyebrow;
		}
		const heading = DOM.append(text, DOM.$('h2.unwrapped-pond-title'));
		heading.tabIndex = -1;
		heading.classList.toggle('display', page.value === undefined);
		if (page.decode && !reduced && how !== 'init') {
			const shown = DOM.append(heading, DOM.$('span.unwrapped-pond-decode', { 'aria-hidden': 'true' }));
			DOM.append(heading, DOM.$('span.unwrapped-sr-only')).textContent = page.title;
			this.decode(shown, page.title);
		} else {
			heading.textContent = page.title;
		}
		let caption: HTMLElement | undefined;
		let value: HTMLElement | undefined;
		if (page.value !== undefined) {
			value = DOM.append(text, DOM.$('p.unwrapped-pond-value'));
			const visible = DOM.append(value, DOM.$('span', { 'aria-hidden': 'true' }));
			DOM.append(value, DOM.$('span.unwrapped-sr-only')).textContent = page.value;
			this.countUp(visible, page, how === 'init' || reduced);
		}
		if (page.caption) {
			caption = DOM.append(text, DOM.$('p.unwrapped-pond-caption'));
			caption.textContent = page.caption;
		}
		const extra = DOM.append(words, DOM.$('.unwrapped-pond-extra'));
		this.renderLegend(extra, page);
		this.renderStats(extra, page);
		this.renderSteps(extra, page);
		this.renderNotes(extra, page);
		this.renderAction(extra, page);
		if (page.note) {
			DOM.append(extra, DOM.$('p.unwrapped-pond-note')).textContent = page.note;
		}
		if (page.aside) {
			DOM.append(extra, DOM.$('p.unwrapped-pond-note.unwrapped-pond-private')).textContent = page.aside;
		}
		// The picture draws these figures, but it is hidden from screen readers.
		const details = page.chapter ? unwrappedChapterDetails(page.chapter) : [];
		if (details.length) {
			const list = DOM.append(text, DOM.$('ul.unwrapped-sr-only'));
			for (const line of details) {
				DOM.append(list, DOM.$('li')).textContent = line;
			}
		}
		let hint: HTMLElement | undefined;
		if (page.id === 'opening' && this.pages.length) {
			// Today's layout keeps the hint with the words; the others put it by the stone at the water's edge.
			hint = DOM.append(this.layoutName === 'today' ? text : element, DOM.$('p.unwrapped-pond-hint.unwrapped-pond-private'));
			hint.textContent = this.accessibilityService.isMotionReduced()
				? localize('unwrapped.pond.hint.reduced', "Click or press Right Arrow to begin.")
				: localize('unwrapped.pond.hint', "Skip a stone across the water to begin, or just click.");
		}
		this.current = { page, element, text, extra, value, hint, heading, caption };
		this.place.textContent = page.place ?? '';
		this.useGame(this.pages.length ? pondGameFor(page.id) : 'skip');
		// Every page but the cover, whose hint already invites you, says which game it has for a moment.
		this.gameLineUntil = this.pages.length && page.id !== 'opening' && !reduced ? Date.now() + 4200 : 0;
		this.game.invite = page.id === 'opening' && this.pages.length > 0 && this.layoutName !== 'today';

		const duration = this.pond.show(page.scene, how === 'init' ? undefined : from);
		const horizon = this.pond.horizonY;
		element.style.setProperty('--pond-horizon', `${horizon}px`);
		element.style.setProperty('--pond-horizon-bottom', `${unwrappedCardHeight - horizon}px`);
		if (previous) {
			previous.setAttribute('aria-hidden', 'true');
			previous.inert = true;
			if (duration > 0) {
				previous.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 240, easing: 'ease-out', fill: 'forwards' }).finished.then(() => previous.remove(), () => previous.remove());
			} else {
				previous.remove();
			}
		}
		if (duration > 0 && from) {
			// The words arrive with the ripple that turns the page, from the same point at the same speed.
			const radius = duration / 1000 * pondWipeSpeed;
			element.animate([
				{ clipPath: `circle(0px at ${from.x}px ${from.y}px)` },
				{ clipPath: `circle(${radius}px at ${from.x}px ${from.y}px)` },
			], { duration, easing: 'linear', fill: 'backwards' });
		}
		this.renderQuote();
		this.renderSegments();
		const ready = this.pages.length > 0;
		this.copyAction.enabled = ready;
		this.saveAction.enabled = ready;
		this.previousButton.disabled = !ready || this.index === 0;
		this.nextButton.disabled = !ready || this.index >= this.pages.length - 1;
		this.previousButton.hidden = !ready;
		this.nextButton.hidden = !ready;
		this.readout.classList.remove('visible');
		this.applyTheme();
		this.updateGeometry();
		if (hadFocus) {
			heading.focus();
		}
	}

	/** Notes from the team, each with its author's picture. */
	private renderNotes(parent: HTMLElement, page: IUnwrappedPondPage): void {
		if (!page.notes?.length) {
			return;
		}
		const list = DOM.append(parent, DOM.$('ul.unwrapped-pond-notes'));
		for (const quote of page.notes) {
			const item = DOM.append(list, DOM.$('li'));
			item.appendChild(this.renderAvatar(quote));
			const body = DOM.append(item, DOM.$('figure.unwrapped-pond-quote-body'));
			DOM.append(DOM.append(body, DOM.$('blockquote')), DOM.$('p')).textContent = quote.text;
			const caption = DOM.append(body, DOM.$('figcaption'));
			caption.setAttribute('aria-label', unwrappedQuoteAttribution(quote));
			DOM.append(caption, DOM.$('strong', { 'aria-hidden': 'true' })).textContent = quote.name;
			DOM.append(caption, DOM.$('span', { 'aria-hidden': 'true' })).textContent = quote.role;
		}
	}

	/** A real picture of someone on the team, or their initials when it can't load. */
	private renderAvatar(quote: IUnwrappedQuote): HTMLElement {
		const avatar = DOM.$('.unwrapped-pond-avatar', { 'aria-hidden': 'true' });
		this.avatars.push(avatar);
		const initials = () => {
			DOM.clearNode(avatar);
			avatar.textContent = quote.name.split(/\s+/).filter(Boolean).map(word => word[0]).slice(0, 2).join('').toLocaleUpperCase();
		};
		if (quote.placeholder) {
			initials();
		} else {
			const image = DOM.append(avatar, DOM.$<HTMLImageElement>('img', { alt: '' }));
			this.images.push(image);
			// The avatar host allows any origin to read its images, so a shared image can include the picture.
			image.crossOrigin = 'anonymous';
			image.referrerPolicy = 'no-referrer';
			this.pageStore.add(DOM.addDisposableListener(image, 'error', initials));
			image.src = `https://avatars.githubusercontent.com/${encodeURIComponent(quote.handle)}?size=96`;
		}
		return avatar;
	}

	private renderLegend(parent: HTMLElement, page: IUnwrappedPondPage): void {
		if (!page.legend?.length) {
			return;
		}
		const list = DOM.append(parent, DOM.$('ul.unwrapped-pond-legend'));
		for (const item of page.legend) {
			const row = DOM.append(list, DOM.$('li'));
			const swatch = DOM.append(row, DOM.$('span.unwrapped-pond-swatch', { 'aria-hidden': 'true' }));
			swatch.dataset.tone = String(item.tone);
			this.swatches.push(swatch);
			DOM.append(row, DOM.$('span')).textContent = item.label;
		}
	}

	private renderStats(parent: HTMLElement, page: IUnwrappedPondPage): void {
		if (!page.stats?.length) {
			return;
		}
		const list = DOM.append(parent, DOM.$('dl.unwrapped-pond-stats'));
		list.classList.toggle('row', page.stats.length <= 3);
		for (const stat of page.stats) {
			const item = DOM.append(list, DOM.$('div'));
			DOM.append(item, DOM.$('dt')).textContent = stat.value;
			DOM.append(item, DOM.$('dd')).textContent = stat.label;
		}
	}

	private renderSteps(parent: HTMLElement, page: IUnwrappedPondPage): void {
		if (!page.steps?.length) {
			return;
		}
		const list = DOM.append(parent, DOM.$('ol.unwrapped-pond-steps'));
		for (const { step, tone } of page.steps) {
			const item = DOM.append(list, DOM.$('li'));
			const swatch = DOM.append(item, DOM.$('span.unwrapped-pond-swatch', { 'aria-hidden': 'true' }));
			swatch.dataset.tone = String(tone);
			this.swatches.push(swatch);
			const body = DOM.append(item, DOM.$('div'));
			const link = DOM.append(body, DOM.$<HTMLAnchorElement>('a.unwrapped-pond-link'));
			link.href = step.link;
			link.textContent = step.title;
			this.pageStore.add(DOM.addDisposableListener(link, DOM.EventType.CLICK, e => {
				DOM.EventHelper.stop(e, true);
				this.openerService.open(URI.parse(step.link), { openExternal: true }).catch(error => this.logService.error(error));
			}));
			DOM.append(body, DOM.$('p')).textContent = step.detail;
		}
	}

	private renderAction(parent: HTMLElement, page: IUnwrappedPondPage): void {
		const action = page.chapter?.action;
		if (action?.id !== 'openChat') {
			return;
		}
		const button = DOM.append(parent, DOM.$<HTMLButtonElement>('button.unwrapped-pond-action'));
		button.type = 'button';
		button.textContent = action.label;
		this.pageStore.add(DOM.addDisposableListener(button, DOM.EventType.CLICK, e => {
			DOM.EventHelper.stop(e, true);
			this.commandService.executeCommand(CHAT_OPEN_ACTION_ID).catch(error => this.logService.error(error));
		}));
	}

	/**
	 * Measures where the words landed and tells the picture: texture stays off the words, the subject takes the
	 * largest open stretch of sky, things that stand on the water move clear of words that stand there too, and the
	 * lake reflects any words on the waterline.
	 */
	private updateGeometry(): void {
		const current = this.current;
		if (!this.root.isConnected || !current) {
			return;
		}
		const origin = this.card.getBoundingClientRect();
		const scale = this.scale || 1;
		const targetWindow = DOM.getWindow(this.root);
		const range = targetWindow.document.createRange();
		const toCard = (box: DOMRect): IPondRect => ({ x: (box.left - origin.left) / scale, y: (box.top - origin.top) / scale, width: box.width / scale, height: box.height / scale });
		// The ink of an element rather than its box, so a short line doesn't claim the whole width. Text kept for
		// screen readers only is laid out off to the side, so it doesn't count.
		const ink = (element: Element): IPondRect | undefined => {
			let left = Number.POSITIVE_INFINITY, top = Number.POSITIVE_INFINITY, right = Number.NEGATIVE_INFINITY, bottom = Number.NEGATIVE_INFINITY;
			const add = (box: DOMRect) => {
				if (box.width && box.height) {
					left = Math.min(left, box.left); top = Math.min(top, box.top); right = Math.max(right, box.right); bottom = Math.max(bottom, box.bottom);
				}
			};
			const walker = targetWindow.document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
			for (let node = walker.nextNode(); node; node = walker.nextNode()) {
				if (node.parentElement?.closest('.unwrapped-sr-only') || !node.textContent?.trim()) {
					continue;
				}
				range.selectNodeContents(node);
				for (const box of range.getClientRects()) {
					add(box);
				}
			}
			for (const image of [...this.swatches, ...this.avatars]) {
				if (element.contains(image)) {
					add(image.getBoundingClientRect());
				}
			}
			return right > left ? toCard(new DOMRect(left, top, right - left, bottom - top)) : undefined;
		};
		const inset = (element: Element) => targetWindow.getComputedStyle(element).getPropertyValue('--pond-inset').trim() === '1';
		const width = unwrappedCardWidth;
		const horizon = this.pond.horizonY;
		const calm: IPondRect[] = [];
		const blocks: IPondRect[] = [];
		const anchors = new Map<string, IPondRect>();
		for (const child of [...current.text.children, ...current.extra.children]) {
			if (!DOM.isHTMLElement(child) || child.classList.contains('unwrapped-sr-only')) {
				continue;
			}
			const box = ink(child);
			if (!box) {
				continue;
			}
			calm.push(box);
			if (child.classList.contains('unwrapped-pond-value')) {
				anchors.set('value', box);
			} else if (child.classList.contains('unwrapped-pond-title')) {
				anchors.set('title', box);
			} else if (child.classList.contains('unwrapped-pond-legend')) {
				anchors.set('legend', box);
			}
			if (!inset(child)) {
				blocks.push(box);
			}
		}
		for (const element of current.hint ? [current.hint] : []) {
			const box = ink(element);
			if (box) {
				calm.push(box);
			}
		}
		const notes: IPondRect[] = [];
		if (!this.quoteHost.hidden) {
			for (const child of this.quoteHost.children) {
				const box = ink(child);
				if (box) {
					calm.push(box);
					notes.push(box);
				}
			}
		}
		calm.push(toCard(this.brand.getBoundingClientRect()), toCard(this.actionBar.getContainer().getBoundingClientRect()));
		range.detach();

		// The largest open stretch of sky between the controls and the horizon.
		const skyTop = 52;
		const skyBottom = horizon - 4;
		const spans = blocks.filter(box => box.y < skyBottom && box.y + box.height > skyTop).map(box => [box.y - 8, box.y + box.height + 10]).sort((a, b) => a[0] - b[0]);
		let cursor = skyTop;
		let best = { y: skyTop, height: 0 };
		for (const [start, end] of spans) {
			if (start - cursor > best.height) {
				best = { y: cursor, height: start - cursor };
			}
			cursor = Math.max(cursor, end);
		}
		if (skyBottom - cursor > best.height) {
			best = { y: cursor, height: skyBottom - cursor };
		}
		// Things that stand on the water move clear of words standing there too.
		// When words stand on the water at the left, the whole column of words above them keeps that side.
		const left = (box: IPondRect) => box.x < width * 0.3 && box.y < horizon;
		const stands = blocks.some(box => left(box) && box.y + box.height > horizon - 60);
		const edge = stands ? blocks.filter(box => left(box) && box.y + box.height > horizon - 220).reduce((right, box) => Math.max(right, box.x + box.width), 0) : 0;
		const free = edge ? { left: edge + 10, right: width - 8 } : { left: 12, right: width - 12 };
		const water = blocks.filter(box => box.y >= horizon - 2).reduce((top, box) => Math.min(top, box.y - 10), unwrappedCardHeight);
		// The game line goes at the foot of the largest open stretch of water, clear of any words there.
		const below = [...blocks, ...notes].filter(box => box.y + box.height > horizon).map(box => [box.y - 6, box.y + box.height + 6]).sort((a, b) => a[0] - b[0]);
		let gapTop = horizon + 8;
		let gap = { top: gapTop, bottom: gapTop };
		for (const [start, end] of [...below, [unwrappedCardHeight - 10, unwrappedCardHeight]]) {
			if (start - gapTop > gap.bottom - gap.top) {
				gap = { top: gapTop, bottom: start };
			}
			gapTop = Math.max(gapTop, end);
		}
		// Anchored at the foot of the gap, so a line that wraps grows up into the open water rather than off the card.
		this.gameLine.style.bottom = `${unwrappedCardHeight - gap.bottom + 6}px`;
		const ceiling = blocks.filter(box => box.y + box.height <= horizon - 2 && box.x < free.right && box.x + box.width > free.left).reduce((y, box) => Math.max(y, box.y + box.height + 8), skyTop);
		this.pond.setCalm(calm);
		this.pond.setSafeTop(best.y);
		this.pond.setLayout({
			art: { x: 0, y: best.y, width, height: Math.max(40, best.height) },
			anchorX: (free.left + free.right) / 2,
			anchorSpan: Math.max(20, (free.right - free.left) / 2),
			anchors,
			waterBottom: water,
			ceiling,
			name: this.layoutName,
		});
		this.reflectWords(current, horizon);
	}

	/** Draws the words that stand on the waterline into a canvas, so the lake can reflect them in its own glyphs. */
	private reflectWords(current: IPageView, horizon: number): void {
		const near = (element: HTMLElement | null) => {
			if (!element) {
				return false;
			}
			const origin = this.card.getBoundingClientRect();
			const box = element.getBoundingClientRect();
			const bottom = (box.bottom - origin.top) / (this.scale || 1);
			return bottom > horizon - 110 && bottom <= horizon + 6;
		};
		const value = current.value;
		const targets: [HTMLElement, string][] = [];
		if (value && near(value)) {
			targets.push([value, '#ff0000']);
		}
		if (near(current.heading)) {
			targets.push([current.heading, current.page.value === undefined ? '#ff0000' : '#00ff00']);
		}
		if (!targets.length) {
			this.pond.setWords(undefined);
			return;
		}
		const canvas = DOM.$<HTMLCanvasElement>('canvas');
		const density = 2;
		canvas.width = unwrappedCardWidth * density;
		canvas.height = unwrappedCardHeight * density;
		const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
		const origin = this.card.getBoundingClientRect();
		for (const [element, color] of targets) {
			this.drawText(ctx, element, origin, this.scale || 1, density, current.page, color);
		}
		this.pond.setWords(canvas);
	}

	private renderSegments(): void {
		DOM.clearNode(this.segments);
		this.segments.hidden = this.pages.length < 2;
		this.pages.forEach((_, i) => {
			const segment = DOM.append(this.segments, DOM.$('span'));
			segment.classList.toggle('done', i <= this.index);
		});
	}

	/** The page's note from the team, on the water at the bottom of the card, with its author's picture. */
	private renderQuote(): void {
		const quote = this.pages.length ? this.quotes[this.index] : undefined;
		const host = this.quoteHost;
		DOM.clearNode(host);
		host.hidden = !quote;
		if (!quote) {
			return;
		}
		host.setAttribute('aria-label', localize('unwrapped.quote.label', "From the VS Code team"));
		host.appendChild(this.renderAvatar(quote));
		const body = DOM.append(host, DOM.$('.unwrapped-pond-quote-body'));
		DOM.append(DOM.append(body, DOM.$('blockquote')), DOM.$('p')).textContent = quote.text;
		const caption = DOM.append(body, DOM.$('figcaption'));
		caption.setAttribute('aria-label', unwrappedQuoteAttribution(quote));
		DOM.append(caption, DOM.$('strong', { 'aria-hidden': 'true' })).textContent = quote.name;
		DOM.append(caption, DOM.$('span', { 'aria-hidden': 'true' })).textContent = quote.role;
	}

	private onDidDraw(frame: IPondFrame): void {
		this.updateGameLine();
		const pointer = this.pond.pointer;
		const scene = this.current?.page.scene;
		const readout = this.pressed || this.game.state !== 'idle' || !pointer ? undefined : scene?.describe?.(frame, pointer.x, pointer.y);
		this.readout.classList.toggle('visible', !!readout);
		if (readout) {
			if (this.readout.textContent !== readout.text) {
				this.readout.textContent = readout.text;
			}
			const width = this.readout.offsetWidth;
			const x = Math.max(8, Math.min(unwrappedCardWidth - width - 8, readout.x - width / 2));
			this.readout.style.transform = `translate(${x}px, ${Math.max(56, readout.y - this.readout.offsetHeight)}px)`;
		}
	}

	/** Shows the page's invitation to play for a moment, and how to play while you do. Not while the computer plays. */
	private updateGameLine(): void {
		const game = this.game;
		const now = Date.now();
		const playing = game.state !== 'idle' && !game.autoPlaying;
		if (!playing) {
			this.roundStarted = 0;
		} else if (!this.roundStarted) {
			this.roundStarted = now;
			this.lastGameInput = Math.max(this.lastGameInput, now);
		} else if (now - this.lastGameInput > idleRound) {
			// Nobody is playing: stop the round, so clicks and arrow keys turn pages again.
			game.reset();
			this.roundPage = -1;
			this.root.classList.remove('playing');
			this.roundStarted = 0;
			return;
		}
		const inviting = game.state === 'idle' && now < this.gameLineUntil;
		const teaching = playing && now - this.roundStarted < howToTime;
		// The cover's own hint steps aside while a round plays, so the two never overlap.
		this.root.classList.toggle('in-round', game.state !== 'idle');
		const text = teaching ? game.howTo : inviting ? localize('unwrapped.game.invite', "Press Space to play {0}.", game.name) : '';
		if (text && this.gameLine.textContent !== text) {
			this.gameLine.textContent = text;
		}
		this.gameLine.classList.toggle('visible', !!text);
	}

	private registerPointer(): void {
		const card = this.card;
		const point = (e: PointerEvent) => {
			const box = card.getBoundingClientRect();
			return { x: (e.clientX - box.left) / this.scale, y: (e.clientY - box.top) / this.scale };
		};
		const interactive = (target: EventTarget | null) => DOM.isHTMLElement(target) && !!target.closest('button, a, .unwrapped-pond-hud, .unwrapped-pond-about');
		this._register(DOM.addDisposableListener(card, 'pointerdown', (e: PointerEvent) => {
			if (e.button !== 0 || interactive(e.target) || !this.pages.length) {
				return;
			}
			const at = point(e);
			this.gamePress = false;
			// While the computer plays, a press skips ahead, or goes back on the left of the card.
			if (this.game.autoPlaying) {
				if (at.x < unwrappedCardWidth * backZone && this.index > 0) {
					this.go(this.index - 1, 'pointer', at);
				} else {
					this.game.finish();
				}
				return;
			}
			card.setPointerCapture(e.pointerId);
			// While you play, presses are the game's. Otherwise a press on the water can start a round.
			if (this.game.state === 'playing' || (!this.isReduced() && this.game.canStart(at.x, at.y))) {
				this.gamePress = true;
				this.lastGameInput = Date.now();
				this.game.press(at.x, at.y);
			} else {
				this.pressed = at;
			}
		}));
		this._register(DOM.addDisposableListener(card, 'pointermove', (e: PointerEvent) => {
			const at = point(e);
			if (this.gamePress || this.game.state === 'playing') {
				if (this.gamePress) {
					this.lastGameInput = Date.now();
				}
				this.game.move(at.x, at.y);
			} else if (e.pointerType === 'mouse' && !this.pressed && !interactive(e.target)) {
				this.pond.pointer = at;
				if (this.isReduced()) {
					this.pond.draw();
				}
			}
		}));
		this._register(DOM.addDisposableListener(card, 'pointerup', (e: PointerEvent) => {
			const at = point(e);
			if (this.gamePress) {
				this.gamePress = false;
				const wasIdle = this.roundPage !== this.index;
				const result = this.game.release(at.x, at.y);
				if (result === 'click') {
					this.onClick(at);
				} else if (result === 'play' && wasIdle) {
					this.roundPage = this.index;
					this.pendingTurn = undefined;
					this.root.classList.add('playing');
				}
				return;
			}
			const pressed = this.pressed;
			this.pressed = undefined;
			if (pressed && Math.hypot(at.x - pressed.x, at.y - pressed.y) < 8) {
				this.onClick(at);
			}
		}));
		this._register(DOM.addDisposableListener(card, 'pointercancel', () => {
			this.pressed = undefined;
			if (this.gamePress && this.game.state === 'ready') {
				this.game.reset();
			}
			this.gamePress = false;
		}));
		this._register(DOM.addDisposableListener(card, 'pointerleave', () => {
			this.pond.pointer = undefined;
			if (this.isReduced()) {
				this.pond.draw();
			}
		}));
	}

	/** A click goes back on the left of the card. Elsewhere it plays on to the next page, unless the picture answers it. */
	private onClick(at: { x: number; y: number }): void {
		if (at.x < unwrappedCardWidth * backZone && this.index > 0) {
			this.pond.ripple(at.x, Math.max(at.y, this.pond.horizonY + 8), 0.9);
			this.go(this.index - 1, 'pointer', at);
			return;
		}
		if (this.index >= this.pages.length - 1) {
			const scene = this.current?.page.scene;
			if (!this.isReduced() && scene?.tap?.(at.x, at.y, this.pond.now())) {
				this.pond.requestDraw();
			} else {
				this.pond.ripple(at.x, at.y, 0.9);
			}
			return;
		}
		this.go(this.index + 1, 'pointer', at);
	}

	/**
	 * A round ended. Your own rounds say how they went; a win turns the page from where the round ended, and a loss
	 * keeps you on the page to try again. The computer's rounds always win, and turn the page right away.
	 */
	private onRoundDone(round: IPondGameRound): void {
		this.root.classList.remove('playing');
		const game = this.game;
		if (!round.auto) {
			const best = this.bests.get(game.id) ?? 0;
			const parts = [round.message];
			if (round.score > best) {
				this.bests.set(game.id, round.score);
				if (best > 0) {
					parts.push(localize('unwrapped.game.best', "New best!"));
				}
			}
			if (!round.won && this.index < this.pages.length - 1) {
				parts.push(localize('unwrapped.game.retry', "Try again, or click next to go on."));
			}
			const message = parts.join(' ');
			this.showToast(message, round.x, round.y);
			status(message);
		}
		const how = this.pendingTurn ?? 'game';
		this.pendingTurn = undefined;
		if ((round.auto || round.won) && this.roundPage === this.index && this.index < this.pages.length - 1) {
			const from = { x: round.x, y: round.y };
			const next = this.index + 1;
			const targetWindow = DOM.getWindow(this.root);
			const run = () => {
				if (this.index === next - 1) {
					this.turn(next, how, from);
				}
			};
			const handle = targetWindow.setTimeout(run, round.auto ? 60 : 1100);
			this.scheduledTurn.value = { dispose: () => targetWindow.clearTimeout(handle), run };
		}
		this.roundPage = -1;
	}

	private showToast(message: string, x: number, y: number): void {
		const toast = this.toast;
		toast.textContent = message;
		// Measure from the left edge, so a long message wraps to the card's width rather than to what's left of it.
		toast.style.left = '0px';
		const width = toast.offsetWidth;
		const height = toast.offsetHeight;
		toast.style.left = `${Math.max(22, Math.min(unwrappedCardWidth - width - 22, x - width / 2))}px`;
		toast.style.top = `${Math.max(56, Math.min(unwrappedCardHeight - height - 12, y - height - 24))}px`;
		toast.classList.remove('shown');
		void toast.offsetWidth;
		toast.classList.add('shown');
	}

	private onKeyDown(e: KeyboardEvent): void {
		const event = new StandardKeyboardEvent(e);
		if (!this.aboutSheet.hidden && event.keyCode === KeyCode.Escape) {
			DOM.EventHelper.stop(e, true);
			this.closeAbout();
			return;
		}
		if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey || !this.pages.length || !this.aboutSheet.hidden) {
			return;
		}
		const onControl = DOM.isHTMLElement(e.target) && !!e.target.closest('button, a, input, .monaco-action-bar');
		// While you play, the arrows, Space and Enter are the game's, and Escape stops the round.
		if (this.game.state === 'playing' && !this.game.autoPlaying && !onControl) {
			const key: PondGameKey | undefined = event.keyCode === KeyCode.UpArrow ? 'up' : event.keyCode === KeyCode.DownArrow ? 'down' : event.keyCode === KeyCode.LeftArrow ? 'left' : event.keyCode === KeyCode.RightArrow ? 'right' : event.keyCode === KeyCode.Space || event.keyCode === KeyCode.Enter ? 'action' : undefined;
			if (key && this.game.key(key)) {
				this.lastGameInput = Date.now();
				DOM.EventHelper.stop(e, true);
				return;
			}
			if (event.keyCode === KeyCode.Escape) {
				DOM.EventHelper.stop(e, true);
				this.game.reset();
				this.roundPage = -1;
				this.root.classList.remove('playing');
				return;
			}
		}
		// Space plays this page's game yourself.
		if (event.keyCode === KeyCode.Space && !onControl && this.game.state === 'idle' && !this.isReduced()) {
			DOM.EventHelper.stop(e, true);
			this.roundPage = this.index;
			this.pendingTurn = undefined;
			this.root.classList.add('playing');
			this.lastGameInput = Date.now();
			this.game.start();
			return;
		}
		let target: number | undefined;
		switch (event.keyCode) {
			case KeyCode.RightArrow: target = this.index + 1; break;
			case KeyCode.LeftArrow: target = this.index - 1; break;
			case KeyCode.Home: target = 0; break;
			case KeyCode.End: target = this.pages.length - 1; break;
			case KeyCode.Enter:
				if (!onControl) {
					target = this.index + 1;
				}
				break;
		}
		if (target === undefined || target < 0 || target >= this.pages.length) {
			return;
		}
		DOM.EventHelper.stop(e, true);
		this.go(target, 'keyboard');
	}

	/** Counts a page's number up from zero; values without a number, and stills, show right away. */
	private countUp(target: HTMLElement, page: IUnwrappedPondPage, instant: boolean): void {
		const { amount, value } = page;
		const format = page.format ?? formatUnwrappedNumber;
		if (instant || amount === undefined || !Number.isFinite(amount) || amount <= 0 || value === undefined) {
			target.textContent = value ?? '';
			return;
		}
		const targetWindow = DOM.getWindow(target);
		const frame = this.pageStore.add(new MutableDisposable());
		const start = Date.now();
		const settle = () => {
			frame.clear();
			if (target.textContent !== value) {
				target.textContent = value;
				// The words now take their final room, so the picture and the reflection follow them.
				this.updateGeometry();
			}
		};
		this.settlers.push(settle);
		const step = () => {
			const progress = Math.min(1, (Date.now() - start) / 1300);
			if (progress >= 1) {
				settle();
				return;
			}
			target.textContent = format(Math.round(amount * (1 - Math.pow(1 - progress, 4))));
			frame.value = DOM.scheduleAtNextAnimationFrame(targetWindow, step);
		};
		step();
	}

	/** Resolves a title out of glyphs, left to right, as in Decoding the title. */
	private decode(target: HTMLElement, title: string): void {
		const targetWindow = DOM.getWindow(target);
		const frame = this.pageStore.add(new MutableDisposable());
		const start = Date.now();
		const duration = 900;
		const settle = () => {
			frame.clear();
			if (target.textContent !== title) {
				target.textContent = title;
				this.updateGeometry();
			}
		};
		this.settlers.push(settle);
		const step = () => {
			const progress = Math.min(1, (Date.now() - start) / duration);
			if (progress >= 1) {
				settle();
				return;
			}
			const settled = Math.floor(progress * title.length);
			let shown = title.slice(0, settled);
			for (let i = settled; i < title.length; i++) {
				shown += title[i] === ' ' ? ' ' : decodeGlyphs[Math.floor(Math.random() * decodeGlyphs.length)];
			}
			target.textContent = shown;
			frame.value = DOM.scheduleAtNextAnimationFrame(targetWindow, step);
		};
		step();
	}

	private showMore(): void {
		this.contextMenuService.showContextMenu({
			getAnchor: () => this.actionBar.getContainer(),
			anchorAlignment: AnchorAlignment.RIGHT,
			getActions: () => [
				new Action('unwrapped.lake.refresh', localize('unwrapped.refresh', "Refresh"), undefined, true, async () => this.load(true)),
				new Separator(),
				new Action('unwrapped.lake.about', localize('unwrapped.about.title', "How your recap is calculated"), undefined, true, async () => this.openAbout()),
			],
		});
	}

	/** How the recap is calculated, on a sheet over the card. */
	private openAbout(): void {
		const sheet = this.aboutSheet;
		const store = this.aboutStore.value = new DisposableStore();
		DOM.clearNode(sheet);
		const close = DOM.append(sheet, DOM.$<HTMLButtonElement>('button.unwrapped-pond-about-close'));
		close.type = 'button';
		close.title = localize('unwrapped.lake.closeAbout', "Close");
		close.setAttribute('aria-label', close.title);
		DOM.append(close, DOM.$(ThemeIcon.asCSSSelector(Codicon.close)));
		store.add(DOM.addDisposableListener(close, DOM.EventType.CLICK, () => this.closeAbout()));
		renderUnwrappedAbout(DOM.append(sheet, DOM.$('.unwrapped-pond-about-content')), false);
		sheet.hidden = false;
		sheet.tabIndex = -1;
		this.root.classList.add('reading');
		close.focus();
	}

	private closeAbout(): void {
		this.aboutStore.clear();
		this.aboutSheet.hidden = true;
		this.root.classList.remove('reading');
		this.focus();
	}

	/** The official icon for the shared image. Web builds can serve it from another origin, so it loads with CORS to keep the canvas exportable. */
	private shareLogo(): HTMLImageElement {
		const image = DOM.$<HTMLImageElement>('img');
		const source = FileAccess.asBrowserUri('vs/workbench/contrib/unwrapped/browser/media/vscode-icon.svg');
		image.crossOrigin = source.scheme === Schemas.http || source.scheme === Schemas.https ? 'anonymous' : null;
		image.src = source.toString(true);
		return image;
	}

	/** The card exactly as it looks: the picture, the brand, the words and the note from the team, without the controls. */
	private async renderImage(): Promise<HTMLCanvasElement> {
		for (const settle of this.settlers) {
			settle();
		}
		const page = this.current?.page;
		const logo = this.shareLogo();
		await logo.decode().catch(() => undefined);
		const scale = this.pond.scale;
		const view = this.scale || 1;
		const origin = this.card.getBoundingClientRect();
		const canvas = DOM.$<HTMLCanvasElement>('canvas');
		canvas.width = this.pond.canvas.width;
		canvas.height = this.pond.canvas.height;
		const ctx = canvas.getContext('2d')!;
		this.pond.draw();
		ctx.drawImage(this.pond.canvas, 0, 0);
		const place = (box: DOMRect) => ({ x: (box.left - origin.left) / view * scale, y: (box.top - origin.top) / view * scale, width: box.width / view * scale, height: box.height / view * scale });
		const at = place(this.logo.getBoundingClientRect());
		if (logo.complete && logo.naturalWidth) {
			ctx.drawImage(logo, at.x, at.y, at.width, at.height);
		}
		const avatars = this.images;
		for (const avatar of avatars) {
			if (!avatar.complete || !avatar.naturalWidth || !avatar.getClientRects().length) {
				continue;
			}
			const box = place(avatar.getBoundingClientRect());
			ctx.save();
			ctx.beginPath();
			ctx.arc(box.x + box.width / 2, box.y + box.height / 2, box.width / 2, 0, Math.PI * 2);
			ctx.clip();
			ctx.drawImage(avatar, box.x, box.y, box.width, box.height);
			ctx.restore();
		}
		for (const swatch of this.swatches) {
			const box = place(swatch.getBoundingClientRect());
			ctx.fillStyle = swatch.style.backgroundColor;
			ctx.fillRect(box.x, box.y, box.width, box.height);
		}
		const roots = [this.brand, this.current?.element, this.quoteHost.hidden ? undefined : this.quoteHost].filter((root): root is HTMLElement => !!root);
		for (const root of roots) {
			this.drawText(ctx, root, origin, view, scale, page);
		}
		return canvas;
	}

	/** Draws an element's visible words where they are laid out, one line at a time. */
	private drawText(ctx: CanvasRenderingContext2D, root: HTMLElement, origin: DOMRect, view: number, scale: number, page: IUnwrappedPondPage | undefined, color?: string): void {
		const targetWindow = DOM.getWindow(root);
		const walker = targetWindow.document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
		const range = targetWindow.document.createRange();
		const x = (left: number) => (left - origin.left) / view * scale;
		const y = (top: number) => (top - origin.top) / view * scale;
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			const parent = node.parentElement;
			const shown = node.textContent ?? '';
			if (!parent || parent.closest('.unwrapped-sr-only, button, .unwrapped-pond-private') || !shown.trim()) {
				continue;
			}
			const style = targetWindow.getComputedStyle(parent);
			if (style.visibility === 'hidden' || style.display === 'none') {
				continue;
			}
			ctx.font = `${style.fontStyle} ${style.fontWeight} ${parseFloat(style.fontSize) * scale}px ${style.fontFamily}`;
			ctx.fillStyle = color ?? style.color;
			ctx.textBaseline = 'middle';
			const upper = (text: string) => style.textTransform === 'uppercase' ? text.toLocaleUpperCase() : text;
			// A number that counts up, or a title that decodes, is drawn as it ends.
			const settled = parent.parentElement?.classList.contains('unwrapped-pond-value') ? page?.value : parent.classList.contains('unwrapped-pond-decode') ? page?.title : undefined;
			if (settled !== undefined && settled !== shown) {
				range.selectNodeContents(node);
				const rect = range.getClientRects()[0] ?? range.getBoundingClientRect();
				ctx.fillText(settled, x(rect.left), y(rect.top + rect.height / 2));
				continue;
			}
			let start = 0;
			let top: number | undefined;
			let left = 0;
			let middle = 0;
			const flush = (end: number) => {
				const text = shown.slice(start, end).trim();
				if (text && top !== undefined) {
					ctx.fillText(upper(text), x(left), y(middle));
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
					left = rect.left;
					middle = rect.top + rect.height / 2;
					if (shown[i] === ' ') {
						start = i + 1;
						top = undefined;
					}
				}
			}
			flush(shown.length);
		}
		range.detach();
	}

	private copyImage(): void {
		// Hand over the pending image so the write starts during the click, which some browsers require.
		void this.clipboardService.writeImage(this.renderImage().then(canvas => this.imageExport.encode(canvas))).then(() => status(localize('unwrapped.imageCopied', "Image copied.")), error => this.notificationService.error(error));
	}

	private saveImage(): void {
		const year = this.history?.snapshot.year;
		const id = this.current?.page.id;
		if (year === undefined) {
			return;
		}
		void this.renderImage().then(canvas => this.imageExport.save(canvas, unwrappedExportFileName(year, id))).catch(error => this.notificationService.error(error));
	}
}
