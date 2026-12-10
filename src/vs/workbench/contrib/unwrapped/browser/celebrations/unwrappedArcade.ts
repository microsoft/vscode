/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/unwrappedArcade.css';
import * as DOM from '../../../../../base/browser/dom.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Disposable, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun } from '../../../../../base/common/observable.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { AcknowledgeDocCommentsToken, IAccessibilitySignalService, Sound } from '../../../../../platform/accessibilitySignal/browser/accessibilitySignalService.js';
import { formatUnwrappedNumber } from '../unwrappedPresentation.js';
import { IUnwrappedColors, IUnwrappedDay, IUnwrappedExperience, IUnwrappedExperienceContext, IUnwrappedExperienceDescriptor, UnwrappedCanvas, UnwrappedLoop, unwrappedEase } from './unwrappedCelebration.js';
import { ArcadeBoard, arcadeBoardRuns, ArcadeGame, arcadeDemoRoute, arcadeDown, arcadeLeft, arcadeMod, arcadeRight, arcadeRoutePoints, arcadeRows, arcadeUp, IArcadeDemoStep, IArcadeEat, IArcadePoint } from './unwrappedArcadeGame.js';
import { arcadeCalloutLife, arcadeDarkText, ArcadeEffects, ArcadeRenderer, arcadeLerpView, arcadeTextOn, IArcadeCallout, IArcadeGhost, IArcadeHint, IArcadeHover, IArcadeLens, IArcadeView } from './unwrappedArcadeRender.js';
import { renderArcadePoster } from './unwrappedArcadePoster.js';

type ArcadePhase =
	/** The board types itself in under the title. */
	| 'title'
	/** The camera dives into January. */
	| 'dive'
	/** The demo eats the year. */
	| 'demo'
	/** The demo reached today: the year's total, then everything gets selected. */
	| 'final'
	/** Zooming out to the whole year while the high scores type in. */
	| 'reveal'
	/** The high scores, settled. */
	| 'scores'
	/** The camera dives in for a game you started. */
	| 'ready'
	| 'play'
	| 'paused'
	/** You ran into yourself, or ate every day. */
	| 'over';

interface IArcadeLayout {
	readonly width: number;
	readonly height: number;
	readonly margin: number;
	readonly header: number;
	readonly zoom: { readonly cell: number; readonly gap: number; readonly originY: number; readonly left: number; readonly right: number };
	readonly strip: { readonly cell: number; readonly gap: number; readonly originX: number; readonly left: number; readonly right: number; readonly titleY: number; readonly scoresY: number };
	readonly minimap: { readonly x: number; readonly y: number; readonly cell: number };
	readonly tableTop: number;
	readonly score: { readonly x: number; readonly y: number };
}

interface IArcadeRun {
	readonly score: number;
	readonly days: number;
	readonly chain: number;
	readonly won: boolean;
	/** Beat an earlier game since the celebration opened. */
	readonly newBest: boolean;
}

interface IArcadeRow {
	readonly element: HTMLElement;
	/** The typed part of the value. */
	readonly value: HTMLElement;
	/** The value with its cursor, sized with the layout. */
	readonly size: HTMLElement;
	readonly text: string;
	/** The collaborator's cursor and name flag that sign the row, in one of the chart colors. */
	readonly caret: HTMLElement;
	readonly flag: HTMLElement;
	readonly ink: number;
	/** The small parts, which grow with the value on big stages. */
	readonly rank: HTMLElement;
	readonly icon: HTMLElement;
	readonly label: HTMLElement;
}

const statusHeight = 22;
const titleDuration = 3000;
const diveDuration = 1300;
const finalDuration = 2600;
const revealDuration = 1300;
const readyDuration = 650;
const overDuration = 1500;
/** How many of your steps a replayed game takes to fade after it ran into its tail. */
const ghostFadeSteps = 6;

function clamp(value: number, min: number, max: number): number {
	return Math.max(min, Math.min(max, value));
}

function playStepDuration(daysEaten: number): number {
	return Math.max(72, 150 - daysEaten * 1.1);
}

/** Arcade: Play your year. The contribution graph is a Snake board, the snake is a selection, and every day you showed up is food. */
class UnwrappedArcade extends Disposable implements IUnwrappedExperience {
	readonly moments: readonly string[] = ['board', 'attract', 'streak', 'highscores'];

	private readonly element: HTMLElement;
	private readonly canvas: UnwrappedCanvas;
	private readonly stage: HTMLElement;
	private readonly headerTitle: HTMLElement;
	private readonly marquee: HTMLElement;
	private readonly scoreValue: HTMLElement;
	private readonly yearValue: HTMLElement;
	private readonly scoreBlock: HTMLElement;
	private readonly yearBlock: HTMLElement;
	private readonly banner: HTMLElement;
	private readonly bannerValue: HTMLElement;
	private readonly bannerTitle: HTMLElement;
	private readonly bannerCaption: HTMLElement;
	private readonly prompt: HTMLElement;
	private readonly table: HTMLElement;
	private readonly tableVerdict: HTMLElement;
	private readonly tableTagline: HTMLElement;
	private readonly tableList: HTMLElement;
	private readonly statusBar: HTMLElement;
	private readonly statusMode: HTMLElement;
	private readonly statusScore: HTMLElement;
	private readonly statusLength: HTMLElement;
	private readonly statusDay: HTMLElement;
	private readonly statusChain: HTMLElement;
	private readonly primaryButton: HTMLButtonElement;
	private readonly newGameButton: HTMLButtonElement;
	private readonly demoButton: HTMLButtonElement;
	private readonly soundButton: HTMLButtonElement;
	private readonly loop: UnwrappedLoop;
	private readonly scoreboard: HTMLElement;
	private readonly marqueeTitle: HTMLElement;
	private readonly marqueeText: HTMLElement;
	private readonly marqueeGoal: HTMLElement;
	private readonly tablePrompt: HTMLElement;

	private readonly board: ArcadeBoard;
	private readonly renderer: ArcadeRenderer;
	private readonly effects = new ArcadeEffects();
	private readonly route: readonly IArcadeDemoStep[];
	/** The year up to today as a selection, in runs that skip the days that haven't happened. */
	private readonly yearRuns: readonly (readonly IArcadePoint[])[];
	private readonly unit: (value: number) => string;
	/** The demo step that finishes each month, and each month's totals as a CodeLens. */
	private readonly monthEnds = new Map<number, number>();
	private readonly lensTexts: readonly string[];

	private layoutInfo: IArcadeLayout | undefined;
	private colors: IUnwrappedColors;
	private reduced: boolean;
	private visible = true;
	private moment: string | undefined;
	private phase: ArcadePhase = 'title';
	private phaseAt = 0;
	private time = 0;
	private game: ArcadeGame | undefined;
	private routeIndex = 0;
	private accumulator = 0;
	private hold = 0;
	private camera = 0;
	private cameraVelocity = 0;
	/** The way the camera leads: 1 when heading right, -1 when heading left. */
	private lead = 1;
	private shake = 0;
	private biteAt = -1e9;
	private crashAt: number | undefined;
	private laneAt: number | undefined;
	private hints: IArcadeHint[] = [];
	private callouts: IArcadeCallout[] = [];
	/** Months the demo has finished, with their totals like a CodeLens. */
	private lenses: IArcadeLens[] = [];
	private punchAt = -1e9;
	private scoreBumpAt = -1e9;
	private flashAt: number | undefined;
	/** When the wave of light runs across the eaten days. */
	private waveAt: number | undefined;
	private undo: { readonly eaten: Uint8Array; readonly at: number; readonly origin: IArcadePoint } | undefined;
	private bonusShown = false;
	private shownScore = 0;
	private run: IArcadeRun | undefined;
	/** Your best game since the celebration opened, kept so it can replay beside your next one. */
	private best: { readonly score: number; readonly trail: readonly IArcadePoint[]; readonly lengths: readonly number[] } | undefined;
	private viewFrom: IArcadeView | undefined;
	private hoverPoint: { readonly x: number; readonly y: number } | undefined;
	private keyboardFocus = false;
	/** While paused only the caret moves, so a timer blinks it, like the editor's, and the frame loop rests. */
	private readonly pauseBlink = this._register(new MutableDisposable());
	/** Sound effects are off until you turn them on. */
	private sound = false;
	private rowFontSize = 24;
	/** Whether the high scores follow the demo, which selects the whole year, rather than a game. */
	private finaleFromDemo = true;
	private rowsCache: IArcadeRow[] = [];
	/** The path of the last game, broken where it wrapped, for the high scores. */
	private trailRuns: IArcadePoint[][] = [];

