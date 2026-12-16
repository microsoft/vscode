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
import { localize } from '../../../../nls.js';
import { IAccessibilityService } from '../../../../platform/accessibility/common/accessibility.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { buttonBackground, chartsBlue, chartsGreen, chartsOrange, chartsPurple, chartsRed, chartsYellow, descriptionForeground, foreground } from '../../../../platform/theme/common/colorRegistry.js';
import { ColorScheme, isHighContrast } from '../../../../platform/theme/common/theme.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { ChatContextKeys } from '../../chat/common/actions/chatContextKeys.js';
import { aggregateUnwrapped } from '../common/unwrapped.js';
import { renderUnwrappedAbout } from './unwrappedAbout.js';
import { IUnwrappedHistory, IUnwrappedHistoryService } from './unwrappedHistory.js';
import { UnwrappedImageExport, unwrappedExportFileName } from './unwrappedImageExport.js';
import { ILakeFrame, ILakePalette, ILakeRect, LakeOverlay, LakeRgb, UnwrappedLake, lakeMix, lakeRgb, lakeWipeSpeed } from './unwrappedLake.js';
import { ILakeStoneResult, LakeStone } from './unwrappedLakeGames.js';
import { IUnwrappedLakePage, lakeLoadingScene, unwrappedLakePages } from './unwrappedLakeScenes.js';
import { formatUnwrappedNumber, hasUnwrappedActivity, unwrappedChapterDetails, unwrappedChapters } from './unwrappedPresentation.js';
import { IUnwrappedQuote, unwrappedQuoteAttribution, unwrappedQuotes, unwrappedQuotesForPages } from './unwrappedQuotes.js';

type UnwrappedTurn = 'init' | 'pointer' | 'keyboard' | 'button' | 'game';

/** The share of the width, from the left, that goes back a page when clicked. */
const backZone = 0.25;
/** How wide the team member's portrait is, in cells. Its height follows, so it comes out square. */
const portraitColumns = 18;
/** How long the portrait takes to resolve out of the water, in milliseconds. */
const portraitReveal = 900;

interface IPortrait {
	readonly quote: IUnwrappedQuote;
	readonly initials: string;
	readonly start: number;
	/** The picture, one entry per cell: its color and brightness from 0 to 1. Undefined until it loads, or if it can't. */
	cells: { readonly color: LakeRgb; readonly light: number }[] | undefined;
}

interface IPageView {
	readonly page: IUnwrappedLakePage;
	readonly element: HTMLElement;
	readonly text: HTMLElement;
	readonly heading: HTMLElement;
	readonly caption: HTMLElement | undefined;
}

function hash(n: number): number {
	const x = Math.sin(n * 91.3 + 17.1) * 43758.5453;
	return x - Math.floor(x);
}

/**
 * VS Code Reflections as an immersive story that fills the editor: one surface of dense glyphs where every page is
 * drawn over a lake that reflects it. Skip a stone across the water to turn the page, or just click. The brand, the
 * controls and a note from the team live on the same surface, so any screenshot still reads as VS Code.
 */
