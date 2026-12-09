/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/unwrapped.css';
import * as DOM from '../../../../base/browser/dom.js';
import { status } from '../../../../base/browser/ui/aria/aria.js';
import { triggerConfettiAnimation } from '../../../../base/browser/ui/animations/animations.js';
import { Button, IButtonOptions } from '../../../../base/browser/ui/button/button.js';
import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { StandardKeyboardEvent } from '../../../../base/browser/keyboardEvent.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { KeyCode } from '../../../../base/common/keyCodes.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { Disposable, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { autorun, constObservable, observableValue } from '../../../../base/common/observable.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize } from '../../../../nls.js';
import { AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType } from '../../../../platform/accessibility/browser/accessibleView.js';
import { IAccessibilityService } from '../../../../platform/accessibility/common/accessibility.js';
import { IChatPetService } from '../../../../workbench/contrib/chat/browser/chatPetService.js';
import { ChatPetVariant, getChatPetColorVariant } from '../../../../workbench/contrib/chat/browser/chatPetColors.js';
import { ChatPetState, getChatPetSpriteSources } from '../../../../workbench/contrib/chat/browser/widget/chatPetWidget.js';
import { IChatPetWidgetService } from '../../../../workbench/contrib/chat/browser/widget/chatPetWidgetService.js';
import { Event } from '../../../../base/common/event.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService, RawContextKey } from '../../../../platform/contextkey/common/contextkey.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { URI } from '../../../../base/common/uri.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { AccessibilityVerbositySettingId } from '../../../../workbench/contrib/accessibility/browser/accessibilityConfiguration.js';
import { AbstractCustomView } from '../../../../workbench/contrib/sessions/browser/customView.js';
import { ChatContextKeys } from '../../chat/common/actions/chatContextKeys.js';
import { CHAT_OPEN_ACTION_ID } from '../../chat/browser/actions/chatActions.js';
import { aggregateUnwrapped } from '../common/unwrapped.js';
import { IUnwrappedHistory, IUnwrappedHistoryService } from './unwrappedHistory.js';
import { IUnwrappedChapter, IUnwrappedFact, IUnwrappedStat, IUnwrappedVerdict, formatSplitShare, formatUnwrappedRankingCount, hasUnwrappedActivity, unwrappedChapters, unwrappedChapterText, unwrappedDashboard, unwrappedFunFacts, unwrappedShareCaption, unwrappedShareHashtag, unwrappedSummary, unwrappedVerdict } from './unwrappedPresentation.js';
import { UnwrappedExportTarget, UnwrappedImageExport, unwrappedExportFileName, unwrappedExportFormats } from './unwrappedImageExport.js';

export const UNWRAPPED_VIEW_ID = 'sessions.unwrapped';
export const UnwrappedFocused = new RawContextKey<boolean>('sessionsUnwrappedFocused', false);
let focusedView: UnwrappedView | undefined;
let unwrappedViewCount = 0;

/** Time each chapter stays on screen while autoplay is on. */
const autoplayDelay = 5000;
/** Must match the sprite size multiplier in unwrapped.css so exactly one frame is visible. */
const blobbyScale = 2.5;

const chapterIcons: Record<string, ThemeIcon> = {
	year: Codicon.calendar,
	tokens: Codicon.zap,
	rhythm: Codicon.pulse,
	longest: Codicon.watch,
	models: Codicon.sparkle,
	toolkit: Codicon.tools,
	projects: Codicon.repo,
	github: Codicon.github,
	editor: Codicon.save,
	editorRhythm: Codicon.graphLine,
	languages: Codicon.code,
	extensions: Codicon.extensions,
	blobby: Codicon.heart,
	tryChat: Codicon.commentDiscussion,
	summary: Codicon.starFull,
};

const verdictIcons: Record<IUnwrappedVerdict['id'], ThemeIcon> = {
	conductor: Codicon.broadcast,
	nightOwl: Codicon.eye,
	earlyBird: Codicon.coffee,
	marathoner: Codicon.rocket,
	dailyDriver: Codicon.flame,
	weekendWarrior: Codicon.calendar,
	explorer: Codicon.compass,
};

export function getFocusedUnwrappedView(): UnwrappedView | undefined {
	return focusedView;
}

type UnwrappedState =
	| { readonly kind: 'loading' }
	| { readonly kind: 'ready'; readonly history: IUnwrappedHistory }
	| { readonly kind: 'error' };

export class UnwrappedView extends AbstractCustomView {
	readonly title = constObservable(localize('unwrapped.title', "VS Code Unwrapped"));
	override readonly maxWidth = 1120;
	private readonly state = observableValue<UnwrappedState>(this, { kind: 'loading' });
	private readonly scan = this._register(new MutableDisposable<CancellationTokenSource>());
	private readonly pageStore = this._register(new DisposableStore());
	private readonly chapterStore = this._register(new DisposableStore());
	private readonly imageExport: UnwrappedImageExport;
	private root: HTMLElement | undefined;
	private heading: HTMLElement | undefined;
	private chapter: IUnwrappedChapter | undefined;
	private summary: readonly string[] = [];
	private helpHintAnnounced = false;
	private celebrated = false;
	private lastHeight = 0;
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
		@IChatPetWidgetService private readonly chatPetWidgetService: IChatPetWidgetService,
		@ICommandService private readonly commandService: ICommandService,
		@IOpenerService private readonly openerService: IOpenerService,
	) {
		super();
		this.imageExport = instantiationService.createInstance(UnwrappedImageExport);
	}

	render(container: HTMLElement): void {
		const root = this.root = DOM.append(container, DOM.$('section.unwrapped-view'));
		const viewport = container.parentElement;
		if (viewport?.classList.contains('custom-view-scroll-content')) {
			// A restored view can render before the host lays it out.
			const observer = this.viewportObserver.value = new DOM.DisposableResizeObserver('unwrappedView', () => this.fit(), DOM.getWindow(viewport));
			observer.observe(viewport);
			this.fit();
		}
		root.setAttribute('aria-label', this.title.get());
		root.tabIndex = -1;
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
		this._register(tracker.onDidBlur(() => {
			focused.reset();
			if (focusedView === this) {
				focusedView = undefined;
			}
		}));
		this._register(toDisposable(() => {
			focused.reset();
			if (focusedView === this) {
				focusedView = undefined;
			}
		}));
		const header = DOM.append(root, DOM.$('.unwrapped-header'));
		const hero = DOM.append(header, DOM.$('.unwrapped-hero'));
		DOM.append(hero, DOM.$('span.unwrapped-eyebrow')).textContent = localize('unwrapped.eyebrow', "2026 / YOUR LOCAL RECAP");
		DOM.append(hero, DOM.$('div.unwrapped-hero-title')).textContent = this.title.get();
		const refresh = this.button(header, localize('unwrapped.refresh', "Refresh"), this._store, () => { void load(true); }, { secondary: true });
		const progress = DOM.append(root, DOM.$('p.unwrapped-progress'));
		const content = DOM.append(root, DOM.$('.unwrapped-content'));
		const load = async (refreshHistory = false) => {
			this.scan.value?.cancel();
			const scan = this.scan.value = new CancellationTokenSource();
			refresh.enabled = false;
			this.state.set({ kind: 'loading' }, undefined);
			progress.textContent = localize('unwrapped.scanning', "Reading retained local history…");
			try {
				const result = await this.history.read(scan.token, {
					report: count => { progress.textContent = localize('unwrapped.scanningProgress', "Reading retained local history… {0} recorded turns found.", count.toLocaleString()); },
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
					progress.textContent = '';
				}
			}
		};
		this._register(autorun(reader => {
			const state = this.state.read(reader);
			this.pageStore.clear();
			this.chapterStore.clear();
			DOM.clearNode(content);
			this.chapter = undefined;
			this.heading = undefined;
			this.summary = [];
			root.classList.remove('unwrapped-summary');
			root.setAttribute('aria-busy', String(state.kind === 'loading'));
			if (state.kind === 'loading') {
				this.renderLoading(content);
				return;
			}
			if (state.kind === 'error') {
				DOM.append(content, DOM.$('h2')).textContent = localize('unwrapped.error.heading', "Your history could not be read.");
				DOM.append(content, DOM.$('p')).textContent = localize('unwrapped.error.detail', "No recap was generated. Use Refresh to retry; your history has not been changed.");
				return;
			}
			if (!hasUnwrappedActivity(state.history.snapshot)) {
				DOM.append(content, DOM.$('h2')).textContent = state.history.failedRecords || state.history.unavailableSources.length
					? localize('unwrapped.empty.partial', "No readable dated activity to recap yet.")
					: localize('unwrapped.empty', "Your story is still ahead of you.");
				DOM.append(content, DOM.$('p')).textContent = localize('unwrapped.empty.detail', "No recorded turns dated in 2026 were found in supported retained local history. Other devices, deleted conversations, remote/cloud sessions, and unsupported harness histories are not included.");
			} else {
				this.renderStory(content, state.history);
			}
			this.renderAbout(content);
		}));
		void load();
	}

	/** Explains where the recap's data comes from and how each number is calculated. */
	private renderAbout(container: HTMLElement): void {
		const about = DOM.append(container, DOM.$('details.unwrapped-about'));
		DOM.append(about, DOM.$('summary')).textContent = localize('unwrapped.about.title', "About Your Recap: Data and Calculations");
		DOM.append(about, DOM.$('h3')).textContent = localize('unwrapped.about.privacy.heading', "Your data");
		const privacy = DOM.append(about, DOM.$('ul'));
		for (const line of [
			localize('unwrapped.about.privacy.local', "Your recap is calculated on this device from history VS Code already keeps. Nothing is uploaded to build it, and it is cached only in your profile."),
			localize('unwrapped.about.privacy.github', "GitHub stats use public activity only: pull requests and issues in public repositories, found with GitHub search. Private repositories are never counted. They are skipped when you are signed out or offline."),
			localize('unwrapped.about.privacy.content', "Prompts, responses, file contents, file paths, and commit messages are never stored in or shown by the recap. Projects are shown by repository or folder name only."),
			localize('unwrapped.about.privacy.export', "Shared images and text omit prompts, paths, account details, session titles, model identifiers, skill names, and MCP names."),
		]) {
			DOM.append(privacy, DOM.$('li')).textContent = line;
		}
		DOM.append(about, DOM.$('h3')).textContent = localize('unwrapped.about.method.heading', "How the numbers are calculated");
		const method = DOM.append(about, DOM.$('dl'));
		for (const [term, detail] of [
			[localize('unwrapped.about.method.period.term', "Time period"), localize('unwrapped.about.method.period', "Activity from January 1, 2026 until now, in your local time zone. Undated records are left out, and a turn seen twice is counted once.")],
			[localize('unwrapped.about.method.chats.term', "Chats included"), localize('unwrapped.about.method.chats', "Both local editor chats and Copilot sessions are counted, including Copilot CLI, Copilot app, and other local agent harness sessions saved on this device. Deleted chats, chats from other devices, and cloud-only sessions are not included.")],
			[localize('unwrapped.about.method.sessions.term', "Turns, sessions, and active days"), localize('unwrapped.about.method.sessions', "A turn is one request and its response. Sessions are counted if they had a turn this year. Active days are calendar days with at least one turn; your streak is the most consecutive active days.")],
			[localize('unwrapped.about.method.tokens.term', "Tokens"), localize('unwrapped.about.method.tokens', "The total is recorded input plus output tokens, from turns that recorded complete token usage. Cache-read tokens are shown separately and are not added to the total.")],
			[localize('unwrapped.about.method.time.term', "Busiest times and parallel sessions"), localize('unwrapped.about.method.time', "Turns are grouped by the hour and weekday they started. Peak parallel sessions is the most sessions whose completed turns overlapped in time. Longest turn is the longest recorded duration of a completed turn.")],
			[localize('unwrapped.about.method.rankings.term', "Harnesses, models, skills, and MCP servers"), localize('unwrapped.about.method.rankings', "Ranked by the number of turns that used them. A skill counts once per turn. Projects are ranked by number of sessions.")],
			[localize('unwrapped.about.method.editor.term', "Editor and languages"), localize('unwrapped.about.method.editor', "From Local History save times: saves, distinct files saved, active days, and your busiest day. Languages are ranked by distinct files saved.")],
			[localize('unwrapped.about.method.extensions.term', "Extensions"), localize('unwrapped.about.method.extensions', "While a VS Code window is focused, usage is sampled once a minute. Extensions are ranked by the number of days they were active.")],
			[localize('unwrapped.about.method.commits.term', "Commits and lines"), localize('unwrapped.about.method.commits', "Commits by your configured Git author in local repositories, counted once even if they appear in several clones or worktrees. Only commit times and line counts are used. Your biggest day is the day with the most lines added.")],
			[localize('unwrapped.about.method.github.term', "GitHub"), localize('unwrapped.about.method.github', "Totals are GitHub search result counts for public pull requests you opened and merged, public pull requests opened this year that you reviewed, and public issues you opened. Reviews submitted in another year are included. Top repositories come from up to 100 of your public pull requests.")],
		]) {
			DOM.append(method, DOM.$('dt')).textContent = term;
			DOM.append(method, DOM.$('dd')).textContent = detail;
		}
	}

	private renderLoading(container: HTMLElement): void {
		const loading = DOM.append(container, DOM.$('.unwrapped-loading'));
		const sprite = DOM.append(loading, DOM.$('.unwrapped-blobby-sprite', { 'aria-hidden': 'true' }));
		DOM.append(loading, DOM.$('p.unwrapped-loading-title', { role: 'status' })).textContent = localize('unwrapped.loading.title', "Blobby is unwrapping your year");
		DOM.append(loading, DOM.$('p.unwrapped-loading-detail')).textContent = localize('unwrapped.loading.detail', "Gathering your activity for VS Code Unwrapped. Your recap will be ready shortly.");
		const animation = this.pageStore.add(new MutableDisposable<IDisposable>());
		const play = () => {
			animation.clear();
			animation.value = this.animateBlobby(sprite, 'typing', getChatPetColorVariant(this.chatPetService.color.get()), undefined, 1);
		};
		play();
		this.pageStore.add(this.accessibilityService.onDidChangeReducedMotion(play));
	}

	/** People who turned off AI features only see their editor recap. */
	private withoutAiIfDisabled(history: IUnwrappedHistory): IUnwrappedHistory {
		if (this.contextKeyService.contextMatchesRules(ChatContextKeys.enabled)) {
			return history;
		}
		const { year, asOf, editor } = history.snapshot;
		return { ...history, snapshot: { ...aggregateUnwrapped([], year, asOf), editor } };
	}

	restart(): void {
		const state = this.state.get();
		if (state.kind === 'ready') {
			this.state.set({ ...state }, undefined);
		}
	}

	private renderStory(container: HTMLElement, history: IUnwrappedHistory): void {
		const chapters = unwrappedChapters(history.snapshot, history.github, history.blobby, { suggestChat: this.contextKeyService.contextMatchesRules(ChatContextKeys.enabled) });
		const story = DOM.append(container, DOM.$('.unwrapped-story'));
		const nav = DOM.append(story, DOM.$('nav.unwrapped-chapters'));
		nav.setAttribute('aria-label', localize('unwrapped.navigation', "Recap chapters"));
		const panel = DOM.append(story, DOM.$('article.unwrapped-chapter'));
		const headingId = `unwrapped-chapter-title-${++unwrappedViewCount}`;
		panel.setAttribute('aria-labelledby', headingId);
		const footer = DOM.append(container, DOM.$('.unwrapped-footer'));
		const targetWindow = DOM.getWindow(container);
		const timer = this.pageStore.add(new MutableDisposable());
		let index = 0;
		let playing = !this.accessibilityService.isMotionReduced() && !this.accessibilityService.isScreenReaderOptimized();
		let engaged = playing;
		let remaining = autoplayDelay;
		let startedAt = 0;
		story.style.setProperty('--unwrapped-autoplay-duration', `${autoplayDelay}ms`);
		const schedule = () => {
			if (timer.value) {
				// Pausing keeps the unused time so the countdown resumes where its progress bar stopped.
				remaining = Math.max(0, remaining - (Date.now() - startedAt));
			}
			timer.clear();
			engaged ||= playing;
			const countdown = engaged && index < chapters.length - 1;
			story.classList.toggle('unwrapped-autoplay', countdown);
			story.classList.toggle('paused', countdown && !playing);
			if (countdown && playing) {
				startedAt = Date.now();
				const handle = targetWindow.setTimeout(() => {
					show(index + 1);
					status(localize('unwrapped.chapterShown', "Chapter {0} of {1}: {2}", index + 1, chapters.length, chapters[index].title));
				}, remaining);
				timer.value = toDisposable(() => targetWindow.clearTimeout(handle));
			}
		};
		const show = (next: number) => {
			index = Math.max(0, Math.min(chapters.length - 1, next));
			this.chapterStore.clear();
			timer.clear();
			remaining = autoplayDelay;
			schedule();
			DOM.clearNode(panel);
			this.chapter = chapters[index];
			const chapter = this.chapter;
			story.dataset.chapter = chapter.id;
			this.root?.classList.toggle('unwrapped-summary', chapter.id === 'summary');
			const decoration = DOM.append(panel, DOM.$('.unwrapped-decoration'));
			decoration.setAttribute('aria-hidden', 'true');
			DOM.append(decoration, DOM.$('span.unwrapped-orb.unwrapped-orb-one'));
			DOM.append(decoration, DOM.$('span.unwrapped-orb.unwrapped-orb-two'));
			DOM.append(decoration, DOM.$(`span.unwrapped-art${ThemeIcon.asCSSSelector(chapterIcons[chapter.id] ?? Codicon.sparkle)}`));
			const segments = DOM.append(panel, DOM.$('.unwrapped-segments'));
			segments.setAttribute('aria-hidden', 'true');
			for (let i = 0; i < chapters.length; i++) {
				DOM.append(segments, DOM.$(i < index ? 'span.done' : i === index ? 'span.current' : 'span'));
			}
			for (const [i, button] of buttons.entries()) {
				if (i === index) {
					button.element.setAttribute('aria-current', 'step');
				} else {
					button.element.removeAttribute('aria-current');
				}
			}
			DOM.append(panel, DOM.$('div.unwrapped-kicker')).textContent = chapter.label;
			this.heading = DOM.append(panel, DOM.$('h2.unwrapped-story-title'));
			this.heading.textContent = chapter.title;
			this.heading.id = headingId;
			this.heading.tabIndex = -1;
			if (chapter.id === 'summary') {
				this.renderInsights(panel, history);
				this.renderExport(panel, history);
				if (!this.celebrated && !this.accessibilityService.isMotionReduced()) {
					this.celebrated = true;
					triggerConfettiAnimation(this.heading);
				}
				back.enabled = index > 0;
				nextButton.label = localize('unwrapped.restart', "Start Again");
				updatePlayButton();
				return;
			}
			const number = DOM.append(panel, DOM.$('div.unwrapped-number'));
			const visibleNumber = DOM.append(number, DOM.$('span'));
			visibleNumber.setAttribute('aria-hidden', 'true');
			DOM.append(number, DOM.$('span.unwrapped-sr-only')).textContent = chapter.value;
			this.countUp(visibleNumber, chapter);
			const caption = DOM.append(panel, DOM.$('p.unwrapped-caption'));
			caption.textContent = chapter.caption;
			if (chapter.split) {
				this.renderSplit(panel, chapter.split);
			}
			if (chapter.id === 'blobby') {
				this.renderBlobbyStage(panel);
			}
			const blobby = history.blobby;
			if (chapter.action?.id === 'enableBlobby' && blobby) {
				const heading = this.heading;
				this.renderEnableBlobby(panel, chapter.action.label, () => {
					const enabled = unwrappedChapters(history.snapshot, history.github, { ...blobby, enabled: true }).find(c => c.id === 'blobby');
					if (enabled) {
						heading.textContent = enabled.title;
						caption.textContent = enabled.caption;
					}
				});
			}
			if (chapter.action?.id === 'openChat') {
				const action = DOM.append(panel, DOM.$('.unwrapped-chapter-action'));
				this.button(action, chapter.action.label, this.chapterStore, () => {
					this.commandService.executeCommand(CHAT_OPEN_ACTION_ID).catch(error => this.logService.error(error));
				});
			}
			if (chapter.ranking) {
				const list = DOM.append(panel, DOM.$('ol.unwrapped-ranking'));
				const top = Math.max(1, ...chapter.ranking.map(item => item.count));
				for (const [rank, item] of chapter.ranking.slice(0, 5).entries()) {
					const row = DOM.append(list, DOM.$('li'));
					const fill = DOM.append(row, DOM.$('span.unwrapped-ranking-fill'));
					fill.setAttribute('aria-hidden', 'true');
					fill.style.width = `${Math.max(2, item.count / top * 100)}%`;
					fill.style.animationDelay = `${rank * 60}ms`;
					const position = DOM.append(row, DOM.$('span.unwrapped-ranking-position'));
					position.setAttribute('aria-hidden', 'true');
					position.textContent = String(rank + 1);
					DOM.append(row, DOM.$('span.unwrapped-ranking-name')).textContent = item.name;
					DOM.append(row, DOM.$('strong')).textContent = formatUnwrappedRankingCount(chapter, item.count);
				}
				if (chapter.ranking.length > 5) {
					DOM.append(panel, DOM.$('p.unwrapped-more')).textContent = localize('unwrapped.topFive', "Top 5 shown");
				}
			}
			if (chapter.hours) {
				const chart = DOM.append(panel, DOM.$('.unwrapped-hour-chart'));
				chart.setAttribute('aria-hidden', 'true');
				const max = Math.max(...chapter.hours, 1);
				for (const [hour, count] of chapter.hours.entries()) {
					const bar = DOM.append(chart, DOM.$(count === max ? 'span.peak' : 'span'));
					bar.style.height = `${Math.max(2, count / max * 100)}%`;
					bar.style.animationDelay = `${hour * 25}ms`;
				}
				DOM.append(panel, DOM.$('p.unwrapped-chart-label')).textContent = localize('unwrapped.hourAxis', "00:00 → 23:00");
			}
			if (chapter.facts?.length) {
				const facts = DOM.append(panel, DOM.$('ul.unwrapped-facts'));
				if (chapter.id === 'blobby') {
					facts.classList.add('beside-stage');
				} else if (!chapter.ranking && !chapter.hours) {
					// Without a ranking or chart, the tiles get most of the chapter and read better in a 2x2 grid.
					facts.classList.add('roomy');
				}
				for (const [i, item] of chapter.facts.entries()) {
					const tile = DOM.append(facts, DOM.$('li'));
					tile.style.animationDelay = `${120 + i * 70}ms`;
					DOM.append(tile, DOM.$('strong')).textContent = item.value;
					DOM.append(tile, DOM.$('span')).textContent = item.label;
				}
			}
			if (chapter.learnMore) {
				const learnMore = chapter.learnMore;
				const link = DOM.append(DOM.append(panel, DOM.$('p.unwrapped-learn-more')), DOM.$<HTMLAnchorElement>('a'));
				link.href = learnMore.link;
				link.textContent = learnMore.label;
				this.chapterStore.add(DOM.addDisposableListener(link, DOM.EventType.CLICK, e => {
					DOM.EventHelper.stop(e, true);
					this.openerService.open(URI.parse(learnMore.link), { openExternal: true }).catch(error => this.logService.error(error));
				}));
			}
			back.enabled = index > 0;
			nextButton.label = index === chapters.length - 1 ? localize('unwrapped.restart', "Start Again") : localize('unwrapped.next', "Next Chapter");
			updatePlayButton();
		};
		const updatePlayButton = () => {
			const active = playing && index < chapters.length - 1;
			playButton.label = active ? localize('unwrapped.pause', "Pause") : localize('unwrapped.play', "Play");
			playButton.element.setAttribute('aria-pressed', String(active));
		};
		const buttons = chapters.map((chapter, i) => this.button(nav, chapter.label, this.pageStore, () => {
			show(i);
			this.heading?.focus();
		}, {
			secondary: true,
			buttonSecondaryBackground: undefined, buttonSecondaryHoverBackground: undefined,
			buttonSecondaryForeground: undefined, buttonSecondaryBorder: undefined,
		}));
		const playButton = this.button(footer, localize('unwrapped.pause', "Pause"), this.pageStore, () => {
			const atEnd = index === chapters.length - 1;
			playing = atEnd || !playing;
			if (atEnd) {
				show(0);
			} else {
				schedule();
				updatePlayButton();
			}
			status(playing ? localize('unwrapped.autoplayOn', "Autoplay on.") : localize('unwrapped.autoplayOff', "Autoplay paused."));
		}, { secondary: true });
		playButton.element.classList.add('unwrapped-play');
		const back = this.button(footer, localize('unwrapped.previous', "Previous Chapter"), this.pageStore, () => {
			show(index - 1);
			this.heading?.focus();
		}, { secondary: true });
		const nextButton = this.button(footer, localize('unwrapped.next', "Next Chapter"), this.pageStore, () => {
			show(index === chapters.length - 1 ? 0 : index + 1);
			this.heading?.focus();
		});
		this.pageStore.add(DOM.addDisposableListener(story, DOM.EventType.KEY_DOWN, e => {
			const event = new StandardKeyboardEvent(e);
			if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey || DOM.isHTMLInputElement(e.target) || DOM.isHTMLTextAreaElement(e.target)) {
				return;
			}
			const target = event.keyCode === KeyCode.RightArrow ? index + 1
				: event.keyCode === KeyCode.LeftArrow ? index - 1
					: event.keyCode === KeyCode.Home ? 0
						: event.keyCode === KeyCode.End ? chapters.length - 1
							: undefined;
			if (target === undefined || target < 0 || target >= chapters.length) {
				return;
			}
			event.preventDefault();
			event.stopPropagation();
			show(target);
			this.heading?.focus();
		}));
		this.summary = unwrappedSummary(history.snapshot, history.github, history.blobby);
		show(0);
	}

	private renderSplit(panel: HTMLElement, parts: readonly IUnwrappedFact[]): void {
		const split = DOM.append(panel, DOM.$('.unwrapped-split'));
		split.setAttribute('aria-hidden', 'true');
		const bar = DOM.append(split, DOM.$('.unwrapped-split-bar'));
		const legend = DOM.append(split, DOM.$('.unwrapped-split-legend'));
		const total = Math.max(1, parts.reduce((sum, part) => sum + (part.amount ?? 0), 0));
		for (const [i, part] of parts.entries()) {
			const share = (part.amount ?? 0) / total * 100;
			DOM.append(bar, DOM.$(`span.part-${i}`)).style.flexGrow = String(Math.max(1, share));
			const key = DOM.append(legend, DOM.$(`span.part-${i}`));
			key.textContent = localize('unwrapped.split.share', "{0}% {1}", formatSplitShare(share), part.label);
		}
	}

	private renderBlobbyStage(panel: HTMLElement): void {
		const stage = DOM.append(panel, DOM.$('.unwrapped-blobby-stage'));
		const floor = DOM.append(stage, DOM.$('.unwrapped-blobby-floor'));
		floor.setAttribute('aria-hidden', 'true');
		const sprite = DOM.append(stage, DOM.$<HTMLButtonElement>('button.unwrapped-blobby-sprite'));
		sprite.type = 'button';
		sprite.setAttribute('aria-label', localize('unwrapped.blobby.poke', "Poke Blobby"));
		sprite.setAttribute('aria-description', localize('unwrapped.blobby.move', "Drag or use the Left and Right Arrow keys to move Blobby."));
		const animation = this.chapterStore.add(new MutableDisposable());
		const petHost = this.chapterStore.add(new MutableDisposable());
		const variant = () => getChatPetColorVariant(this.chatPetService.color.get());
		const reactions: readonly ChatPetState[] = ['love', 'cool', 'sing', 'clapping', 'jump', 'complete'];
		let awake = false;
		let busy = false;
		let reaction = 0;
		let offset = 0;
		const play = (state: ChatPetState) => {
			busy = true;
			animation.value = this.animateBlobby(sprite, state, variant(), idle);
		};
		const idle = () => {
			busy = false;
			animation.value = this.animateBlobby(sprite, 'idle', variant());
		};
		const sleep = () => {
			awake = false;
			busy = false;
			animation.value = this.animateBlobby(sprite, 'sleep', variant());
		};
		const poke = () => {
			if (busy) {
				return;
			}
			if (!awake) {
				awake = true;
				play('waking');
				status(localize('unwrapped.blobby.poked', "Blobby wakes up. Turn Blobby on to bring it into chat."));
				return;
			}
			play(reactions[reaction++ % reactions.length]);
		};
		const moveTo = (value: number) => {
			const limit = Math.max(0, (stage.clientWidth - sprite.offsetWidth) / 2);
			offset = Math.max(-limit, Math.min(limit, value));
			sprite.style.transform = `translateX(${offset}px)`;
		};
		let drag: { pointerId: number; startX: number; startOffset: number; moved: boolean } | undefined;
		let suppressClick = false;
		this.chapterStore.add(DOM.addDisposableListener(sprite, DOM.EventType.POINTER_DOWN, (e: PointerEvent) => {
			if (e.button !== 0) {
				return;
			}
			drag = { pointerId: e.pointerId, startX: e.clientX, startOffset: offset, moved: false };
			sprite.setPointerCapture(e.pointerId);
		}));
		this.chapterStore.add(DOM.addDisposableListener(sprite, DOM.EventType.POINTER_MOVE, (e: PointerEvent) => {
			if (drag?.pointerId !== e.pointerId) {
				return;
			}
			const dx = e.clientX - drag.startX;
			if (!drag.moved && Math.abs(dx) > 4) {
				drag.moved = true;
				awake = true;
				busy = true;
				sprite.classList.add('dragging');
				animation.value = this.animateBlobby(sprite, 'worry', variant());
			}
			if (drag.moved) {
				moveTo(drag.startOffset + dx);
			}
		}));
		const endDrag = (e: PointerEvent) => {
			if (drag?.pointerId !== e.pointerId) {
				return;
			}
			const moved = drag.moved;
			drag = undefined;
			sprite.classList.remove('dragging');
			if (moved) {
				// The click that follows a drag is not a poke.
				suppressClick = true;
				play('splat');
			}
		};
		this.chapterStore.add(DOM.addDisposableListener(sprite, DOM.EventType.POINTER_UP, endDrag));
		this.chapterStore.add(DOM.addDisposableListener(sprite, 'pointercancel', endDrag));
		this.chapterStore.add(DOM.addDisposableListener(sprite, DOM.EventType.CLICK, () => {
			if (suppressClick) {
				suppressClick = false;
				return;
			}
			poke();
		}));
		this.chapterStore.add(DOM.addDisposableListener(sprite, DOM.EventType.KEY_DOWN, (e: KeyboardEvent) => {
			if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') {
				return;
			}
			e.preventDefault();
			e.stopPropagation();
			awake = true;
			moveTo(offset + (e.key === 'ArrowLeft' ? -24 : 24));
			if (!busy) {
				idle();
			}
		}));
		this.chapterStore.add(autorun(reader => {
			const enabled = this.chatPetService.enabled.read(reader);
			this.chatPetService.color.read(reader);
			sprite.hidden = enabled;
			if (enabled) {
				animation.clear();
				// Borrow the window's chat pet so it can be poked, dragged and thrown here; it returns to chat when the chapter closes.
				petHost.value ??= this.chatPetWidgetService.register({}, {
					parent: stage,
					dragBounds: floor,
					movementBounds: panel,
					transition: 'fall',
					// The chat pet's base display size is half its 96px source frame.
					scale: blobbyScale * 2,
					model: constObservable(undefined),
					hasInput: constObservable(false),
					inputChanged: Event.None,
					getPlatformTop: () => floor.getBoundingClientRect().top,
					onDidChangePlatform: Event.None,
				}, constObservable(true));
			} else {
				petHost.clear();
				sleep();
			}
		}));
	}

	private animateBlobby(sprite: HTMLElement, state: ChatPetState, variant: ChatPetVariant, onDidPlayOnce?: () => void, scale = blobbyScale): IDisposable {
		const sources = getChatPetSpriteSources(variant)[state];
		const source = this.accessibilityService.isMotionReduced() ? sources.reducedMotion : sources.animated;
		sprite.style.setProperty('--unwrapped-blobby-width', `${source.frameWidth}px`);
		const frameHeight = source.frameHeight ?? source.frameWidth;
		sprite.style.setProperty('--unwrapped-blobby-height', `${frameHeight}px`);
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
			const timeout = targetWindow.setTimeout(onDidPlayOnce, 1200);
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

	private renderEnableBlobby(panel: HTMLElement, label: string, onDidEnable: () => void): void {
		const action = DOM.append(panel, DOM.$('.unwrapped-chapter-action'));
		this.button(action, label, this.chapterStore, () => {
			if (!this.chatPetService.enabled.get()) {
				this.chatPetService.toggle();
			}
			onDidEnable();
			const activeElement = DOM.getWindow(action).document.activeElement;
			if (activeElement && action.contains(activeElement)) {
				this.heading?.focus();
			}
			DOM.clearNode(action);
			const message = localize('unwrapped.blobby.enabled', "Blobby is on. Keep chatting to unlock accessories.");
			DOM.append(action, DOM.$('p.unwrapped-chapter-action-done')).textContent = message;
			status(message);
		});
		const hint = DOM.append(action, DOM.$('p.unwrapped-chapter-action-hint'));
		const [before, after] = localize({ key: 'unwrapped.blobby.command', comment: ['{0} is the /vscode-pet chat command'] }, "or type {0} in any chat").split('{0}');
		hint.append(before ?? '', DOM.$('code', undefined, '/vscode-pet'), after ?? '');
	}

	private renderInsights(container: HTMLElement, history: IUnwrappedHistory): void {
		const verdict = unwrappedVerdict(history.snapshot);
		const facts = unwrappedFunFacts(history.snapshot, history.github, verdict?.topics);
		if (!verdict && !facts.length) {
			return;
		}
		const insights = DOM.append(container, DOM.$('.unwrapped-summary-insights'));
		const renderStats = (parent: HTMLElement, className: string, stats: readonly IUnwrappedStat[]) => {
			const list = DOM.append(parent, DOM.$(`ul.${className}`));
			for (const item of stats) {
				const entry = DOM.append(list, DOM.$('li.unwrapped-stat'));
				entry.setAttribute('aria-label', item.text);
				const value = DOM.append(entry, DOM.$('span.unwrapped-stat-value'));
				value.textContent = item.value;
				value.setAttribute('aria-hidden', 'true');
				const label = DOM.append(entry, DOM.$('span.unwrapped-stat-label'));
				label.textContent = item.label;
				label.setAttribute('aria-hidden', 'true');
			}
		};
		if (verdict) {
			const card = DOM.append(insights, DOM.$('section.unwrapped-verdict'));
			card.dataset.verdict = verdict.id;
			card.setAttribute('aria-label', localize('unwrapped.verdict.label', "The Verdict"));
			DOM.append(card, DOM.$('span.unwrapped-verdict-glow', { 'aria-hidden': 'true' }));
			const badge = DOM.append(card, DOM.$('div.unwrapped-verdict-badge', { 'aria-hidden': 'true' }));
			DOM.append(badge, DOM.$(`span${ThemeIcon.asCSSSelector(verdictIcons[verdict.id])}`));
			const copy = DOM.append(card, DOM.$('div.unwrapped-verdict-copy'));
			DOM.append(copy, DOM.$('div.unwrapped-verdict-kicker')).textContent = localize('unwrapped.verdict.kicker', "So… who were you this year?");
			const title = DOM.append(copy, DOM.$('div.unwrapped-verdict-title'));
			DOM.append(title, DOM.$('span.unwrapped-verdict-prefix')).textContent = localize('unwrapped.verdict.prefix', "You are");
			DOM.append(title, DOM.$('span.unwrapped-verdict-name')).textContent = verdict.title;
			DOM.append(copy, DOM.$('p.unwrapped-verdict-tagline')).textContent = verdict.tagline;
			renderStats(card, 'unwrapped-verdict-evidence', verdict.evidence);
		}
		if (facts.length) {
			const card = DOM.append(insights, DOM.$('section.unwrapped-fun-facts'));
			card.setAttribute('aria-label', localize('unwrapped.funFacts', "Fun Facts"));
			DOM.append(card, DOM.$('h3.unwrapped-section-heading')).textContent = localize('unwrapped.funFacts', "Fun Facts");
			renderStats(card, 'unwrapped-fun-facts-list', facts);
		}
	}

	private renderExport(container: HTMLElement, history: IUnwrappedHistory): void {
		const preview = DOM.append(container, DOM.$('.unwrapped-export'));
		const lines = this.summary;
		const header = DOM.append(preview, DOM.$('.unwrapped-export-header'));
		DOM.append(header, DOM.$('h3.unwrapped-section-heading')).textContent = localize('unwrapped.export.heading', "Share Your Unwrapped");
		const orientations = DOM.append(header, DOM.$('.unwrapped-export-orientations'));
		orientations.setAttribute('role', 'group');
		orientations.setAttribute('aria-label', localize('unwrapped.export.orientation', "Stat card orientation"));
		const captionActions = DOM.append(preview, DOM.$('.unwrapped-export-actions'));
		DOM.append(captionActions, DOM.$('p.unwrapped-export-hint')).textContent = localize('unwrapped.export.shareHint', "Share your recap with {0}.", unwrappedShareHashtag);
		this.button(captionActions, localize('unwrapped.export.copyCaption', "Copy Caption"), this.chapterStore, () => {
			void this.clipboardService.writeText(unwrappedShareCaption(history.snapshot)).then(() => status(localize('unwrapped.captionCopied', "Caption copied.")), error => this.notificationService.error(error));
		}, { secondary: true });
		const gallery = DOM.append(preview, DOM.$('.unwrapped-export-gallery'));
		gallery.setAttribute('role', 'group');
		gallery.setAttribute('aria-label', localize('unwrapped.export.gallery', "Shareable Images"));
		const actions = DOM.append(preview, DOM.$('.unwrapped-export-actions'));
		const dashboard = unwrappedDashboard(history.snapshot, history.github, history.blobby);
		const targets: { readonly id: UnwrappedExportTarget; readonly label: string; readonly description: string }[] = [
			...unwrappedExportFormats(),
			...dashboard.cards.map(card => ({ id: `landscape-card-${card.id}` as const, label: card.label, description: card.caption })),
		];
		const tiles: { id: UnwrappedExportTarget; readonly label: string; readonly description: string; readonly cardId?: string; readonly tile: HTMLElement; readonly image: HTMLCanvasElement }[] = [];
		for (const target of targets) {
			const tile = DOM.$<HTMLButtonElement>('button.unwrapped-export-tile', { type: 'button', title: target.description });
			const cardId = target.id.startsWith('landscape-card-') ? target.id.slice('landscape-card-'.length) : undefined;
			tile.dataset.format = cardId ? 'landscape' : target.id;
			tile.setAttribute('aria-label', localize('unwrapped.export.tile', "{0}: {1}", target.label, target.description));
			const frame = DOM.append(tile, DOM.$('.unwrapped-export-tile-frame'));
			const image = DOM.append(frame, DOM.$<HTMLCanvasElement>('canvas.unwrapped-image-preview', { 'aria-hidden': 'true' }));
			try {
				this.imageExport.render(image, dashboard, target.id);
			} catch (error) {
				this.logService.error(`[Unwrapped] Image preview failed for ${target.id}`, error);
				continue;
			}
			gallery.appendChild(tile);
			tiles.push({ id: target.id, label: target.label, description: target.description, cardId, tile, image });
		}
		const setOrientation = (landscape: boolean) => {
			landscapeButton.element.setAttribute('aria-pressed', String(landscape));
			portraitButton.element.setAttribute('aria-pressed', String(!landscape));
			for (const entry of tiles) {
				if (!entry.cardId) {
					continue;
				}
				entry.id = landscape ? `landscape-card-${entry.cardId}` : `card-${entry.cardId}`;
				entry.tile.dataset.format = landscape ? 'landscape' : 'portrait';
				const description = landscape
					? localize('unwrapped.format.landscape.description', "1200 × 800 landscape card: {0}", entry.description)
					: localize('unwrapped.format.portrait.description', "1080 × 1350 portrait card: {0}", entry.description);
				entry.tile.setAttribute('title', description);
				entry.tile.setAttribute('aria-label', localize('unwrapped.export.tile', "{0}: {1}", entry.label, description));
				this.imageExport.render(entry.image, dashboard, entry.id);
			}
		};
		const landscapeButton = this.button(orientations, localize('unwrapped.export.landscape', "Landscape Cards"), this.chapterStore, () => {
			setOrientation(true);
			status(localize('unwrapped.export.landscapeSelected', "Stat cards use landscape orientation."));
		}, { secondary: true });
		const portraitButton = this.button(orientations, localize('unwrapped.export.portrait', "Portrait Cards"), this.chapterStore, () => {
			setOrientation(false);
			status(localize('unwrapped.export.portraitSelected', "Stat cards use portrait orientation."));
		}, { secondary: true });
		setOrientation(true);
		if (dashboard.cards.some(card => card.id === 'blobby')) {
			this.loadBlobbySprite(preview, () => {
				for (const entry of tiles) {
					if (entry.cardId === 'blobby') {
						this.imageExport.render(entry.image, dashboard, entry.id);
					}
				}
			});
		}
		let selected = tiles[0];
		const select = (next: typeof selected) => {
			selected = next;
			for (const { tile } of tiles) {
				tile.setAttribute('aria-pressed', String(tile === next.tile));
			}
		};
		for (const entry of tiles) {
			this.chapterStore.add(DOM.addDisposableListener(entry.tile, DOM.EventType.CLICK, () => {
				select(entry);
				status(localize('unwrapped.export.selected', "{0} selected.", entry.label));
			}));
		}
		if (selected) {
			select(selected);
			this.button(actions, localize('unwrapped.export.saveAll', "Save All Images"), this.chapterStore, () => {
				void this.imageExport.saveAll(gallery, dashboard, tiles.map(tile => tile.id)).then(count => {
					if (count) {
						status(localize('unwrapped.export.savedAll', "Saved {0} images.", count));
					}
				}, error => this.notificationService.error(error));
			});
			this.button(actions, localize('unwrapped.export.save', "Save Selected"), this.chapterStore, () => {
				void this.imageExport.save(selected.image, unwrappedExportFileName(dashboard.year, selected.id)).catch(error => this.notificationService.error(error));
			}, { secondary: true });
			this.button(actions, localize('unwrapped.export.copyImage', "Copy Selected"), this.chapterStore, () => {
				void this.clipboardService.writeImage(this.imageExport.encode(selected.image)).then(() => status(localize('unwrapped.imageCopied', "Image copied.")), error => this.notificationService.error(error));
			}, { secondary: true });
		} else {
			gallery.remove();
			DOM.append(preview, DOM.$('p')).textContent = localize('unwrapped.imageFailed', "Image preview is unavailable. You can still copy the caption or summary.");
		}
		this.button(actions, localize('unwrapped.export.copy', "Copy Summary"), this.chapterStore, () => {
			void this.clipboardService.writeText(lines.join('\n')).then(() => status(localize('unwrapped.copied', "Summary copied.")), error => this.notificationService.error(error));
		}, { secondary: true });
		DOM.append(preview, DOM.$('p.unwrapped-export-privacy')).textContent = localize('unwrapped.export.privacy', "Images and text omit prompts, paths, account details, session titles, model identifiers, skill names, and MCP names.");
	}

	/** Loads the user's current pet color as a static idle frame for the Blobby share card. */
	private loadBlobbySprite(owner: HTMLElement, onDidLoad: () => void): void {
		const source = getChatPetSpriteSources(getChatPetColorVariant(this.chatPetService.color.get())).cool.reducedMotion;
		const image = DOM.$<HTMLImageElement>('img');
		this.chapterStore.add(DOM.addDisposableListener(image, 'load', () => {
			this.imageExport.setBlobbySprite({ image, frameWidth: source.frameWidth, frameHeight: source.frameHeight ?? source.frameWidth });
			onDidLoad();
		}));
		image.src = source.url;
	}

	/** Counts a chapter's numeric amount up from zero; values without an amount, and reduced motion, render immediately. */
	private countUp(target: HTMLElement, chapter: IUnwrappedChapter): void {
		const { amount, format, value } = chapter;
		if (amount === undefined || !format || !Number.isFinite(amount) || amount <= 0 || this.accessibilityService.isMotionReduced()) {
			target.textContent = value;
			return;
		}
		const targetWindow = DOM.getWindow(target);
		const frame = this.chapterStore.add(new MutableDisposable());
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

	private button(parent: HTMLElement, label: string, store: DisposableStore, action: () => void, options: IButtonOptions = {}): Button {
		const button = store.add(new Button(parent, { ...defaultButtonStyles, ...options }));
		button.label = label;
		store.add(button.onDidClick(action));
		return button;
	}

	createAccessibleProvider(type: AccessibleViewType): AccessibleContentProvider {
		const previous = DOM.getActiveElement();
		const content = type === AccessibleViewType.Help ? [
			localize('unwrapped.help.orientation', "VS Code Unwrapped is a chapter-based recap. Tab between chapter buttons, Play or Pause, Previous Chapter, Next Chapter, and Refresh. Press Enter or Space to activate a button."),
			localize('unwrapped.help.arrows', "Inside the recap, press Left Arrow or Right Arrow for the previous or next chapter, and Home or End for the first or last chapter. Focus moves to the new chapter's heading."),
			localize('unwrapped.help.autoplay', "Chapters advance automatically every few seconds until the Summary unless reduced motion or a screen reader is active. Use Pause to stop autoplay and Play to resume it."),
			localize('unwrapped.help.view', "Read the current chapter in Accessible View with {0}.", '<keybinding:editor.action.accessibleView>'),
			localize('unwrapped.help.export', "In the final Summary chapter, use Copy Caption for a short post or Copy Summary for the full recap. Use Landscape Cards or Portrait Cards to change the stat cards' orientation. Select an image tile, then use Save Selected or Copy Selected, or use Save All Images."),
		].join('\n\n') : this.chapter ? unwrappedChapterText(this.chapter) : this.root?.textContent ?? '';
		return new AccessibleContentProvider(AccessibleViewProviderId.SessionsUnwrapped, { type }, () => content, () => {
			if (DOM.isHTMLElement(previous) && previous.isConnected) {
				previous.focus();
			} else {
				this.focus();
			}
		}, AccessibilityVerbositySettingId.SessionsUnwrapped);
	}

	override focus(): void {
		(this.heading ?? this.root)?.focus();
	}

	layout(_width: number, height: number): void {
		this.lastHeight = height;
		this.fit();
	}

	private fit(): void {
		const parent = this.root?.parentElement;
		if (!this.root || !parent) {
			return;
		}
		// The host scrolls its padded content, so fill exactly the viewport height to keep the recap on one screen.
		const viewport = parent.parentElement?.clientHeight || this.lastHeight;
		const style = DOM.getWindow(parent).getComputedStyle(parent);
		this.root.style.height = `${Math.max(0, viewport - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom))}px`;
	}

	override dispose(): void {
		this.scan.value?.cancel();
		super.dispose();
	}
}