	constructor(
		container: HTMLElement,
		private readonly context: IUnwrappedExperienceContext,
		@IAccessibilitySignalService private readonly signals: IAccessibilitySignalService,
	) {
		super();
		const year = context.year;
		this.board = new ArcadeBoard(year);
		this.route = arcadeDemoRoute(this.board);
		this.yearRuns = arcadeBoardRuns(this.board, arcadeRoutePoints(this.board).filter(point => this.board.kind(this.board.slotOf(point)) !== 'future'));
		// The step that finishes each month you showed up in, so its totals can appear.
		const lastStep = new Map<number, number>();
		this.route.forEach((step, index) => {
			const month = this.board.monthOf(this.board.slotOf(step.point));
			if (month !== undefined && this.board.months[month].ended && this.board.months[month].days > 0) {
				lastStep.set(month, index);
			}
		});
		for (const [month, index] of lastStep) {
			this.monthEnds.set(index, month);
		}
		this.colors = context.colors.get();
		this.reduced = context.reducedMotion.get();
		this.renderer = new ArcadeRenderer(this.board, this.colors, context.codeFont, context.uiFont);
		this.unit = year.hasChat
			? value => value === 1 ? localize('unwrapped.arcade.turn', "1 turn") : localize('unwrapped.arcade.turns', "{0} turns", formatUnwrappedNumber(value))
			: value => value === 1 ? localize('unwrapped.arcade.save', "1 save") : localize('unwrapped.arcade.saves', "{0} saves", formatUnwrappedNumber(value));

		this.lensTexts = this.board.months.map(month => localize('unwrapped.arcade.lens', "{0} | {1}", this.unit(month.total), month.days === 1 ? localize('unwrapped.arcade.lensDay', "1 day") : localize('unwrapped.arcade.lensDays', "{0} days", month.days)));

		this.element = DOM.append(container, DOM.$('.unwrapped-arcade'));
		this._register(toDisposable(() => this.element.remove()));
		this.canvas = this._register(new UnwrappedCanvas(this.element, 'unwrapped-arcade-canvas'));
		this.stage = DOM.append(this.element, DOM.$('.unwrapped-arcade-stage'));
		this.stage.tabIndex = 0;
		this.stage.setAttribute('role', 'application');
		this.stage.setAttribute('aria-label', year.hasChat
			? localize('unwrapped.arcade.stage', "Arcade: play your year. Every day you showed up is on the board. Press an arrow key to play, Enter for a new game.")
			: localize('unwrapped.arcade.stageSaves', "Arcade: play your year. Every day you saved something is on the board. Press an arrow key to play, Enter for a new game."));

		const header = DOM.append(this.element, DOM.$('.unwrapped-arcade-header', { 'aria-hidden': 'true' }));
		this.headerTitle = DOM.append(header, DOM.$('.unwrapped-arcade-heading'));
		const cluster = this.scoreboard = DOM.append(header, DOM.$('.unwrapped-arcade-scoreboard'));
		this.scoreBlock = DOM.append(cluster, DOM.$('.unwrapped-arcade-scoreboard-item'));
		DOM.append(this.scoreBlock, DOM.$('.unwrapped-arcade-scoreboard-label')).textContent = localize('unwrapped.arcade.score', "Score");
		this.scoreValue = DOM.append(this.scoreBlock, DOM.$('.unwrapped-arcade-scoreboard-value.score'));
		this.yearBlock = DOM.append(cluster, DOM.$('.unwrapped-arcade-scoreboard-item'));
		DOM.append(this.yearBlock, DOM.$('.unwrapped-arcade-scoreboard-label')).textContent = localize('unwrapped.arcade.hiScore', "Your year");
		this.yearValue = DOM.append(this.yearBlock, DOM.$('.unwrapped-arcade-scoreboard-value'));
		this.yearValue.textContent = formatUnwrappedNumber(this.board.total);

		this.marquee = DOM.append(this.element, DOM.$('.unwrapped-arcade-marquee', { 'aria-hidden': 'true' }));
		this.marqueeTitle = DOM.append(this.marquee, DOM.$('.unwrapped-arcade-marquee-title'));
		this.marqueeText = DOM.append(this.marqueeTitle, DOM.$('span'));
		this.marqueeText.textContent = localize('unwrapped.arcade.title', "Play your year.");
		DOM.append(this.marqueeTitle, DOM.$('span.unwrapped-arcade-marquee-caret', { 'aria-hidden': 'true' }));
		DOM.append(this.marquee, DOM.$('.unwrapped-arcade-marquee-caption')).textContent = year.hasChat
			? localize('unwrapped.arcade.caption', "Every day you showed up is on the board, brighter when you were busier.")
			: localize('unwrapped.arcade.captionSaves', "Every day you saved something is on the board, brighter when you were busier.");
		this.marqueeGoal = DOM.append(this.marquee, DOM.$('.unwrapped-arcade-marquee-goal'));
		this.marqueeGoal.textContent = localize('unwrapped.arcade.goal', "Your year scored {0}. Eat every day to match it.", this.unit(this.board.total));

		this.banner = DOM.append(this.element, DOM.$('.unwrapped-arcade-banner', { 'aria-hidden': 'true' }));
		this.bannerValue = DOM.append(this.banner, DOM.$('.unwrapped-arcade-banner-value'));
		this.bannerTitle = DOM.append(this.banner, DOM.$('.unwrapped-arcade-banner-title'));
		this.bannerCaption = DOM.append(this.banner, DOM.$('.unwrapped-arcade-banner-caption'));

		this.prompt = this.renderPrompt(this.element);

		this.table = DOM.append(this.element, DOM.$('section.unwrapped-arcade-scores'));
		this.table.setAttribute('aria-label', localize('unwrapped.arcade.highScores', "High scores"));
		// The verdict captions the table, the rows fill the stage, and the share actions sit right under them.
		const verdictBlock = DOM.append(this.table, DOM.$('.unwrapped-arcade-scores-heading'));
		this.tableVerdict = DOM.append(verdictBlock, DOM.$('span.unwrapped-arcade-scores-verdict'));
		this.tableTagline = DOM.append(verdictBlock, DOM.$('span.unwrapped-arcade-scores-tagline'));
		this.tableList = DOM.append(this.table, DOM.$('ol.unwrapped-arcade-scores-list'));
		const actions = DOM.append(this.table, DOM.$('.unwrapped-arcade-scores-actions'));
		const share = DOM.append(actions, DOM.$('.unwrapped-arcade-scores-share'));
		this.tablePrompt = this.renderPrompt(actions);
		this.tablePrompt.classList.add('shown');
		this._register(context.renderShareActions(share, {
			poster: (canvas, colors) => renderArcadePoster(canvas, colors, year, context.codeFont, context.uiFont, context.logoImage),
			onReplay: () => {
				this.restart();
				// The button goes away with the table, so the keys stay with the board.
				this.stage.focus();
			},
		}));

		this.statusBar = DOM.append(this.element, DOM.$('.unwrapped-arcade-status'));
		const left = DOM.append(this.statusBar, DOM.$('.unwrapped-arcade-status-left', { 'aria-hidden': 'true' }));
		this.statusMode = DOM.append(left, DOM.$('.unwrapped-arcade-status-mode'));
		this.statusScore = DOM.append(left, DOM.$('.unwrapped-arcade-status-item'));
		this.statusLength = DOM.append(left, DOM.$('.unwrapped-arcade-status-item'));
		this.statusDay = DOM.append(left, DOM.$('.unwrapped-arcade-status-item'));
		this.statusChain = DOM.append(left, DOM.$('.unwrapped-arcade-status-item'));
		const right = DOM.append(this.statusBar, DOM.$('.unwrapped-arcade-status-right'));
		this.primaryButton = this.statusButton(right, () => this.onPrimary());
		this.primaryButton.classList.add('primary');
		this.newGameButton = this.statusButton(right, () => this.newGame());
		this.demoButton = this.statusButton(right, () => this.restart());
		this.soundButton = this.statusButton(right, () => this.toggleSound());

		this.loop = this._register(new UnwrappedLoop(this.element, (_time, delta) => this.tick(delta)));
		this.registerInput();
		this._register(autorun(reader => {
			this.colors = this.context.colors.read(reader);
			this.renderer.setColors(this.colors);
			this.applyColors();
			this.draw();
		}));
		let started = false;
		this._register(autorun(reader => {
			const reduced = this.context.reducedMotion.read(reader);
			const changed = reduced !== this.reduced;
			this.reduced = reduced;
			if (this.moment === undefined && (changed || !started)) {
				started = true;
				this.begin();
			}
		}));
	}

	// #region DOM

	/** The keys to press, as keycaps: arrows, or W, A, S and D. */
	private renderPrompt(parent: HTMLElement): HTMLElement {
		const prompt = DOM.append(parent, DOM.$('.unwrapped-arcade-prompt', { 'aria-hidden': 'true' }));
		DOM.append(prompt, DOM.$('span.unwrapped-arcade-prompt-text')).textContent = localize('unwrapped.arcade.prompt', "Press an arrow key to play");
		const keys = DOM.append(prompt, DOM.$('span.unwrapped-arcade-keys'));
		const pad: readonly [ThemeIcon, IArcadePoint][] = [[Codicon.arrowLeft, arcadeLeft], [Codicon.arrowUp, arcadeUp], [Codicon.arrowRight, arcadeRight], [Codicon.arrowDown, arcadeDown]];
		for (const [icon, direction] of pad) {
			const key = DOM.append(keys, DOM.$('kbd.unwrapped-arcade-key'));
			DOM.append(key, DOM.$(ThemeIcon.asCSSSelector(icon)));
			// The keycaps press like the keys they show, for the pointer; the keyboard has the real ones.
			this._register(DOM.addDisposableListener(key, DOM.EventType.POINTER_DOWN, e => {
				if (e.button !== 0) {
					return;
				}
				DOM.EventHelper.stop(e, true);
				this.stage.focus();
				this.onDirection(direction);
			}));
		}
		return prompt;
	}

	private statusButton(parent: HTMLElement, run: () => void): HTMLButtonElement {
		const button = DOM.append(parent, DOM.$<HTMLButtonElement>('button.unwrapped-arcade-status-button'));
		button.type = 'button';
		this._register(DOM.addDisposableListener(button, DOM.EventType.CLICK, e => {
			DOM.EventHelper.stop(e, true);
			run();
			this.stage.focus();
		}));
		return button;
	}

	private setButton(button: HTMLButtonElement, icon: ThemeIcon | undefined, label: string, key: string): void {
		DOM.clearNode(button);
		if (icon) {
			DOM.append(button, DOM.$(ThemeIcon.asCSSSelector(icon), { 'aria-hidden': 'true' }));
		}
		DOM.append(button, DOM.$('span.unwrapped-arcade-status-label')).textContent = label;
		DOM.append(button, DOM.$('span.unwrapped-arcade-status-key', { 'aria-hidden': 'true' })).textContent = key;
		button.setAttribute('aria-label', label);
		button.style.display = '';
	}

	private applyColors(): void {
		const c = this.colors;
		this.element.style.color = c.foreground;
		this.scoreValue.style.color = c.accent;
		this.bannerValue.style.color = c.accent;
		this.marqueeGoal.style.color = c.accent;
		for (const row of this.rowsCache) {
			this.colorRow(row);
		}
		this.updateStatus();
	}

	private updateStatus(): void {
		const c = this.colors;
		const playing = this.phase === 'play' || this.phase === 'paused' || this.phase === 'ready';
		// Like VS Code's own status bar: blue in Attract, debug orange while you play, with whichever text reads best.
		const background = c.highContrast ? c.background : playing ? c.inks[3] : c.accent;
		this.statusBar.style.background = background;
		const text = c.highContrast ? c.foreground : arcadeTextOn(background, '#ffffff', arcadeDarkText(c));
		this.statusBar.style.color = text;
		// The mode's segment shades away from its text, so the label keeps its contrast.
		this.statusMode.style.background = !c.highContrast && text !== '#ffffff' ? 'rgba(255, 255, 255, 0.25)' : '';
		this.statusBar.style.borderTopColor = c.highContrast ? c.border : 'transparent';
		DOM.clearNode(this.statusMode);
		const paused = this.phase === 'paused';
		const over = this.isGameOver();
		const run = this.run;
		DOM.append(this.statusMode, DOM.$(ThemeIcon.asCSSSelector(paused ? Codicon.debugPause : playing ? Codicon.play : over ? (run?.won ? Codicon.trophy : Codicon.error) : Codicon.game)));
		DOM.append(this.statusMode, DOM.$('span')).textContent = paused
			? localize('unwrapped.arcade.status.paused', "Paused")
			: playing ? localize('unwrapped.arcade.status.playing', "Playing")
				: over ? localize('unwrapped.arcade.status.over', "Game over") : localize('unwrapped.arcade.status.attract', "Attract");
		this.updateStatusText();
		this.setButton(this.soundButton, this.sound ? Codicon.unmute : Codicon.mute, this.sound ? localize('unwrapped.arcade.soundOn', "Sound On") : localize('unwrapped.arcade.soundOff', "Sound Off"), localize('unwrapped.arcade.key.sound', "M"));
		const enter = localize('unwrapped.arcade.key.enter', "Enter");
		const escape = localize('unwrapped.arcade.key.escape', "Esc");
		const attract = localize('unwrapped.arcade.attract', "Attract");
		if (playing) {
			this.setButton(this.primaryButton, paused ? Codicon.debugContinue : Codicon.debugPause, paused ? localize('unwrapped.arcade.resume', "Resume") : localize('unwrapped.arcade.pause', "Pause"), localize('unwrapped.arcade.key.space', "Space"));
			// One step per key press never needs a pause.
			this.primaryButton.style.display = this.reduced ? 'none' : '';
			this.setButton(this.newGameButton, Codicon.debugRestart, localize('unwrapped.arcade.newGame', "New Game"), enter);
			this.setButton(this.demoButton, Codicon.game, attract, escape);
		} else if (over) {
			this.setButton(this.primaryButton, Codicon.debugRestart, localize('unwrapped.arcade.playAgain', "Play Again"), enter);
			this.hideNewGame();
			this.setButton(this.demoButton, Codicon.game, attract, escape);
		} else {
			this.setButton(this.primaryButton, Codicon.play, localize('unwrapped.arcade.play', "Play"), enter);
			this.hideNewGame();
			this.demoButton.style.display = 'none';
		}
	}