export class UnwrappedImmersive extends Disposable {
	readonly root: HTMLElement;
	private readonly lake: UnwrappedLake;
	private readonly stone: LakeStone;
	private readonly scan = this._register(new MutableDisposable<CancellationTokenSource>());
	private readonly pageStore = this._register(new DisposableStore());
	private readonly aboutStore = this._register(new MutableDisposable<DisposableStore>());
	private readonly imageExport: UnwrappedImageExport;
	private readonly segments: HTMLElement;
	private readonly brand: HTMLElement;
	private readonly logo: HTMLImageElement;
	private readonly actionBar: ActionBar;
	private readonly copyAction: Action;
	private readonly saveAction: Action;
	private readonly pageHost: HTMLElement;
	private readonly quoteHost: HTMLElement;
	private portraitHost: HTMLElement | undefined;
	private portraitRect: ILakeRect | undefined;
	private portrait: IPortrait | undefined;
	private readonly hint: HTMLElement;
	private readonly readout: HTMLElement;
	private readonly toast: HTMLElement;
	private readonly previousButton: HTMLButtonElement;
	private readonly nextButton: HTMLButtonElement;
	private readonly aboutSheet: HTMLElement;
	private history: IUnwrappedHistory | undefined;
	private pages: readonly IUnwrappedLakePage[] = [];
	private quotes: readonly IUnwrappedQuote[] = [];
	private index = 0;
	private current: IPageView | undefined;
	private frozen = false;
	private pressed: { x: number; y: number } | undefined;
	/** The page a stone was thrown from, so it only turns that page. */
	private throwPage = -1;
	private best = 0;
	private width = 0;
	private height = 0;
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
	) {
		super();
		this.imageExport = instantiationService.createInstance(UnwrappedImageExport);
		const root = this.root = DOM.append(container, DOM.$('section.unwrapped-immersive'));
		root.tabIndex = -1;
		root.setAttribute('aria-label', title);
		root.setAttribute('aria-roledescription', localize('unwrapped.story', "story"));

		const lakeHost = DOM.append(root, DOM.$('.unwrapped-lake', { 'aria-hidden': 'true' }));
		this.lake = this._register(new UnwrappedLake(lakeHost, () => this.isReduced()));
		const targetWindow = DOM.getWindow(container);
		this.stone = new LakeStone(this.lake, () => targetWindow.performance.now(), skips => this.onSkip(skips), result => this.onStoneDone(result));
		this.lake.overlayPainter = (overlay, frame) => {
			this.paintPortrait(overlay, frame);
			this.stone.paint(overlay, frame);
		};
		this.lake.onDidDraw = frame => this.onDidDraw(frame);

		const hud = DOM.append(root, DOM.$('header.unwrapped-lake-hud'));
		this.segments = DOM.append(hud, DOM.$('.unwrapped-lake-segments', { 'aria-hidden': 'true' }));
		const bar = DOM.append(hud, DOM.$('.unwrapped-lake-bar'));
		this.brand = DOM.append(bar, DOM.$('.unwrapped-lake-brand'));
		this.logo = DOM.append(this.brand, DOM.$<HTMLImageElement>('img', { alt: '' }));
		this.logo.src = FileAccess.asBrowserUri('vs/workbench/contrib/unwrapped/browser/media/vscode-icon.svg').toString(true);
		DOM.append(this.brand, DOM.$('span')).textContent = title;
		const actions = DOM.append(bar, DOM.$('.unwrapped-lake-actions'));
		this.actionBar = this._register(new ActionBar(actions, { ariaLabel: localize('unwrapped.lake.actions', "Reflections") }));
		this.copyAction = this._register(new Action('unwrapped.lake.copyImage', localize('unwrapped.lake.copyImage', "Copy Image"), ThemeIcon.asClassName(Codicon.copy), false, async () => this.copyImage()));
		this.saveAction = this._register(new Action('unwrapped.lake.saveImage', localize('unwrapped.lake.saveImage', "Save Image..."), ThemeIcon.asClassName(Codicon.save), false, async () => this.saveImage()));
		const more = this._register(new Action('unwrapped.lake.more', localize('unwrapped.lake.more', "More Actions..."), ThemeIcon.asClassName(Codicon.ellipsis), true, async () => this.showMore()));
		this.actionBar.push([this.copyAction, this.saveAction, more], { icon: true, label: false });

		this.pageHost = DOM.append(root, DOM.$('.unwrapped-lake-pages'));
		this.quoteHost = DOM.append(root, DOM.$('figure.unwrapped-lake-quote'));
		this.quoteHost.hidden = true;
		this.hint = DOM.append(root, DOM.$('p.unwrapped-lake-hint'));
		this.readout = DOM.append(root, DOM.$('.unwrapped-lake-readout', { 'aria-hidden': 'true' }));
		this.toast = DOM.append(root, DOM.$('.unwrapped-lake-toast', { 'aria-hidden': 'true' }));
		this.previousButton = this.navButton('previous', Codicon.chevronLeft, localize('unwrapped.previousPage', "Previous Page"), () => this.go(this.index - 1, 'button'));
		this.nextButton = this.navButton('next', Codicon.chevronRight, localize('unwrapped.nextPage', "Next Page"), () => this.go(this.index + 1, 'button'));
		this.aboutSheet = DOM.append(root, DOM.$('aside.unwrapped-lake-about'));
		this.aboutSheet.hidden = true;

		this.registerPointer();
		this._register(DOM.addDisposableListener(root, DOM.EventType.KEY_DOWN, e => this.onKeyDown(e)));
		this._register(this.themeService.onDidColorThemeChange(() => this.applyTheme()));
		this._register(this.accessibilityService.onDidChangeReducedMotion(() => {
			this.stone.cancel();
			this.renderHint();
			this.lake.requestDraw();
		}));
		this.applyTheme();
		void this.load();
	}

	private isReduced(): boolean {
		return this.frozen || this.accessibilityService.isMotionReduced();
	}

	private navButton(kind: 'previous' | 'next', icon: ThemeIcon, label: string, run: () => void): HTMLButtonElement {
		const button = DOM.append(this.root, DOM.$<HTMLButtonElement>(`button.unwrapped-lake-nav.${kind}`));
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
			const chatEnabled = this.contextKeyService.contextMatchesRules(ChatContextKeys.enabled);
			const chapters = unwrappedChapters(history.snapshot, history.github, history.blobby, { suggestChat: chatEnabled });
			this.pages = unwrappedLakePages(history.snapshot, chapters);
			this.quotes = unwrappedQuotesForPages(this.pages.map(page => page.id), unwrappedQuotes().filter(quote => chatEnabled || !quote.ai), this.quoteRandom);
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

	/** People who turned off AI features only see their editor recap. */
	private withoutAiIfDisabled(history: IUnwrappedHistory): IUnwrappedHistory {
		if (this.contextKeyService.contextMatchesRules(ChatContextKeys.enabled)) {
			return history;
		}
		const { year, asOf, editor } = history.snapshot;
		return { ...history, snapshot: { ...aggregateUnwrapped([], year, asOf), editor } };
	}

	/** The loading, empty and error states: a calm lake with a line of status. */
	private showMessage(id: 'loading' | 'empty', title: string, caption: string): void {
		this.pages = [];
		this.quotes = [];
		this.renderPage({ id, eyebrow: this.title, title, caption, scene: lakeLoadingScene(), text: `${title}\n${caption}` }, 'init');
	}

	/** Opens the story on a page, frozen at its settled moment. Used by fixtures and stills. */
	showPage(id: string, frozen = true): boolean {
		const index = this.pages.findIndex(page => page.id === id);
		if (index < 0) {
			return false;
		}
		this.frozen = frozen;
		this.stone.cancel();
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
		this.lake.setVisible(visible);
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
			localize('unwrapped.lake.help.orientation', "VS Code Reflections tells the story of your year one page at a time, drawn over a lake that reflects it."),
			localize('unwrapped.lake.help.arrows', "Press Right Arrow or Enter for the next page, Left Arrow for the previous one, and Home or End for the first or last. The Previous Page and Next Page buttons at the sides do the same."),
			localize('unwrapped.lake.help.game', "With a mouse or touch, you can also flick a stone up across the water to turn the page, unless reduced motion is on. A click turns the page too: the left side goes back."),
			localize('unwrapped.lake.help.view', "Read the current page, including every figure its art shows, in Accessible View with {0}.", '<keybinding:editor.action.accessibleView>'),
			localize('unwrapped.lake.help.share', "Copy Image and Save Image at the top share the page as you see it. More Actions has Refresh and how your recap is calculated."),
		].join('\n\n');
	}

	layout(width: number, height: number): void {
		this.width = width;
		this.height = height;
		this.root.style.width = `${width}px`;
		this.root.style.height = `${height}px`;
		this.root.classList.toggle('narrow', width < 720);
		this.root.classList.toggle('short', height < 560);
		this.lake.setFont(DOM.getWindow(this.root).getComputedStyle(this.root).fontFamily || 'system-ui, sans-serif');
		this.lake.layout(width, height);
		this.updateGeometry();
	}

	private applyTheme(): void {
		const theme = this.themeService.getColorTheme();
		const color = (id: string, fallback: string) => lakeRgb(theme.getColor(id)?.toString(), lakeRgb(fallback));
		const light = theme.type === ColorScheme.LIGHT || theme.type === ColorScheme.HIGH_CONTRAST_LIGHT;
		const highContrast = isHighContrast(theme.type);
		const fg = color(foreground, light ? '#3b3b3b' : '#cccccc');
		const blue = color(chartsBlue, '#3794ff');
		const brand = highContrast ? fg : color(buttonBackground, '#0078d4');
		const palette: ILakePalette = {
			fg,
			muted: color(descriptionForeground, light ? '#717171' : '#9d9d9d'),
			brand: light ? brand : lakeMix(brand, blue, 0.45),
			blue: highContrast ? fg : blue,
			// Light themes' yellow reads as olive, so gold becomes orange there.
			gold: light ? color(chartsOrange, '#d18616') : lakeMix(color(chartsYellow, '#cca700'), color(chartsOrange, '#d18616'), 0.3),
			purple: color(chartsPurple, '#b180d7'),
			green: color(chartsGreen, '#89d185'),
			orange: color(chartsOrange, '#d18616'),
			red: color(chartsRed, '#f14c4c'),
			water: lakeMix(blue, fg, light ? 0.2 : 0.3),
			glint: lakeMix(fg, blue, light ? 0.5 : 0.15),
			light,
			highContrast,
		};
		this.lake.setPalette(palette);
	}

	private go(index: number, how: UnwrappedTurn, from?: { x: number; y: number }): void {
		if (!this.pages.length || index < 0 || index >= this.pages.length || index === this.index) {
			return;
		}
		this.index = index;
		this.renderPage(this.pages[index], how, from ?? this.waterCenter());
		if (how === 'keyboard' || how === 'button') {
			this.current?.heading.focus();
		} else if (how !== 'init') {
			status(localize('unwrapped.pageShown', "Page {0} of {1}: {2}", index + 1, this.pages.length, this.pages[index].title));
		}
	}

	private waterCenter(): { x: number; y: number } {
		const grid = this.lake.grid;
		return grid ? { x: grid.width / 2, y: grid.horizonY + (grid.height - grid.horizonY) * 0.4 } : { x: this.width / 2, y: this.height * 0.75 };
	}

	private renderPage(page: IUnwrappedLakePage, how: UnwrappedTurn, from?: { x: number; y: number }): void {
		const hadFocus = DOM.isAncestorOfActiveElement(this.pageHost);
		this.pageStore.clear();
		const reduced = this.isReduced();
		const previous = this.current?.element;
		const element = DOM.append(this.pageHost, DOM.$('.unwrapped-lake-page'));
		element.setAttribute('role', 'group');
		element.setAttribute('aria-label', page.title);
		this.root.dataset.page = page.id;
		const text = DOM.append(element, DOM.$('.unwrapped-lake-text'));
		DOM.append(text, DOM.$('div.unwrapped-lake-eyebrow')).textContent = page.eyebrow;
		const heading = DOM.append(text, DOM.$('h2.unwrapped-lake-title'));
		heading.tabIndex = -1;
		heading.textContent = page.title;
		let caption: HTMLElement | undefined;
		if (page.value !== undefined || page.caption) {
			const figure = DOM.append(text, DOM.$('p.unwrapped-lake-figure'));
			if (page.value !== undefined) {
				const value = DOM.append(figure, DOM.$('span.unwrapped-lake-value'));
				const visible = DOM.append(value, DOM.$('span', { 'aria-hidden': 'true' }));
				DOM.append(value, DOM.$('span.unwrapped-sr-only')).textContent = page.value;
				this.countUp(visible, page, how === 'init' || reduced);
			}
			if (page.caption) {
				caption = DOM.append(figure, DOM.$('span.unwrapped-lake-caption'));
				caption.textContent = page.caption;
			}
		}
		if (page.note) {
			DOM.append(text, DOM.$('p.unwrapped-lake-note')).textContent = page.note;
		}
		// The art draws these figures, but it is hidden from screen readers.
		const details = page.chapter ? unwrappedChapterDetails(page.chapter) : [];
		if (details.length) {
			const list = DOM.append(text, DOM.$('ul.unwrapped-sr-only'));
			for (const line of details) {
				DOM.append(list, DOM.$('li')).textContent = line;
			}
		}
		this.current = { page, element, text, heading, caption };

		const duration = this.lake.show(page.scene, how === 'init' ? undefined : from);
		if (previous) {
			previous.setAttribute('aria-hidden', 'true');
			previous.inert = true;
			if (duration > 0) {
				previous.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 280, easing: 'ease-out', fill: 'forwards' }).finished.then(() => previous.remove(), () => previous.remove());
			} else {
				previous.remove();
			}
		}
		if (duration > 0 && from) {
			// The words arrive with the ripple that turns the page, from the same point at the same speed.
			const radius = duration / 1000 * lakeWipeSpeed;
			element.animate([
				{ clipPath: `circle(0px at ${from.x}px ${from.y}px)` },
				{ clipPath: `circle(${radius}px at ${from.x}px ${from.y}px)` },
			], { duration, easing: 'linear', fill: 'backwards' });
		}
		this.renderQuote();
		this.renderHint();
		this.renderSegments();
		const ready = this.pages.length > 0;
		this.copyAction.enabled = ready;
		this.saveAction.enabled = ready;
		this.previousButton.disabled = !ready || this.index === 0;
		this.nextButton.disabled = !ready || this.index >= this.pages.length - 1;
		this.previousButton.hidden = !ready;
		this.nextButton.hidden = !ready;
		this.readout.classList.remove('visible');
		this.updateGeometry();
		if (hadFocus) {
			heading.focus();
		}
	}

	/** Lays the quiet areas behind the words and the art's top edge out again, from where the words really are. */
	private updateGeometry(): void {
		const grid = this.lake.grid;
		if (!grid || !this.root.isConnected) {
			return;
		}
		const origin = this.root.getBoundingClientRect();
		const rect = (element: Element): ILakeRect => {
			const box = element.getBoundingClientRect();
			return { x: box.left - origin.left, y: box.top - origin.top, width: box.width, height: box.height };
		};
		const rects: ILakeRect[] = [];
		const text = this.current?.text;
		let safeTop = grid.cellHeight * 6;
		if (text) {
			for (const child of text.children) {
				if (DOM.isHTMLElement(child) && !child.classList.contains('unwrapped-sr-only')) {
					rects.push(rect(child));
				}
			}
			const box = rect(text);
			safeTop = box.y + box.height + grid.cellHeight;
		}
		if (this.portraitHost) {
			this.portraitHost.style.width = `${portraitColumns * grid.cellWidth}px`;
			this.portraitHost.style.height = `${this.portraitRows(grid.cellWidth, grid.cellHeight) * grid.cellHeight}px`;
		}
		// Small views leave the quote out, and then its portrait too.
		const quoteShown = !this.quoteHost.hidden && this.quoteHost.getClientRects().length > 0;
		this.portraitRect = undefined;
		if (quoteShown) {
			// The water around the portrait goes quiet too, so the face stands out from the reflection.
			for (const child of this.quoteHost.children) {
				rects.push(rect(child));
			}
			this.portraitRect = this.portraitHost ? rect(this.portraitHost) : undefined;
		}
		if (this.hint.textContent) {
			rects.push(rect(this.hint));
		}
		rects.push(rect(this.brand), rect(this.actionBar.getContainer()));
		this.lake.setCalm(rects);
		this.lake.setSafeTop(safeTop);
	}

	private portraitRows(cellWidth: number, cellHeight: number): number {
		return Math.max(3, Math.round(portraitColumns * cellWidth / cellHeight));
	}

	private renderSegments(): void {
		DOM.clearNode(this.segments);
		this.segments.hidden = this.pages.length < 2;
		this.pages.forEach((_, i) => {
			const segment = DOM.append(this.segments, DOM.$('span'));
			segment.classList.toggle('done', i <= this.index);
			segment.classList.toggle('current', i === this.index);
		});
	}

	private renderHint(): void {
		if (!this.pages.length) {
			this.hint.textContent = '';
			return;
		}
		const last = this.index >= this.pages.length - 1;
		this.hint.textContent = this.isReduced()
			? localize('unwrapped.lake.hint.reduced', "Click the right side to go on and the left side to go back. Arrow keys work too.")
			: last
				? localize('unwrapped.lake.hint.last', "Keep skipping stones, or click the left side to go back.")
				: this.index === 0
					? localize('unwrapped.lake.hint.first', "Flick a stone across the water to begin, or just click.")
					: localize('unwrapped.lake.hint', "Flick a stone across the water to turn the page, or just click.");
	}

	/** The page's note from the team, on the water beside the game, with its author's picture drawn in glyphs. */
	private renderQuote(): void {
		const quote = this.pages.length ? this.quotes[this.index] : undefined;
		const host = this.quoteHost;
		DOM.clearNode(host);
		this.portraitHost = undefined;
		this.portraitRect = undefined;
		this.portrait = undefined;
		host.hidden = !quote;
		if (!quote) {
			return;
		}
		host.setAttribute('aria-label', localize('unwrapped.quote.label', "From the VS Code team"));
		this.portraitHost = DOM.append(host, DOM.$('.unwrapped-lake-portrait', { 'aria-hidden': 'true' }));
		const body = DOM.append(host, DOM.$('.unwrapped-lake-quote-body'));
		DOM.append(body, DOM.$('div.unwrapped-lake-quote-eyebrow', { 'aria-hidden': 'true' })).textContent = localize('unwrapped.quote.eyebrow', "From the VS Code team");
		DOM.append(DOM.append(body, DOM.$('blockquote')), DOM.$('p')).textContent = quote.text;
		const caption = DOM.append(body, DOM.$('figcaption'));
		caption.setAttribute('aria-label', unwrappedQuoteAttribution(quote));
		DOM.append(caption, DOM.$('strong', { 'aria-hidden': 'true' })).textContent = quote.name;
		DOM.append(caption, DOM.$('span', { 'aria-hidden': 'true' })).textContent = quote.role;
		const targetWindow = DOM.getWindow(host);
		const portrait: IPortrait = this.portrait = {
			quote,
			initials: quote.name.split(/\s+/).filter(Boolean).map(word => word[0]).slice(0, 2).join('').toLocaleUpperCase(),
			start: targetWindow.performance.now(),
			cells: undefined,
		};
		if (!quote.placeholder) {
			const image = new targetWindow.Image();
			// The avatar host allows any origin to read its images, so drawing one keeps the canvas, and the lake, exportable.
			image.crossOrigin = 'anonymous';
			image.referrerPolicy = 'no-referrer';
			this.pageStore.add(DOM.addDisposableListener(image, 'load', () => {
				const grid = this.lake.grid;
				if (this.portrait !== portrait || !grid) {
					return;
				}
				try {
					const cols = portraitColumns;
					const rows = this.portraitRows(grid.cellWidth, grid.cellHeight);
					const canvas = targetWindow.document.createElement('canvas');
					canvas.width = cols;
					canvas.height = rows;
					const context = canvas.getContext('2d', { willReadFrequently: true })!;
					context.drawImage(image, 0, 0, cols, rows);
					const data = context.getImageData(0, 0, cols, rows).data;
					const light: number[] = [];
					for (let i = 0; i < cols * rows; i++) {
						light.push((0.2126 * data[i * 4] + 0.7152 * data[i * 4 + 1] + 0.0722 * data[i * 4 + 2]) / 255);
					}
					const low = Math.min(...light);
					const high = Math.max(...light);
					portrait.cells = light.map((value, i) => ({ color: [data[i * 4], data[i * 4 + 1], data[i * 4 + 2]] as const, light: high > low ? (value - low) / (high - low) : 0.5 }));
					this.lake.requestDraw();
				} catch {
					// A picture that can't be read stays as initials.
				}
			}));
			image.src = `https://avatars.githubusercontent.com/${encodeURIComponent(quote.handle)}?size=96`;
		}
	}

	/** The team member's picture, resolving out of the water as a round portrait of glyphs, or their initials. */
	private paintPortrait(overlay: LakeOverlay, frame: ILakeFrame): void {
		const portrait = this.portrait;
		const rect = this.portraitRect;
		if (!portrait || !rect) {
			return;
		}
		const { grid, palette, reduced } = frame;
		const cols = portraitColumns;
		const rows = this.portraitRows(grid.cellWidth, grid.cellHeight);
		const c0 = Math.round((rect.x - grid.left) / grid.cellWidth);
		const r0 = Math.round((rect.y - grid.top) / grid.cellHeight);
		const progress = reduced ? 1 : Math.min(1, (DOM.getWindow(this.root).performance.now() - portrait.start) / portraitReveal);
		for (let j = 0; j < rows; j++) {
			for (let i = 0; i < cols; i++) {
				const dx = (i + 0.5) / cols * 2 - 1;
				const dy = (j + 0.5) / rows * 2 - 1;
				const d = dx * dx + dy * dy;
				if (d > 1 || hash(j * cols + i) > progress * 1.15) {
					continue;
				}
				const cell = portrait.cells?.[j * cols + i];
				if (cell) {
					const ink = palette.light ? 1 - cell.light : cell.light;
					overlay.shade(c0 + i, r0 + j, palette.highContrast ? palette.fg : cell.color, 0.12 + 0.88 * Math.pow(ink, 0.9));
				} else {
					overlay.shade(c0 + i, r0 + j, palette.brand, 0.18 + 0.3 * (1 - d));
				}
			}
		}
		if (!portrait.cells) {
			overlay.text(c0 + Math.floor((cols - portrait.initials.length) / 2), r0 + Math.floor(rows / 2), portrait.initials, palette.fg, progress);
		}
	}

	private onDidDraw(frame: ILakeFrame): void {
		const readout = this.pressed || this.stone.flying ? undefined : this.current?.page.scene.describe?.(frame);
		this.readout.classList.toggle('visible', !!readout);
		if (readout) {
			if (this.readout.textContent !== readout.text) {
				this.readout.textContent = readout.text;
			}
			const width = this.readout.offsetWidth;
			const x = Math.max(8, Math.min(this.width - width - 8, readout.x - width / 2));
			this.readout.style.transform = `translate(${x}px, ${Math.max(8, readout.y - this.readout.offsetHeight)}px)`;
		}
	}

	private registerPointer(): void {
		const root = this.root;
		const point = (e: PointerEvent) => {
			const box = root.getBoundingClientRect();
			return { x: e.clientX - box.left, y: e.clientY - box.top };
		};
		const interactive = (target: EventTarget | null) => DOM.isHTMLElement(target) && !!target.closest('button, a, .unwrapped-lake-hud, .unwrapped-lake-about');
		this._register(DOM.addDisposableListener(root, 'pointerdown', (e: PointerEvent) => {
			if (e.button !== 0 || interactive(e.target) || !this.pages.length) {
				return;
			}
			const at = point(e);
			this.pressed = at;
			root.setPointerCapture(e.pointerId);
			this.lake.setPointer(undefined);
			if (!this.isReduced() && !this.stone.flying) {
				this.stone.press(at.x, at.y);
			}
		}));
		this._register(DOM.addDisposableListener(root, 'pointermove', (e: PointerEvent) => {
			const at = point(e);
			if (this.pressed) {
				this.stone.move(at.x, at.y);
			} else if (e.pointerType === 'mouse' && !interactive(e.target)) {
				this.lake.setPointer(at);
			}
		}));
		this._register(DOM.addDisposableListener(root, 'pointerup', (e: PointerEvent) => {
			const pressed = this.pressed;
			if (!pressed) {
				return;
			}
			this.pressed = undefined;
			const at = point(e);
			const result = this.isReduced() || this.stone.flying
				? (Math.hypot(at.x - pressed.x, at.y - pressed.y) < 10 ? 'click' : 'none')
				: this.stone.release(at.x, at.y);
			if (result === 'click' && !this.stone.flying) {
				this.lake.ripple(at.x, at.y, 0.9);
				this.go(at.x < this.width * backZone ? this.index - 1 : this.index + 1, 'pointer', at);
			} else if (result === 'throw') {
				this.throwPage = this.index;
				this.root.classList.add('playing');
			}
		}));
		this._register(DOM.addDisposableListener(root, 'pointercancel', () => {
			this.pressed = undefined;
			this.stone.cancel();
		}));
		this._register(DOM.addDisposableListener(root, 'pointerleave', () => this.lake.setPointer(undefined)));
	}

	private onSkip(skips: number): void {
		if (skips > this.best) {
			this.best = skips;
		}
	}

	/** The stone went in: say how it did, then turn the page from where it went in. */
	private onStoneDone(result: ILakeStoneResult): void {
		this.root.classList.remove('playing');
		const message = result.crossed
			? localize('unwrapped.lake.crossed', "{0} skips, all the way across!", result.skips)
			: result.skips === 0
				? localize('unwrapped.lake.plunk', "Plunk. Flick faster to skip it.")
				: result.skips === 1
					? localize('unwrapped.lake.skip', "1 skip.")
					: result.skips >= this.best && result.skips > 2
						? localize('unwrapped.lake.best', "{0} skips. Your best yet!", result.skips)
						: localize('unwrapped.lake.skips', "{0} skips.", result.skips);
		this.showToast(message, result.x, result.y);
		status(message);
		if (this.throwPage === this.index && this.index < this.pages.length - 1) {
			const from = { x: result.x, y: result.y };
			const targetWindow = DOM.getWindow(this.root);
			const handle = targetWindow.setTimeout(() => this.go(this.index + 1, 'game', from), result.crossed ? 120 : 320);
			this.pageStore.add({ dispose: () => targetWindow.clearTimeout(handle) });
		}
		this.throwPage = -1;
	}

	private showToast(message: string, x: number, y: number): void {
		const toast = this.toast;
		toast.textContent = message;
		const width = toast.offsetWidth;
		toast.style.left = `${Math.max(12, Math.min(this.width - width - 12, x - width / 2))}px`;
		toast.style.top = `${Math.max(56, y - 56)}px`;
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
	private countUp(target: HTMLElement, page: IUnwrappedLakePage, instant: boolean): void {
		const { amount, value } = page;
		const format = page.format ?? formatUnwrappedNumber;
		if (instant || amount === undefined || !Number.isFinite(amount) || amount <= 0 || value === undefined) {
			target.textContent = value ?? '';
			return;
		}
		const targetWindow = DOM.getWindow(target);
		const frame = this.pageStore.add(new MutableDisposable());
		const start = Date.now();
		const step = () => {
			const progress = Math.min(1, (Date.now() - start) / 1300);
			target.textContent = progress < 1 ? format(Math.round(amount * (1 - Math.pow(1 - progress, 4)))) : value;
			if (progress < 1) {
				frame.value = DOM.scheduleAtNextAnimationFrame(targetWindow, step);
			}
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

	/** How the recap is calculated, on a sheet at the side of the story. */
	private openAbout(): void {
		const sheet = this.aboutSheet;
		const store = this.aboutStore.value = new DisposableStore();
		DOM.clearNode(sheet);
		const close = DOM.append(sheet, DOM.$<HTMLButtonElement>('button.unwrapped-lake-about-close'));
		close.type = 'button';
		close.title = localize('unwrapped.lake.closeAbout', "Close");
		close.setAttribute('aria-label', close.title);
		DOM.append(close, DOM.$(ThemeIcon.asCSSSelector(Codicon.close)));
		store.add(DOM.addDisposableListener(close, DOM.EventType.CLICK, () => this.closeAbout()));
		renderUnwrappedAbout(DOM.append(sheet, DOM.$('.unwrapped-lake-about-content')), false);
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

	/** The page exactly as it looks: the lake, the brand, the words and the note from the team, without the controls. */
	private async renderImage(): Promise<HTMLCanvasElement> {
		const page = this.current?.page;
		const logo = this.shareLogo();
		await logo.decode().catch(() => undefined);
		const targetWindow = DOM.getWindow(this.root);
		const scale = targetWindow.devicePixelRatio || 1;
		const origin = this.root.getBoundingClientRect();
		const canvas = DOM.$<HTMLCanvasElement>('canvas');
		canvas.width = Math.round(origin.width * scale);
		canvas.height = Math.round(origin.height * scale);
		const ctx = canvas.getContext('2d')!;
		ctx.fillStyle = targetWindow.getComputedStyle(this.root).backgroundColor || '#1f1f1f';
		ctx.fillRect(0, 0, canvas.width, canvas.height);
		this.lake.draw();
		ctx.drawImage(this.lake.canvas, 0, 0, canvas.width, canvas.height);
		const box = this.logo.getBoundingClientRect();
		if (logo.complete && logo.naturalWidth) {
			ctx.drawImage(logo, (box.left - origin.left) * scale, (box.top - origin.top) * scale, box.width * scale, box.height * scale);
		}
		const roots = [this.brand, this.current?.text, this.quoteHost.hidden ? undefined : this.quoteHost].filter((root): root is HTMLElement => !!root);
		for (const root of roots) {
			this.drawText(ctx, root, origin, scale, page);
		}
		return canvas;
	}

	/** Draws an element's visible words where they are laid out, one line at a time. */
	private drawText(ctx: CanvasRenderingContext2D, root: HTMLElement, origin: DOMRect, scale: number, page: IUnwrappedLakePage | undefined): void {
		const targetWindow = DOM.getWindow(root);
		const walker = targetWindow.document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
		const range = targetWindow.document.createRange();
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			const parent = node.parentElement;
			const shown = node.textContent ?? '';
			if (!parent || parent.closest('.unwrapped-sr-only, button') || !shown.trim()) {
				continue;
			}
			const style = targetWindow.getComputedStyle(parent);
			if (style.visibility === 'hidden' || style.display === 'none') {
				continue;
			}
			ctx.font = `${style.fontStyle} ${style.fontWeight} ${parseFloat(style.fontSize) * scale}px ${style.fontFamily}`;
			ctx.fillStyle = style.color;
			ctx.textBaseline = 'middle';
			const upper = (text: string) => style.textTransform === 'uppercase' ? text.toLocaleUpperCase() : text;
			// A number that counts up is drawn as it ends.
			if (page?.value !== undefined && parent.parentElement?.classList.contains('unwrapped-lake-value')) {
				range.selectNodeContents(node);
				const rect = range.getBoundingClientRect();
				ctx.fillText(page.value, (rect.left - origin.left) * scale, (rect.top + rect.height / 2 - origin.top) * scale);
				continue;
			}
			let start = 0;
			let top: number | undefined;
			let left = 0;
			let middle = 0;
			const flush = (end: number) => {
				const text = shown.slice(start, end).trim();
				if (text && top !== undefined) {
					ctx.fillText(upper(text), left * scale, middle * scale);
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
					left = rect.left - origin.left;
					middle = rect.top + rect.height / 2 - origin.top;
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