	/** The rows fill what the stage has left under the board, leaving room for the caption and the share actions. */
	private sizeRows(): void {
		const layout = this.layoutInfo;
		if (!layout) {
			return;
		}
		const rows = Math.max(this.rowsCache.length, this.context.year.finale.length + 1);
		const chrome = layout.width < 720 ? 150 : 112;
		const space = layout.height - statusHeight - layout.tableTop - chrome;
		const size = this.rowFontSize = Math.round(clamp((space / rows - 12) / 1.15, 14, 80));
		// Big stages grow the rank, icon, label and badge with the value, so no row looks sparse.
		const big = size > 44 && layout.width >= 720;
		const px = (value: number) => big ? `${Math.round(value)}px` : '';
		const flag = clamp(size * 0.24, 10, 18);
		for (const row of this.rowsCache) {
			row.size.style.fontSize = `${size}px`;
			row.element.style.gridTemplateColumns = big ? `${Math.round(clamp(size * 0.74, 28, 60))}px ${Math.round(clamp(size * 0.4, 16, 32))}px auto minmax(0, 1fr) auto` : '';
			row.rank.style.fontSize = px(clamp(size * 0.3, 13, 24));
			row.icon.style.fontSize = px(clamp(size * 0.4, 16, 32));
			row.label.style.fontSize = px(clamp(size * 0.28, 12, 22));
			row.flag.style.fontSize = px(flag);
			row.flag.style.lineHeight = px(flag * 1.4);
			row.caret.style.height = big ? px(flag * 2) : `${Math.round(clamp(size * 1.1, 14, 20))}px`;
		}
		this.tableVerdict.style.fontSize = px(clamp(size * 0.44, 26, 36));
		this.tableTagline.style.fontSize = px(clamp(size * 0.28, 18, 24));
	}

	private colorRow(row: IArcadeRow): void {
		const c = this.colors;
		const color = c.highContrast ? c.foreground : c.inks[row.ink % c.inks.length];
		row.caret.style.background = color;
		row.flag.style.background = c.highContrast ? c.background : color;
		row.flag.style.color = c.highContrast ? c.foreground : arcadeTextOn(color, c.kind === 'light' ? c.background : c.foreground, arcadeDarkText(c));
		row.flag.style.borderColor = c.highContrast ? c.border : color;
	}

	/** The live part of the status bar: score, length, the day under the caret and the chain. */
	private updateStatusText(): void {
		const game = this.game;
		const playing = this.phase === 'play' || this.phase === 'paused' || this.phase === 'ready';
		const width = this.layoutInfo?.width ?? 1000;
		// Narrow stages drop the extras first, then the button labels (the keys and icons stay).
		const narrow = width < 900;
		const compact = width < 620;
		this.statusBar.classList.toggle('compact', compact);
		this.statusBar.classList.toggle('playing', playing);
		this.statusScore.textContent = localize('unwrapped.arcade.status.score', "Score {0}", formatUnwrappedNumber(this.shownScore));
		this.statusLength.textContent = localize('unwrapped.arcade.status.length', "Length {0}", game ? game.body.length : 0);
		this.statusLength.style.display = narrow ? 'none' : '';
		const day = game ? this.board.day(this.board.slotOf(game.head)) : undefined;
		this.statusDay.textContent = day ? new Date(day.date).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }) : '';
		this.statusDay.style.display = day && !narrow ? '' : 'none';
		const chain = game && playing ? game.chain : 0;
		this.statusChain.textContent = chain >= 2 ? localize('unwrapped.arcade.status.chain', "Chain x{0}", chain) : '';
		this.statusChain.style.display = chain >= 2 && !compact ? '' : 'none';
	}

	private renderRows(): void {
		DOM.clearNode(this.tableList);
		const year = this.context.year;
		const rows: IArcadeRow[] = [];
		const add = (rank: string, icon: ThemeIcon, value: string, label: string, ink: number, flag: string, run: boolean, shortFlag = flag) => {
			const element = DOM.append(this.tableList, DOM.$('li.unwrapped-arcade-score-row'));
			element.classList.toggle('run', run);
			const rankElement = DOM.append(element, DOM.$('span.unwrapped-arcade-score-rank', { 'aria-hidden': 'true' }));
			rankElement.textContent = rank;
			const iconElement = DOM.append(element, DOM.$(`span.unwrapped-arcade-score-icon${ThemeIcon.asCSSSelector(icon)}`, { 'aria-hidden': 'true' }));
			const valueElement = DOM.append(element, DOM.$('span.unwrapped-arcade-score-value'));
			valueElement.style.fontFamily = this.context.codeFont;
			valueElement.style.fontSize = `${this.rowFontSize}px`;
			const text = DOM.append(valueElement, DOM.$('span'));
			text.textContent = value;
			// The caret that types the value in.
			DOM.append(valueElement, DOM.$('span.unwrapped-arcade-score-typing', { 'aria-hidden': 'true' }));
			const labelElement = DOM.append(element, DOM.$('span.unwrapped-arcade-score-label'));
			labelElement.textContent = label;
			// Who typed it: a collaborator's cursor with its name flag.
			const badge = DOM.append(element, DOM.$('span.unwrapped-arcade-score-badge', { 'aria-hidden': 'true' }));
			const caret = DOM.append(badge, DOM.$('span.unwrapped-arcade-score-caret'));
			const tag = DOM.append(badge, DOM.$('span.unwrapped-arcade-score-flag'));
			// Narrow stages sign with the short name.
			DOM.append(tag, DOM.$('span.unwrapped-arcade-score-flag-long')).textContent = flag;
			DOM.append(tag, DOM.$('span.unwrapped-arcade-score-flag-short')).textContent = shortFlag;
			const row = { element, value: text, size: valueElement, text: value, caret, flag: tag, ink, rank: rankElement, icon: iconElement, label: labelElement };
			this.colorRow(row);
			rows.push(row);
		};
		const you = localize('unwrapped.arcade.you', "You {0}", year.year);
		const youShort = localize('unwrapped.arcade.youNow', "You");
		year.finale.forEach((stat, index) => add(String(index + 1), stat.icon, stat.value, stat.label, index, you, false, youShort));
		// The bonus round: Kayla's rhythm chapter, its title and the hour.
		const rhythm = year.chapter('rhythm') ?? year.chapter('editorRhythm');
		if (rhythm) {
			add('', Codicon.watch, rhythm.value, localize('unwrapped.arcade.bonus.label', "{0} Busiest hour", rhythm.title), 4, localize('unwrapped.arcade.bonus', "Bonus"), false);
		}
		if (this.run) {
			const days = this.run.won
				? localize('unwrapped.arcade.run.won', "Your game: every day eaten")
				: this.run.days === 1 ? localize('unwrapped.arcade.run.day', "Your game: 1 day eaten") : localize('unwrapped.arcade.run.days', "Your game: {0} days eaten", formatUnwrappedNumber(this.run.days));
			const flag = this.run.newBest ? localize('unwrapped.arcade.newBest', "New best") : localize('unwrapped.arcade.youNow', "You");
			add('', this.run.won ? Codicon.trophy : Codicon.game, formatUnwrappedNumber(this.run.score), this.run.chain >= 3 ? localize('unwrapped.arcade.run.chain', "{0}, best chain x{1}", days, this.run.chain) : days, 5, flag, true);
		}
		this.rowsCache = rows;
		this.sizeRows();
		// Kayla's verdict with its tagline, or her opening chapter for a year without chat.
		const verdict = year.verdict;
		const opener = year.chapter(year.hasChat ? 'year' : 'editor');
		this.tableVerdict.textContent = verdict ? localize('unwrapped.arcade.verdict', "You're {0}.", verdict.title) : opener?.title ?? '';
		this.tableTagline.textContent = verdict ? verdict.tagline : opener ? localize('unwrapped.arcade.openerCaption', "{0} {1}", opener.value, opener.caption) : '';
	}

	// #endregion

	// #region Input

	private registerInput(): void {
		this._register(DOM.addDisposableListener(this.stage, DOM.EventType.KEY_DOWN, e => this.onKey(e)));
		this._register(DOM.addDisposableListener(this.stage, DOM.EventType.FOCUS, () => {
			this.keyboardFocus = this.stage.matches(':focus-visible');
			this.draw();
		}));
		this._register(DOM.addDisposableListener(this.stage, DOM.EventType.BLUR, () => {
			this.keyboardFocus = false;
			this.draw();
		}));
		// Leaving the game for the Command Palette or another part of the window pauses it, so the snake never crashes
		// while you can't steer it.
		this._register(DOM.addDisposableListener(this.element, DOM.EventType.FOCUS_OUT, (e: FocusEvent) => {
			const next = e.relatedTarget;
			if ((this.phase === 'play' || this.phase === 'ready') && !this.reduced && !(DOM.isHTMLElement(next) && this.element.contains(next))) {
				this.togglePause();
			}
		}));
		this._register(DOM.addDisposableListener(this.stage, DOM.EventType.POINTER_MOVE, e => {
			this.hoverPoint = { x: e.offsetX, y: e.offsetY };
			this.updateCursor();
			if (!this.loop.running) {
				this.draw();
			}
		}));
		this._register(DOM.addDisposableListener(this.stage, DOM.EventType.POINTER_LEAVE, () => {
			this.hoverPoint = undefined;
			if (!this.loop.running) {
				this.draw();
			}
		}));
		this._register(DOM.addDisposableListener(this.stage, DOM.EventType.POINTER_DOWN, e => {
			if (e.button !== 0) {
				return;
			}
			const point = this.renderer.hit(this.currentView(), e.offsetX, e.offsetY) ?? this.minimapHit(e.offsetX, e.offsetY);
			if (!point) {
				return;
			}
			e.preventDefault();
			this.stage.focus();
			this.onBoardClick(point);
		}));
	}

	private directionOf(e: KeyboardEvent): IArcadePoint | undefined {
		switch (e.key) {
			case 'ArrowUp': return arcadeUp;
			case 'ArrowDown': return arcadeDown;
			case 'ArrowLeft': return arcadeLeft;
			case 'ArrowRight': return arcadeRight;
		}
		switch (e.code) {
			case 'KeyW': return arcadeUp;
			case 'KeyS': return arcadeDown;
			case 'KeyA': return arcadeLeft;
			case 'KeyD': return arcadeRight;
		}
		return undefined;
	}

	private onKey(e: KeyboardEvent): void {
		if (e.target !== this.stage || e.ctrlKey || e.metaKey || e.altKey || this.context.isChordPending()) {
			return;
		}
		const direction = this.directionOf(e);
		if (direction) {
			DOM.EventHelper.stop(e, true);
			if (e.repeat && !this.reduced) {
				return;
			}
			this.onDirection(direction);
			return;
		}
		if (e.key === ' ') {
			DOM.EventHelper.stop(e, true);
			if (!e.repeat) {
				this.togglePause();
			}
		} else if (e.key === 'm' || e.key === 'M') {
			DOM.EventHelper.stop(e, true);
			if (!e.repeat) {
				this.toggleSound();
			}
		} else if (e.key === 'Enter') {
			DOM.EventHelper.stop(e, true);
			if (!e.repeat) {
				this.newGame();
			}
		} else if (e.key === 'Escape' && (this.isPlaying() || this.isGameOver())) {
			DOM.EventHelper.stop(e, true);
			this.restart();
		}
	}

	get help(): readonly string[] {
		const chat = this.context.year.hasChat;
		return [
			chat
				? localize('unwrapped.arcade.help.board', "Your year is a game of Snake: one cell per day, weeks left to right. Every day you showed up is food, brighter when you were busier, and eating it scores its chat turns. The high score to beat is your whole year.")
				: localize('unwrapped.arcade.help.boardSaves', "Your year is a game of Snake: one cell per day, weeks left to right. Every day you saved something is food, brighter when you were busier, and eating it scores its saves. The high score to beat is your whole year."),
			this.reduced
				? localize('unwrapped.arcade.help.keysReduced', "Arrow keys or W, A, S and D: play, and move one step. Enter: new game. Escape: back to Attract, the demo of your year. M: sound on or off; it starts off and plays VS Code's own sounds. Running into your own tail ends the game. The board wraps around at every edge.")
				: localize('unwrapped.arcade.help.keys', "Arrow keys or W, A, S and D: play, and steer. Space: pause. Enter: new game. Escape: back to Attract, the demo of your year. M: sound on or off; it starts off and plays VS Code's own sounds. Running into your own tail ends the game. The board wraps around at every edge."),
			chat
				? localize('unwrapped.arcade.help.pointer', "Click the board or an arrow keycap to play. While playing, click a day to turn toward it. Hover a day to see its chat turns, saves and commits.")
				: localize('unwrapped.arcade.help.pointerSaves', "Click the board or an arrow keycap to play. While playing, click a day to turn toward it. Hover a day to see its saves and commits."),
			localize('unwrapped.arcade.help.commits', "A green bar at the edge of a day means you committed that day, like the source control marks in the editor's gutter."),
			localize('unwrapped.arcade.help.ghost', "After your first game, your best game replays beside you, step for step, like a collaborator's cursor."),
			localize('unwrapped.arcade.help.reduced', "With reduced motion, the snake moves one step each time you press an arrow key."),
		];
	}

	private isPlaying(): boolean {
		return this.phase === 'play' || this.phase === 'paused' || this.phase === 'ready';
	}

	/** After a game ends, until the next one or the attract mode starts. */
	private isGameOver(): boolean {
		return this.phase === 'over' || (!this.finaleFromDemo && (this.phase === 'reveal' || this.phase === 'scores'));
	}

	private onDirection(direction: IArcadePoint): void {
		if (this.moment !== undefined) {
			this.moment = undefined;
		}
		if (this.isPlaying() && this.game) {
			if (this.phase === 'paused') {
				this.setPhase('play');
				this.startLoop();
			}
			if (this.reduced) {
				this.stepByHand(direction);
			} else {
				this.game.turn(direction);
			}
			return;
		}
		if (this.phase === 'over') {
			return;
		}
		// Take over the demo where its caret is; anywhere else, start on January 1.
		const takeOver = !this.reduced && (this.phase === 'demo' || this.phase === 'final') && this.game;
		this.startGame(takeOver ? this.game!.head : undefined, direction);
	}

	private onBoardClick(point: IArcadePoint): void {
		if (this.isPlaying() && this.game) {
			if (this.phase === 'paused') {
				this.togglePause();
				return;
			}
			const direction = this.towards(this.game.head, point, this.game.heading);
			if (direction) {
				this.onDirection(direction);
			}
			return;
		}
		if (this.phase !== 'over') {
			const takeOver = !this.reduced && (this.phase === 'demo' || this.phase === 'final') && this.game;
			const start = takeOver ? this.game!.head : { x: 0, y: this.board.offset };
			this.startGame(start, this.towards(start, point, arcadeRight) ?? arcadeRight);
		}
	}

	/** The turn that heads toward a day the shortest way around the board, preferring a real turn. */
	private towards(from: IArcadePoint, to: IArcadePoint, heading: IArcadePoint): IArcadePoint | undefined {
		const weeks = this.board.weeks;
		let dx = arcadeMod(to.x - from.x, weeks);
		if (dx > weeks / 2) {
			dx -= weeks;
		}
		let dy = arcadeMod(to.y - from.y, arcadeRows);
		if (dy > arcadeRows / 2) {
			dy -= arcadeRows;
		}
		const horizontal = dx === 0 ? undefined : dx > 0 ? arcadeRight : arcadeLeft;
		const vertical = dy === 0 ? undefined : dy > 0 ? arcadeDown : arcadeUp;
		const turning = heading.x !== 0 ? vertical : horizontal;
		const along = heading.x !== 0 ? horizontal : vertical;
		if (turning) {
			return turning;
		}
		return along && (along.x !== -heading.x || along.y !== -heading.y) ? along : undefined;
	}

	private togglePause(): void {
		if ((this.phase === 'play' || this.phase === 'ready') && !this.reduced) {
			this.setPhase('paused');
			this.play(Sound.break);
			this.context.announce(localize('unwrapped.arcade.announce.paused', "Paused."));
		} else if (this.phase === 'paused') {
			this.setPhase('play');
			this.context.announce(localize('unwrapped.arcade.announce.resumed', "Playing."));
			this.startLoop();
		}
	}

	private toggleSound(): void {
		this.sound = !this.sound;
		this.context.announce(this.sound ? localize('unwrapped.arcade.announce.soundOn', "Sound on.") : localize('unwrapped.arcade.announce.soundOff', "Sound off."));
		this.updateStatus();
		this.play(Sound.success);
	}

	/** Plays one of VS Code's own sounds, only after you turned sound on, and only for your own game. */
	private play(sound: Sound): void {
		if (this.sound && this.visible && this.moment === undefined) {
			void this.signals.playSound(sound, false, AcknowledgeDocCommentsToken);
		}
	}

	/** Hides New Game; if it had focus, the board takes it, so the keys keep working. */
	private hideNewGame(): void {
		if (DOM.getActiveElement() === this.newGameButton) {
			this.stage.focus();
		}
		this.newGameButton.style.display = 'none';
	}

	private onPrimary(): void {
		if (this.isPlaying()) {
			this.togglePause();
		} else {
			this.newGame();
		}
	}

	/** What a day with nothing to eat says: a day off only when nothing happened at all. */
	private zeroLabel(day: IUnwrappedDay): string {
		if (!day.turns && !day.saves && !day.commits) {
			return localize('unwrapped.arcade.dayOff', "A day off");
		}
		return this.context.year.hasChat ? localize('unwrapped.arcade.noTurns', "No chat turns") : localize('unwrapped.arcade.noSaves', "No saves");
	}

	/** The day under a point on the minimap, as the copy of it nearest the caret. */
	private minimapHit(x: number, y: number): IArcadePoint | undefined {
		const layout = this.layoutInfo;
		if (!layout || !this.minimapShown()) {
			return undefined;
		}
		const minimap = layout.minimap;
		const pitch = minimap.cell + 1;
		const week = Math.floor((x - minimap.x) / pitch);
		const row = Math.floor((y - minimap.y) / pitch);
		if (week < 0 || week >= this.board.weeks || row < 0 || row >= arcadeRows) {
			return undefined;
		}
		const near = this.game?.head.x ?? 0;
		return { x: week + Math.round((near - week) / this.board.weeks) * this.board.weeks, y: row };
	}

	private minimapShown(): boolean {
		const phase = this.phase;
		return phase === 'demo' || phase === 'play' || phase === 'paused' || phase === 'ready' || phase === 'final' || phase === 'over';
	}

	private updateCursor(): void {
		const point = this.hoverPoint ? this.renderer.hit(this.currentView(), this.hoverPoint.x, this.hoverPoint.y) ?? this.minimapHit(this.hoverPoint.x, this.hoverPoint.y) : undefined;
		this.stage.style.cursor = point && this.phase !== 'over' ? 'pointer' : '';
	}

	// #endregion

	// #region Flow

	/** Starts from the top: the demo with motion, or the still with reduced motion. */
	private begin(): void {
		this.loop.stop();
		this.effects.clear();
		this.hints = [];
		this.callouts = [];
		this.lenses = [];
		this.undo = undefined;
		this.waveAt = undefined;
		this.flashAt = undefined;
		this.crashAt = undefined;
		this.laneAt = undefined;
		this.shake = 0;
		this.hold = 0;
		this.accumulator = 0;
		this.game = undefined;
		this.moment = undefined;
		this.finaleFromDemo = true;
		if (this.reduced) {
			this.showScores(true);
			this.draw();
			return;
		}
		this.shownScore = 0;
		this.bonusShown = false;
		this.setPhase('title');
		this.startLoop();
	}

	private setPhase(phase: ArcadePhase): void {
		this.phase = phase;
		this.phaseAt = this.time;
		if (phase !== 'paused') {
			this.pauseBlink.clear();
		}
		this.element.dataset.phase = phase;
		this.element.classList.toggle('motion', !this.reduced && this.moment === undefined);
		if (phase === 'reveal') {
			this.waveAt = undefined;
		}
		const scores = phase === 'scores' || phase === 'reveal';
		this.table.classList.toggle('shown', phase === 'scores');
		this.marquee.classList.toggle('shown', phase === 'title');
		this.banner.classList.toggle('shown', phase === 'final' || phase === 'over');
		this.prompt.classList.toggle('shown', phase === 'title' || phase === 'dive' || phase === 'demo' || phase === 'final');
		this.headerTitle.textContent = scores
			? localize('unwrapped.arcade.highScores', "High scores")
			: localize('unwrapped.arcade.title', "Play your year.");
		this.headerTitle.classList.toggle('hidden', phase === 'title');
		this.updateStatus();
		this.placeOverlays();
		this.updateCursor();
	}

	/** Wants frames; while the editor is hidden the loop waits and picks up when it shows again. */
	private startLoop(): void {
		if (!this.reduced && this.moment === undefined) {
			this.loop.start();
		}
	}

	private newGame(): void {
		this.startGame(undefined, arcadeRight);
	}

	private startGame(start: IArcadePoint | undefined, direction: IArcadePoint): void {
		this.moment = undefined;
		const from = start ?? { x: 0, y: this.board.offset };
		this.viewFrom = this.currentView();
		// A new game undoes the days already lit, rippling out from where it starts.
		this.undo = this.game && !this.reduced ? { eaten: this.game.eaten.slice(), at: this.time, origin: from } : undefined;
		this.effects.clear();
		this.hints = [];
		this.callouts = [];
		this.lenses = [];
		this.crashAt = undefined;
		this.laneAt = undefined;
		this.hold = 0;
		this.accumulator = 0;
		this.shownScore = 0;
		this.game = new ArcadeGame(this.board, from, direction, 3, this.time);
		this.lead = direction.x !== 0 ? direction.x : this.lead;
		this.cameraVelocity = 0;
		this.shownScore = this.game.score;
		this.finaleFromDemo = false;
		this.pushCallout({ text: localize('unwrapped.arcade.callout.turn', "Your turn"), caption: localize('unwrapped.arcade.callout.turnCaption', "Eat your days. Don't run into your tail."), at: this.time, ink: 0 });
		this.camera = this.targetCamera(this.game, 1);
		this.context.announce(this.reduced
			? localize('unwrapped.arcade.announce.startReduced', "Game on. Each arrow key moves the snake one step.")
			: localize('unwrapped.arcade.announce.start', "Game on. Steer with the arrow keys, Space pauses."));
		this.play(Sound.requestSent);
		if (this.game.won) {
			// The day you started on was the whole year.
			this.game.over = true;
			this.endGame(true);
			return;
		}
		if (this.reduced) {
			this.setPhase('play');
			this.snapCamera(true);
			this.updateHeader();
			this.draw();
			return;
		}
		this.setPhase('ready');
		this.startLoop();
	}

	/** One step per key press, for reduced motion. */
	private stepByHand(direction: IArcadePoint): void {
		const game = this.game!;
		const heading = game.heading;
		if (direction.x === -heading.x && direction.y === -heading.y) {
			return;
		}
		if (direction.x !== heading.x || direction.y !== heading.y) {
			game.turn(direction);
		}
		const result = game.step(this.time);
		if (result.eat) {
			this.onEat(result.eat);
		}
		this.shownScore = game.score;
		if (result.crashed || result.won) {
			game.over = true;
			this.endGame(result.won);
			return;
		}
		this.snapCamera(false);
		this.updateStatusText();
		this.updateHeader();
		this.draw();
	}

	private endGame(won: boolean): void {
		const game = this.game!;
		const newBest = this.best !== undefined && game.score > this.best.score;
		if (!this.best || newBest) {
			this.best = { score: game.score, trail: game.trail.slice(), lengths: game.lengths.slice() };
		}
		this.run = { score: game.score, days: game.daysEaten, chain: game.bestChain, won, newBest };
		this.trailRuns = arcadeBoardRuns(this.board, game.trail);
		this.crashAt = won ? undefined : this.time;
		this.effects.flush();
		this.shownScore = game.score;
		// The end of the game is the moment now: callouts still waiting give way, and their hints show at once.
		this.callouts = [];
		this.hints = this.hints.map(hint => hint.at > this.time ? { ...hint, at: this.time } : hint);
		this.context.announce(won
			? localize('unwrapped.arcade.announce.won', "You ate your whole year: {0}.", this.unit(game.score))
			: newBest
				? game.daysEaten === 1
					? localize('unwrapped.arcade.announce.newBestOne', "Game over. A new best: {0} in 1 day.", this.unit(game.score))
					: localize('unwrapped.arcade.announce.newBest', "Game over. A new best: {0} in {1} days.", this.unit(game.score), formatUnwrappedNumber(game.daysEaten))
				: game.daysEaten === 1
					? localize('unwrapped.arcade.announce.overOne', "Game over. You scored {0} in 1 day.", this.unit(game.score))
					: localize('unwrapped.arcade.announce.over', "Game over. You scored {0} in {1} days.", this.unit(game.score), formatUnwrappedNumber(game.daysEaten)));
		this.play(won ? Sound.confetti : Sound.error);
		this.bannerValue.textContent = formatUnwrappedNumber(game.score);
		this.bannerTitle.textContent = won ? localize('unwrapped.arcade.won', "You ate your whole year.") : newBest ? localize('unwrapped.arcade.newBestTitle', "New best.") : localize('unwrapped.arcade.over', "Game over.");
		this.bannerCaption.textContent = won
			? localize('unwrapped.arcade.wonCaption', "Every day you showed up, eaten. That ties your year.")
			: localize('unwrapped.arcade.overCaption', "You ran into your own tail. Press Enter to play again.");
		this.renderRows();
		if (this.reduced) {
			this.showScores(false);
			this.draw();
			return;
		}
		this.shake = won ? 0 : 7;
		this.setPhase('over');
		this.startLoop();
	}

	/** The high scores, settled: after the demo, after a game, or as the still for reduced motion. */
	private showScores(fromDemo: boolean): void {
		if (fromDemo) {
			const demo = this.simulateDemo(this.route.length - 1);
			this.game = demo.game;
			this.hints = demo.hints;
			this.laneAt = undefined;
			this.shownScore = demo.game.score;
		}
		this.crashAt = undefined;
		this.renderRows();
		for (const row of this.rowsCache) {
			row.element.classList.add('shown', 'typed');
			row.value.textContent = row.text;
		}
		this.setPhase('scores');
		if (this.run) {
			// Your game is the last row; on a short editor, scroll it into view.
			this.tableList.scrollTop = this.tableList.scrollHeight;
		}
		this.updateHeader();
	}

	/** Plays the demo instantly up to a step, for stills and the finale. */
	private simulateDemo(until: number): { game: ArcadeGame; hints: IArcadeHint[]; lenses: IArcadeLens[]; lane: boolean } {
		const route = this.route;
		const start = route[0].point;
		const next = route[1]?.point ?? start;
		const game = new ArcadeGame(this.board, start, { x: next.x - start.x, y: next.y - start.y }, 3, -1e9);
		const hints: IArcadeHint[] = [];
		let lane = false;
		if (game.startEat) {
			const hint = this.demoHint(game.startEat, -1e9);
			if (hint) {
				hints.push(hint);
			}
			lane = game.startEat.streakComplete;
		}
		for (let i = 1; i <= Math.min(until, route.length - 1); i++) {
			const from = route[i - 1].point;
			const to = route[i].point;
			game.steer({ x: to.x - from.x, y: to.y - from.y });
			const result = game.step(-1e9);
			if (result.eat) {
				const hint = this.demoHint(result.eat, -1e9);
				if (hint) {
					hints.push(hint);
				}
				lane ||= result.eat.streakComplete;
			}
		}
		if (until >= route.length - 1) {
			hints.push(this.todayHint(-1e9));
		}
		const lenses: IArcadeLens[] = [];
		for (const [index, month] of this.monthEnds) {
			if (index <= until) {
				lenses.push({ month, text: this.lensTexts[month], at: -1e9 });
			}
		}
		return { game, hints, lenses, lane };
	}

	private dayLabel(slot: number, weekday = true): string {
		const day = this.board.day(slot);
		return day ? new Date(day.date).toLocaleDateString(undefined, weekday ? { weekday: 'short', month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric' }) : '';
	}

	/** The milestones the demo stops for. */
	private demoHint(eat: IArcadeEat, at: number): IArcadeHint | undefined {
		const board = this.board;
		if (eat.busiest) {
			return { point: eat.point, value: localize('unwrapped.arcade.hint.busiest', "{0}!", this.unit(eat.value)), label: localize('unwrapped.arcade.hint.busiestLabel', "Your busiest day, {0}", this.dayLabel(eat.slot, false)), at, ink: 4, rank: 0 };
		}
		if (eat.streakComplete) {
			const length = board.streakSlots.length;
			return { point: eat.point, value: localize('unwrapped.arcade.hint.streak', "x{0}", length), label: localize('unwrapped.arcade.hint.streakLabel', "{0} days in a row, your longest streak", length), at, ink: 3, rank: 1 };
		}
		if (eat.slot === board.firstSlot) {
			return { point: eat.point, value: this.dayLabel(eat.slot, false), label: localize('unwrapped.arcade.hint.first', "Day one: {0}", this.unit(eat.value)), at, ink: 0, rank: 2 };
		}
		if (eat.slot === board.hundredthSlot) {
			return { point: eat.point, value: localize('unwrapped.arcade.hint.hundred', "100 days"), label: localize('unwrapped.arcade.hint.hundredLabel', "of showing up, on {0}", this.dayLabel(eat.slot, false)), at, ink: 2, rank: 4 };
		}
		return undefined;
	}

	/** Today, on its own day. A recap made after the year ends stops at December 31, which says so instead. */
	private todayHint(at: number): IArcadeHint {
		const slot = this.board.todaySlot;
		const point = this.board.pointOf(slot);
		return slot === this.board.offset + this.context.year.days.length - 1
			? { point, value: this.dayLabel(slot, false), label: localize('unwrapped.arcade.hint.lastDay', "The last day of the year"), at, ink: 1, rank: 3 }
			: { point, value: localize('unwrapped.arcade.hint.today', "Today"), label: this.dayLabel(slot, false), at, ink: 1, rank: 3 };
	}

	/** What the game does when a day gets eaten: sparks, a token for the score, milestones. */
	private onEat(eat: IArcadeEat): void {
		this.biteAt = this.time;
		const demo = this.phase === 'demo';
		const value = eat.value;
		const before = this.game ? this.game.score - value : 0;
		if (!this.reduced) {
			const palette = this.renderer.colors;
			// One 0 or 1 per chat turn, in the chart colors.
			const sparkColors = palette.highContrast ? [palette.foreground] : [palette.lit[4], palette.lit[4], ...palette.inks.slice(1, 5)];
			if (eat.busiest) {
				this.effects.burst(eat.point, Math.min(120, value), sparkColors, 1.9);
				this.shake = 6;
				this.punchAt = this.time;
				this.flashAt = this.time;
			} else {
				this.effects.burst(eat.point, Math.min(36, value), sparkColors, 1);
			}
			if (!this.effects.token(eat.point, localize('unwrapped.arcade.token', "+{0}", formatUnwrappedNumber(value)), value, palette.foreground)) {
				this.shownScore += value;
			}
		}
		let hint = demo ? this.demoHint(eat, this.time) : this.playHint(eat);
		const callout = this.callout(eat, before, demo);
		if (callout && !this.reduced) {
			const at = this.pushCallout(hint ? { ...callout, point: hint.point } : callout);
			if (hint && at !== undefined) {
				// The hint waits for its callout to land on the day.
				hint = { ...hint, at: at + arcadeCalloutLife - 120 };
			}
		}
		if (hint) {
			// Without motion the clock stands still, so it shows already settled.
			this.hints.push(this.reduced ? { ...hint, at: this.time - 1e5 } : hint);
		}
		if (!demo) {
			this.play(eat.busiest ? Sound.confetti : eat.streakComplete ? Sound.taskCompleted : callout ? Sound.success : Sound.diffLineInserted);
		}
		// The two biggest moments are spoken, in the demo too; the smaller ones stay quiet.
		if (eat.streakComplete) {
			this.laneAt = this.reduced ? this.time - 1e5 : this.time;
			this.context.announce(localize('unwrapped.arcade.announce.streak', "{0} days in a row.", this.board.streakSlots.length));
		}
		if (eat.busiest) {
			this.context.announce(localize('unwrapped.arcade.announce.busiest', "Your busiest day: {0}.", this.unit(value)));
		}
		if (demo && (eat.busiest || eat.streakComplete)) {
			this.hold = eat.busiest ? 1300 : 1500;
		} else if (demo && (eat.slot === this.board.firstSlot || eat.slot === this.board.hundredthSlot)) {
			this.hold = 650;
		}
	}

	/**
	 * Queues a callout so it never hides the one before it. A milestone bumps a running total that hasn't had its
	 * moment. Returns when it shows, or undefined when it gave way.
	 */
	private pushCallout(callout: IArcadeCallout): number | undefined {
		// Running totals that haven't had their moment give way to what's happening now: a newer total replaces the one
		// waiting, and a milestone clears them all, so the queue never falls behind the score.
		if (callout.minor) {
			const waiting = this.callouts[this.callouts.length - 1];
			if (waiting?.minor && waiting.at > this.time) {
				this.callouts.pop();
			}
		} else {
			this.callouts = this.callouts.filter(queued => !queued.minor || queued.at <= this.time);
		}
		let last = this.callouts[this.callouts.length - 1];
		if (last?.minor && !callout.minor && callout.at - last.at < 500) {
			this.callouts.pop();
			last = this.callouts[this.callouts.length - 1];
		}
		if (callout.minor && last && !last.minor && callout.at - last.at < 2500) {
			return undefined;
		}
		// One that lands on its day gets to finish landing.
		const at = last ? Math.max(callout.at, last.at + (last.point ? arcadeCalloutLife - 100 : 1300)) : callout.at;
		this.callouts.push({ ...callout, at });
		return at;
	}

	/** The big arcade moments: day one, 100 days, your busiest day, your streak, and every 500 (50 days while you play). */
	private callout(eat: IArcadeEat, before: number, demo: boolean): IArcadeCallout | undefined {
		// The same order as the hints, so a callout always lands on its own hint.
		if (eat.busiest) {
			return { text: localize('unwrapped.arcade.callout.busiest', "{0}!", this.unit(eat.value)).toLocaleUpperCase(), caption: localize('unwrapped.arcade.callout.busiestCaption', "Your busiest day"), at: this.time, ink: 4 };
		}
		if (eat.streakComplete) {
			const length = this.board.streakSlots.length;
			return { text: localize('unwrapped.arcade.callout.streak', "x{0}", length), caption: localize('unwrapped.arcade.callout.streakCaption', "{0} days in a row", length), at: this.time, ink: 3 };
		}
		if (demo && eat.slot === this.board.firstSlot) {
			return { text: localize('unwrapped.arcade.callout.first', "Day one"), caption: this.dayLabel(eat.slot, false), at: this.time, ink: 0 };
		}
		if (demo && eat.slot === this.board.hundredthSlot) {
			return { text: localize('unwrapped.arcade.hint.hundred', "100 days"), caption: localize('unwrapped.arcade.callout.hundredCaption', "of showing up"), at: this.time, ink: 2 };
		}
		const score = before + eat.value;
		const step = 500;
		if (demo && Math.floor(score / step) > Math.floor(before / step)) {
			return { text: formatUnwrappedNumber(Math.floor(score / step) * step), caption: this.board.hasChat ? localize('unwrapped.arcade.callout.turns', "chat turns and counting") : localize('unwrapped.arcade.callout.saves', "saves and counting"), at: this.time, ink: 0, minor: true };
		}
		if (!demo && eat.chain >= 5 && eat.chain % 5 === 0) {
			return { text: localize('unwrapped.arcade.callout.chain', "x{0}", eat.chain), caption: localize('unwrapped.arcade.callout.chainCaption', "days eaten back to back"), at: this.time, ink: 2 };
		}
		if (!demo && eat.count % 50 === 0) {
			return { text: localize('unwrapped.arcade.callout.days', "{0} days", formatUnwrappedNumber(eat.count)), caption: localize('unwrapped.arcade.callout.daysCaption', "eaten this game"), at: this.time, ink: 2 };
		}
		return undefined;
	}

	/** Milestones while you play: your busiest day, your streak, and every 50 days. */
	private playHint(eat: IArcadeEat): IArcadeHint | undefined {
		if (eat.busiest || eat.streakComplete) {
			return this.demoHint(eat, this.time);
		}
		if (eat.count % 50 === 0) {
			return { point: eat.point, value: localize('unwrapped.arcade.hint.eaten', "{0} days", formatUnwrappedNumber(eat.count)), label: localize('unwrapped.arcade.hint.eatenLabel', "eaten this game"), at: this.time, ink: 2 };
		}
		return undefined;
	}

	// #endregion

	// #region Frame

	private tick(delta: number): boolean {
		this.time += delta;
		const since = this.time - this.phaseAt;
		const arrived = this.effects.update(delta);
		if (arrived) {
			this.shownScore += arrived;
			this.scoreBumpAt = this.time;
		}
		this.shake = Math.max(0, this.shake - delta * 0.012);
		switch (this.phase) {
			case 'title': {
				// The title types itself in, then the year does.
				const title = localize('unwrapped.arcade.title', "Play your year.");
				this.marqueeText.textContent = title.slice(0, Math.ceil(clamp(since / 600, 0, 1) * title.length));
				if (since >= titleDuration) {
					this.viewFrom = this.currentView();
					const start = this.route[0].point;
					const next = this.route[1]?.point ?? start;
					this.game = new ArcadeGame(this.board, start, { x: next.x - start.x, y: next.y - start.y }, 3, this.time);
					this.routeIndex = 0;
					this.lead = 1;
					this.camera = this.targetCamera(this.game, 0);
					this.cameraVelocity = 0;
					this.setPhase('dive');
				}
				break;
			}
			case 'dive':
				this.followCamera(delta);
				if (since >= diveDuration) {
					this.accumulator = 0;
					this.setPhase('demo');
					if (this.game?.startEat) {
						// January 1 itself, when you showed up that day.
						this.onEat(this.game.startEat);
					}
				}
				break;
			case 'demo':
				this.advanceDemo(delta);
				this.followCamera(delta);
				break;
			case 'final':
				this.followCamera(delta);
				if (since >= finalDuration) {
					this.shownScore = this.game!.score;
					this.viewFrom = this.currentView();
					this.renderRows();
					this.setPhase('reveal');
					this.context.announce(localize('unwrapped.arcade.announce.scores', "High scores. Press Enter to play."));
				}
				break;
			case 'reveal':
				if (this.waveAt === undefined && since >= revealDuration * 0.7) {
					this.waveAt = this.time;
				}
				this.table.classList.toggle('shown', since >= revealDuration * 0.92);
				this.typeRows(since);
				if (since >= revealDuration + this.rowsCache.length * 240 + 900) {
					this.setPhase('scores');
				}
				break;
			case 'ready':
				this.followCamera(delta);
				if (since >= readyDuration) {
					this.accumulator = 0;
					this.setPhase('play');
				}
				break;
			case 'play':
				this.advancePlay(delta);
				this.followCamera(delta);
				break;
			case 'paused':
				break;
			case 'over':
				if (since >= overDuration) {
					this.shownScore = this.game!.score;
					// A game that went around the year ends on a later copy of it; start the zoom out from the year itself.
					const view = this.currentView();
					const pitch = view.cell + view.gap;
					const laps = Math.floor(((view.left + view.right) / 2 - view.originX) / pitch / this.board.weeks);
					this.viewFrom = laps ? { ...view, originX: view.originX + laps * this.board.weeks * pitch } : view;
					this.setPhase('reveal');
				}
				break;
			case 'scores':
				break;
		}
		this.updateHeader();
		if (this.phase === 'paused') {
			this.draw();
			// Anything still landing finishes smoothly before the loop rests.
			const landing = this.callouts.some(callout => this.time - callout.at < arcadeCalloutLife)
				|| this.hints.some(hint => this.time - hint.at < 300);
			if (this.effects.busy || this.shake > 0 || landing) {
				return true;
			}
			this.blinkWhilePaused();
			return false;
		}
		this.draw();
		// Nothing moves on the settled high scores, so the loop rests until something does, once every callout and hint
		// has landed.
		const landing = this.callouts.some(callout => this.time - callout.at < arcadeCalloutLife) || this.hints.some(hint => this.time - hint.at < 300);
		return !(this.phase === 'scores' && !this.effects.busy && this.shake === 0 && !landing);
	}

	private advanceDemo(delta: number): void {
		const game = this.game!;
		if (!this.bonusShown && this.routeIndex >= Math.floor(this.route.length * 0.94)) {
			// The bonus round: Kayla's rhythm chapter, your busiest hour.
			this.bonusShown = true;
			const rhythm = this.context.year.chapter('rhythm') ?? this.context.year.chapter('editorRhythm');
			if (rhythm) {
				this.pushCallout({ text: rhythm.value, caption: localize('unwrapped.arcade.callout.hour', "{0} Your busiest hour.", rhythm.title), at: this.time, ink: 1 });
			}
		}
		const duration = () => this.route[this.routeIndex]?.duration ?? 60;
		if (this.hold > 0) {
			// The demo lingers on a milestone; the last move still finishes.
			this.hold -= delta;
			this.accumulator = Math.min(duration(), this.accumulator + delta);
			if (this.hold > 0) {
				return;
			}
			this.hold = 0;
		} else {
			this.accumulator += delta;
		}
		while (this.routeIndex < this.route.length - 1 && this.accumulator >= duration()) {
			this.accumulator -= duration();
			const from = this.route[this.routeIndex].point;
			const to = this.route[this.routeIndex + 1].point;
			game.steer({ x: to.x - from.x, y: to.y - from.y });
			const result = game.step(this.time);
			this.routeIndex++;
			const month = this.monthEnds.get(this.routeIndex);
			if (month !== undefined) {
				this.lenses.push({ month, text: this.lensTexts[month], at: this.time });
			}
			if (result.eat) {
				this.onEat(result.eat);
				if (this.hold > 0) {
					this.accumulator = 0;
					break;
				}
			}
		}
		this.updateStatusText();
		if (this.routeIndex >= this.route.length - 1 && this.hold === 0 && this.accumulator >= duration()) {
			this.finishDemo();
		}
	}

	private finishDemo(): void {
		// The total has the stage now: callouts still waiting give way, and their hints show at once.
		this.callouts = this.callouts.filter(callout => callout.at <= this.time);
		this.hints = this.hints.map(hint => hint.at > this.time ? { ...hint, at: this.time } : hint);
		// Today lands with the high scores, once the total has had the stage.
		this.hints.push(this.todayHint(this.time + finalDuration));
		const year = this.context.year;
		const chapter = year.chapter(year.hasChat ? 'year' : 'editor');
		this.bannerValue.textContent = formatUnwrappedNumber(this.board.total);
		this.bannerTitle.textContent = chapter?.title ?? localize('unwrapped.arcade.title', "Play your year.");
		this.bannerCaption.textContent = chapter?.caption ?? '';
		this.setPhase('final');
	}

	private advancePlay(delta: number): void {
		const game = this.game!;
		this.accumulator += delta;
		const duration = playStepDuration(game.daysEaten);
		if (this.accumulator < duration) {
			return;
		}
		this.accumulator -= duration;
		const result = game.step(this.time);
		if (result.eat) {
			this.onEat(result.eat);
		}
		if (result.crashed || result.won) {
			this.accumulator = duration;
			this.game!.over = true;
			this.endGame(result.won);
		}
		this.updateStatusText();
	}

	/** Lets the high score rows type in one after another. */
	private typeRows(since: number): void {
		const rows = this.rowsCache;
		const start = revealDuration;
		for (let i = 0; i < rows.length; i++) {
			const local = since - start - i * 240;
			const row = rows[i];
			if (local < 0) {
				row.value.textContent = '';
				row.element.classList.remove('shown', 'typed');
				continue;
			}
			if (!row.element.classList.contains('shown')) {
				row.element.classList.add('shown');
				// On a short editor the rows scroll; keep the newest one in view.
				this.tableList.scrollTop = this.tableList.scrollHeight;
			}
			const count = Math.min(row.text.length, Math.ceil(local / 26));
			row.value.textContent = row.text.slice(0, count);
			row.element.classList.toggle('typed', count >= row.text.length);
		}
	}

	private updateHeader(): void {
		this.scoreValue.textContent = formatUnwrappedNumber(this.shownScore);
		// The score bumps when points land on it.
		const since = this.time - this.scoreBumpAt;
		const bump = !this.reduced && since >= 0 && since < 180 ? Math.sin(Math.PI * since / 180) : 0;
		this.scoreValue.style.transform = bump ? `scale(${1 + bump * 0.08})` : '';
	}

	// #endregion

	// #region Camera

	/**
	 * Where the camera wants to be: the caret about a third of the way in from the edge it is heading for, so you
	 * see what's coming. The heading only changes on a real turn left or right, never on a step up or down.
	 */
	private targetCamera(game: ArcadeGame, t: number): number {
		const layout = this.layoutInfo;
		if (!layout) {
			return 0;
		}
		const zoom = layout.zoom;
		const pitch = zoom.cell + zoom.gap;
		const from = game.body.length > 1 ? game.body[1] : game.previousHead;
		const x = from.x + (game.head.x - from.x) * t;
		// The demo always travels toward December, even on the ladder's steps back.
		if (game.direction.x !== 0 && this.phase !== 'demo') {
			this.lead = game.direction.x;
		}
		const anchor = zoom.left + (zoom.right - zoom.left) * (this.lead > 0 ? 2 / 3 : 1 / 3);
		const target = anchor - (x + 0.5) * pitch;
		if (this.isPlaying()) {
			return target;
		}
		// The demo stays inside the year, so January opens at the left edge and December closes at the right.
		return clamp(target, zoom.right - this.board.weeks * pitch + zoom.gap, zoom.left);
	}

	/** Follows with a critically damped spring, so the camera eases in and out and never jitters. */
	private followCamera(delta: number): void {
		if (!this.game) {
			return;
		}
		const target = this.targetCamera(this.game, this.progress());
		const smoothTime = this.phase === 'play' ? 0.38 : 0.55;
		const omega = 2 / smoothTime;
		const step = omega * Math.min(delta, 64) / 1000;
		const decay = 1 / (1 + step + 0.48 * step * step + 0.235 * step * step * step);
		const change = this.camera - target;
		const temp = (this.cameraVelocity + omega * change) * Math.min(delta, 64) / 1000;
		this.cameraVelocity = (this.cameraVelocity - omega * temp) * decay;
		this.camera = target + (change + temp) * decay;
	}

	/** With reduced motion the camera jumps a page at a time instead of scrolling. */
	private snapCamera(force: boolean): void {
		const layout = this.layoutInfo;
		const game = this.game;
		if (!layout || !game) {
			return;
		}
		const zoom = layout.zoom;
		const pitch = zoom.cell + zoom.gap;
		const x = this.camera + game.head.x * pitch;
		if (force || x < zoom.left + pitch || x > zoom.right - pitch * 2) {
			this.camera = zoom.left + (zoom.right - zoom.left) * 0.4 - (game.head.x + 0.5) * pitch;
		}
	}

	private progress(): number {
		if (this.phase === 'demo' && this.game && this.moment === undefined) {
			return clamp(this.accumulator / (this.route[this.routeIndex]?.duration ?? 1), 0, 1);
		}
		if (this.phase === 'play' && this.game && !this.reduced) {
			return clamp(this.accumulator / playStepDuration(this.game.daysEaten), 0, 1);
		}
		return 1;
	}

	private zoomView(): IArcadeView {
		const layout = this.layoutInfo!;
		const zoom = layout.zoom;
		const view = { cell: zoom.cell, gap: zoom.gap, originX: this.camera, originY: zoom.originY, ring: 1, left: zoom.left, right: zoom.right, chrome: 1 };
		const since = this.time - this.punchAt;
		const game = this.game;
		if (since < 0 || since >= 900 || !game || this.reduced) {
			return view;
		}
		// The camera punches in on the busiest day and settles back, keeping the caret where it is.
		const scale = 1 + 0.16 * Math.sin(Math.PI * since / 900);
		const pitch = zoom.cell + zoom.gap;
		const head = { x: view.originX + (game.head.x + 0.5) * pitch, y: view.originY + (arcadeMod(game.head.y, arcadeRows) + 0.5) * pitch };
		return {
			...view,
			cell: zoom.cell * scale,
			gap: zoom.gap * scale,
			originX: head.x - (game.head.x + 0.5) * pitch * scale,
			originY: head.y - (arcadeMod(game.head.y, arcadeRows) + 0.5) * pitch * scale,
		};
	}

	private stripView(title: boolean): IArcadeView {
		const strip = this.layoutInfo!.strip;
		return { cell: strip.cell, gap: strip.gap, originX: strip.originX, originY: title ? strip.titleY : strip.scoresY, ring: 0, left: strip.left, right: strip.right, chrome: 1 };
	}

	private currentView(): IArcadeView {
		if (!this.layoutInfo) {
			return { cell: 1, gap: 0, originX: 0, originY: 0, ring: 0, left: 0, right: 0, chrome: 0 };
		}
		const since = this.time - this.phaseAt;
		const ease = (duration: number) => unwrappedEase.inOut(clamp(since / duration, 0, 1));
		switch (this.phase) {
			case 'title':
				return this.stripView(true);
			case 'dive':
				return arcadeLerpView(this.viewFrom ?? this.stripView(true), this.zoomView(), ease(diveDuration));
			case 'ready':
				return arcadeLerpView(this.viewFrom ?? this.zoomView(), this.zoomView(), ease(readyDuration));
			case 'reveal':
				return arcadeLerpView(this.viewFrom ?? this.zoomView(), this.stripView(false), ease(revealDuration));
			case 'scores':
				return this.stripView(false);
			default:
				return this.zoomView();
		}
	}

	// #endregion

	// #region Drawing

	private draw(): void {
		const layout = this.layoutInfo;
		if (!layout || !this.visible) {
			return;
		}
		const view = this.currentView();
		const game = this.game;
		const since = this.time - this.phaseAt;
		const phase = this.phase;
		const zoomed = phase === 'demo' || phase === 'play' || phase === 'paused' || phase === 'ready' || phase === 'final' || phase === 'over' || phase === 'dive';
		let route: readonly (readonly IArcadePoint[])[] | undefined;
		let snake = true;
		if (phase === 'scores' || (phase === 'reveal' && since >= revealDuration * 0.75)) {
			if (this.finaleFromDemo) {
				// After the demo the whole year is selected, like Select All.
				route = this.yearRuns;
				snake = false;
			} else {
				// After a game, the path you took, with the snake where it ended.
				route = this.trailRuns;
			}
		}
		const caret = !game ? 'none' : phase === 'play' || phase === 'demo' ? 'moving' : this.reduced || this.moment !== undefined || phase === 'scores' ? 'solid' : 'blink';
		let headLabel: { title: string; detail: string; ink: number } | undefined;
		if (game && (phase === 'demo' || phase === 'play' || phase === 'paused' || (this.reduced && this.isPlaying()))) {
			const slot = this.board.slotOf(game.head);
			const day = this.board.day(slot);
			if (day) {
				const kind = this.board.kind(slot);
				const value = this.board.value(day);
				headLabel = {
					ink: this.isPlaying() ? 3 : -1,
					title: this.dayLabel(slot),
					detail: kind === 'future' ? localize('unwrapped.arcade.future', "Not here yet")
						: value === 0 ? this.zeroLabel(day)
							: game.chain >= 3 ? localize('unwrapped.arcade.detailChain', "{0}, chain x{1}", this.unit(value), game.chain) : this.unit(value),
				};
			}
		}
		let hover: IArcadeHover | undefined;
		if (this.hoverPoint && !(phase === 'play' && !this.reduced)) {
			const point = this.renderer.hit(view, this.hoverPoint.x, this.hoverPoint.y) ?? this.minimapHit(this.hoverPoint.x, this.hoverPoint.y);
			const slot = point ? this.board.slotOf(point) : -1;
			const day = slot >= 0 ? this.board.day(slot) : undefined;
			if (day) {
				const lines: string[] = [];
				if (day.future) {
					lines.push(localize('unwrapped.arcade.hover.future', "Still ahead"));
				} else {
					if (this.board.hasChat) {
						lines.push(day.turns === 1 ? localize('unwrapped.arcade.hover.turn', "1 chat turn") : localize('unwrapped.arcade.hover.turns', "{0} chat turns", formatUnwrappedNumber(day.turns)));
					}
					lines.push(day.saves === 1 ? localize('unwrapped.arcade.hover.save', "1 save") : localize('unwrapped.arcade.hover.saves', "{0} saves", formatUnwrappedNumber(day.saves)));
					lines.push(day.commits === 1 ? localize('unwrapped.arcade.hover.commit', "1 commit") : localize('unwrapped.arcade.hover.commits', "{0} commits", formatUnwrappedNumber(day.commits)));
				}
				hover = { x: this.hoverPoint.x, y: this.hoverPoint.y, title: new Date(day.date).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' }), lines };
			}
		}
		const hints = zoomed || phase === 'scores' || phase === 'reveal' ? this.hints : [];
		this.renderer.draw(this.canvas.context, layout.width, layout.height, {
			time: this.time,
			view,
			game: phase === 'title' ? undefined : game,
			progress: this.progress(),
			reveal: phase === 'title' && !this.reduced && this.moment === undefined ? clamp((since - 650) / 1100, 0, 1) * this.board.weeks : undefined,
			undo: this.undo,
			route,
			snake,
			caret,
			biteAt: this.biteAt,
			crashAt: this.crashAt,
			laneAt: this.laneAt,
			hints,
			hintAlpha: phase === 'reveal' && !this.reduced ? this.revealHintAlpha(since) : 1,
			lenses: phase === 'demo' || phase === 'final' ? this.lenses : [],
			ghost: this.ghost(),
			headLabel,
			hover,
			minimap: this.minimapShown() ? layout.minimap : undefined,
			focus: this.keyboardFocus && !(phase === 'title' && since < 1800 && this.moment === undefined && !this.reduced),
			shake: this.shake,
			dim: phase === 'final' ? clamp((since - 200) / 400, 0, 1) : phase === 'over' ? clamp((since - 250) / 300, 0, 1) : phase === 'reveal' ? clamp(1 - since / 350, 0, 1) : 0,
			callouts: this.reduced ? [] : this.callouts,
			hintTop: layout.header + 4,
			wave: this.waveAt,
			flashAt: this.flashAt,
		}, this.effects, layout.score);
	}

	/**
	 * While the board zooms out to the high scores, the hints ride along, dissolve as they would have to jump to a
	 * new place, and form again where they settle.
	 */
	private revealHintAlpha(since: number): number {
		const t = since / revealDuration;
		if (t < 0.4) {
			return 1;
		}
		if (t < 0.55) {
			return 1 - (t - 0.4) / 0.15;
		}
		return clamp((since - revealDuration) / 250, 0, 1);
	}

	/** Your best game so far, at the same step as this one, until it ran into its own tail. */
	private ghost(): IArcadeGhost | undefined {
		const best = this.best;
		const game = this.game;
		if (!best || !game || this.reduced || this.moment !== undefined || !(this.phase === 'ready' || this.phase === 'play' || this.phase === 'paused')) {
			return undefined;
		}
		// After it ran into its tail it stays put, its cursor turns red, and it fades over a few steps.
		const end = best.trail.length - 1;
		const over = game.steps - end;
		if (over > ghostFadeSteps) {
			return undefined;
		}
		const step = Math.min(game.steps, end);
		const t = over > 0 ? 1 : this.progress();
		const trail = best.trail;
		const lerp = (a: IArcadePoint, b: IArcadePoint) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
		const tail = step - best.lengths[step] + 1;
		const previousTail = step > 0 ? step - 1 - best.lengths[step - 1] + 1 : tail;
		const points: IArcadePoint[] = [];
		if (previousTail < tail) {
			points.push(lerp(trail[previousTail], trail[tail]));
		}
		for (let i = tail; i < step; i++) {
			points.push(trail[i]);
		}
		points.push(step > 0 ? lerp(trail[step - 1], trail[step]) : trail[step]);
		const last = trail[step];
		const before = step > 0 ? trail[step - 1] : last;
		return {
			points,
			direction: { x: last.x - before.x, y: last.y - before.y },
			label: localize('unwrapped.arcade.ghost', "Your best {0}", formatUnwrappedNumber(best.score)),
			crashed: over > 0,
			fade: over > 0 ? 1 - over / (ghostFadeSteps + 1) : 1,
		};
	}

	private placeOverlays(): void {
		const layout = this.layoutInfo;
		if (!layout) {
			return;
		}
		const strip = layout.strip;
		const zoom = layout.zoom;
		const stripHeight = arcadeRows * (strip.cell + strip.gap) - strip.gap;
		this.marquee.style.left = `${strip.originX}px`;
		this.marquee.style.top = `${strip.titleY - 28}px`;
		const zoomBottom = zoom.originY + arcadeRows * (zoom.cell + zoom.gap) - zoom.gap;
		const titlePrompt = this.phase === 'title';
		this.prompt.style.left = `${titlePrompt ? strip.originX : layout.minimap.x + this.board.weeks * (layout.minimap.cell + 1) + 28}px`;
		this.prompt.style.top = `${titlePrompt ? strip.titleY + stripHeight + 28 : layout.minimap.y - 2}px`;
		this.banner.style.left = `${zoom.left}px`;
		this.banner.style.top = `${zoom.originY}px`;
		this.banner.style.width = `${Math.max(200, zoom.right - zoom.left - layout.margin)}px`;
		this.banner.style.height = `${zoomBottom - zoom.originY}px`;
		this.table.classList.toggle('narrow', layout.width < 720);
		this.table.style.left = `${strip.originX}px`;
		this.table.style.top = `${layout.tableTop}px`;
		this.table.style.width = `${layout.width - strip.originX - layout.margin}px`;
		this.table.style.maxHeight = `${layout.height - statusHeight - layout.tableTop - 8}px`;
	}

	// #endregion

	// #region Experience

	layout(width: number, height: number): void {
		const board = this.board;
		const margin = Math.round(clamp(width * 0.03, 16, 44));
		const header = Math.round(clamp(height * 0.13, 76, 124));
		const below = Math.round(clamp(height * 0.15, 72, 132));
		const available = height - header - below - statusHeight;
		const cell = Math.floor(clamp(Math.min(available / 8.2, (width - margin * 2 - 48) / 6.5), 22, 140));
		const gap = Math.max(2, Math.round(cell * 0.12));
		const gutter = Math.round(clamp(cell * 0.9, 34, 76));
		const monthSpace = Math.round(Math.max(20, cell * 0.44));
		const zoom = { cell, gap, originY: header + monthSpace, left: margin + gutter, right: width };
		const stripGutter = 34;
		// The strip fills the width, but on a short stage it gives the high scores room.
		const stripCell = Math.max(3, Math.floor(Math.min((width - margin * 2 - stripGutter) / (board.weeks + (board.weeks - 1) * 0.14), height * 0.22 / 8)));
		const stripGap = Math.max(1, Math.round(stripCell * 0.14));
		const stripHeight = arcadeRows * (stripCell + stripGap) - stripGap;
		const stripLeft = margin + stripGutter;
		// Tall stages leave a line above the finale's strip for milestones, so none get dropped.
		const scoresY = header + (stripCell >= 10 ? (height >= 700 ? 60 : 34) : 26);
		const strip = {
			cell: stripCell, gap: stripGap, originX: stripLeft, left: stripLeft, right: width - margin,
			titleY: Math.round(clamp(height * 0.56 - stripHeight / 2, header + 120, height - statusHeight - stripHeight - 90)),
			scoresY,
		};
		const zoomBottom = zoom.originY + arcadeRows * (cell + gap) - gap;
		const minimapCell = Math.round(clamp(cell * 0.075, 3, 6));
		const minimap = { x: zoom.left, y: zoomBottom + Math.round(clamp(below * 0.34, 22, 44)), cell: minimapCell };
		const scoreSize = Math.round(clamp(height * 0.05, 22, 46));
		this.layoutInfo = {
			width, height, margin, header, zoom, strip, minimap,
			tableTop: scoresY + stripHeight + (stripCell >= 10 ? 40 : 32),
			score: { x: width - margin - scoreSize * 4.6 - 24 - scoreSize * 1.4, y: Math.round(header * 0.2 + scoreSize * 0.9) },
		};
		this.canvas.resize(width, height);
		this.element.classList.toggle('narrow', width < 720);
		this.updateStatusText();
		this.headerTitle.style.left = `${margin}px`;
		this.headerTitle.style.top = `${Math.max(48, Math.round(header * 0.48))}px`;
		this.headerTitle.style.fontSize = `${Math.round(clamp(height * 0.03, 15, 26))}px`;
		this.scoreValue.style.fontSize = `${scoreSize}px`;
		this.yearValue.style.fontSize = `${scoreSize}px`;
		this.scoreBlock.style.minWidth = `${Math.round(scoreSize * 4.6)}px`;
		this.yearBlock.style.minWidth = `${Math.round(scoreSize * 4.6)}px`;
		this.scoreboard.style.right = `${margin}px`;
		this.marqueeTitle.style.fontSize = `${Math.round(clamp(Math.min(width * 0.07, height * 0.1), 30, 96))}px`;
		this.bannerValue.style.fontSize = `${Math.round(clamp(cell * 1.5, 40, 150))}px`;
		this.bannerValue.style.fontFamily = this.context.codeFont;
		this.scoreValue.style.fontFamily = this.context.codeFont;
		this.yearValue.style.fontFamily = this.context.codeFont;
		this.sizeRows();
		this.bannerTitle.style.fontSize = `${Math.round(clamp(cell * 0.46, 18, 44))}px`;
		if (this.reduced && this.game && this.isPlaying()) {
			this.snapCamera(true);
		} else if (this.game && this.moment !== 'board') {
			this.camera = this.targetCamera(this.game, 1);
		}
		this.placeOverlays();
		this.draw();
	}

	focus(): void {
		this.stage.focus();
	}

	restart(): void {
		this.begin();
	}

	setVisible(visible: boolean): void {
		this.visible = visible;
		this.loop.setVisible(visible);
		if (!visible && (this.phase === 'play' || this.phase === 'ready')) {
			this.setPhase('paused');
		}
		if (!visible) {
			this.pauseBlink.clear();
		} else {
			this.draw();
			if (this.phase === 'paused') {
				this.blinkWhilePaused();
			}
		}
	}

	private blinkWhilePaused(): void {
		if (!this.pauseBlink.value && this.visible && !this.reduced) {
			// The caret's blink follows the clock, so each tick moves it on by one blink.
			this.pauseBlink.value = DOM.disposableWindowInterval(DOM.getWindow(this.element), () => {
				this.time += 530;
				this.draw();
			}, 530);
		}
	}

	showMoment(moment: string): boolean {
		if (!this.moments.includes(moment)) {
			return false;
		}
		this.loop.stop();
		this.effects.clear();
		this.callouts = [];
		this.undo = undefined;
		this.waveAt = undefined;
		this.flashAt = undefined;
		this.moment = moment;
		this.crashAt = undefined;
		this.laneAt = undefined;
		this.shake = 0;
		this.hold = 0;
		this.run = undefined;
		this.time = 1e6;
		switch (moment) {
			case 'board':
				this.game = undefined;
				this.hints = [];
				this.lenses = [];
				this.shownScore = 0;
				this.setPhase('title');
				break;
			case 'attract':
			case 'streak': {
				// A little past your 100th day, or the end of your streak; the middle of the year when there's none.
				const found = moment === 'attract'
					? this.route.findIndex(step => this.board.slotOf(step.point) === this.board.hundredthSlot)
					: this.route.findIndex(step => this.board.slotOf(step.point) === this.board.streakSlots[this.board.streakSlots.length - 1]);
				const target = found >= 0 ? found + (moment === 'attract' ? 5 : 0) : Math.floor(this.route.length * 0.5);
				const index = Math.max(0, Math.min(this.route.length - 1, target));
				const demo = this.simulateDemo(index);
				this.game = demo.game;
				this.hints = demo.hints.map(hint => ({ ...hint, at: this.time - 1000 }));
				this.lenses = demo.lenses;
				this.routeIndex = index;
				this.laneAt = demo.lane ? this.time - 5000 : undefined;
				this.shownScore = demo.game.score;
				this.setPhase('demo');
				this.camera = this.targetCamera(demo.game, 1);
				break;
			}
			default:
				this.run = undefined;
				this.showScores(true);
				this.hints = this.hints.map(hint => ({ ...hint, at: this.time - 1000 }));
				break;
		}
		this.updateHeader();
		this.updateStatus();
		this.draw();
		return true;
	}

	// #endregion
}

export const unwrappedArcade: IUnwrappedExperienceDescriptor = {
	id: 'arcade',
	label: localize('unwrapped.arcade.label', "Arcade"),
	description: localize('unwrapped.arcade.description', "Play your year: steer through every day you showed up and set a high score."),
	create: (instantiationService, container, context) => instantiationService.createInstance(UnwrappedArcade, container, context),
};
