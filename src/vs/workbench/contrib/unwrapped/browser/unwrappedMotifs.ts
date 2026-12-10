/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as DOM from '../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../base/browser/keyboardEvent.js';
import { Button } from '../../../../base/browser/ui/button/button.js';
import { createPixelSpinner } from '../../../../base/browser/ui/pixelSpinner/pixelSpinner.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { matchesFuzzy } from '../../../../base/common/filters.js';
import { KeyCode } from '../../../../base/common/keyCodes.js';
import { DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize } from '../../../../nls.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';

/** The story card's design size. The card scales as a whole to fit its host. */
export const unwrappedCardWidth = 378;
export const unwrappedCardHeight = 660;

/** What a page gives its motif: where to draw, the words it can bring in, and timers that end with the page. */
export interface IUnwrappedMotifContext {
	/** The part of the page under the text, where the feature plays out. */
	readonly stage: HTMLElement;
	/** The page's text block. */
	readonly text: HTMLElement;
	/** The visible title. Screen readers read a separate copy, so motifs may retype or restyle it. */
	readonly title: HTMLElement;
	/** The visible number, when the page has one. Screen readers read a separate copy. */
	readonly value: HTMLElement | undefined;
	/** The last page's totals, one row each. */
	readonly stats: readonly IUnwrappedStatRow[];
	/** Show the settled composition right away: reduced motion, stills and fixtures. */
	readonly reduced: boolean;
	/** Cleared when the page changes. */
	readonly store: DisposableStore;
	/** Runs after a delay unless the page changes first. */
	after(ms: number, run: () => void): void;
	/** Calls `step` with the elapsed milliseconds on every frame until it returns false. */
	animate(step: (elapsed: number) => boolean): void;
	/** Tells screen readers about something the motif changed. */
	announce(text: string): void;
	/** Shows a short line about what the pointer is over, or clears it. */
	describe(text: string | undefined): void;
	/** Turns to the next page. */
	next(): void;
}

/** A page's feature in motion. */
export interface IUnwrappedMotif {
	/** Handles a key on its page, such as Tab to accept a suggestion. Returns whether it did. */
	onKeyDown?(event: StandardKeyboardEvent): boolean;
}

export type UnwrappedMotifFactory = (context: IUnwrappedMotifContext) => IUnwrappedMotif | void;

/** One total on the last page: its row, label and value. */
export interface IUnwrappedStatRow {
	readonly row: HTMLElement;
	readonly label: HTMLElement;
	readonly value: HTMLElement;
}

const typingSpeed = 38;

function el<T extends HTMLElement = HTMLElement>(parent: HTMLElement, selector: string, text?: string): T {
	const element = DOM.append(parent, DOM.$<T>(selector));
	if (text !== undefined) {
		element.textContent = text;
	}
	return element;
}

function decorative<T extends HTMLElement>(element: T): T {
	element.setAttribute('aria-hidden', 'true');
	return element;
}

/** The editor's text cursor. It holds still while typing and blinks once it rests, like the real one. */
export function unwrappedCaret(parent: HTMLElement): HTMLElement {
	return decorative(el(parent, 'span.unwrapped-caret'));
}

/**
 * Types `text` into `target` one character at a time with the caret after it, then calls `done`. Reduced motion shows
 * the text right away.
 */
export function unwrappedTypeText(context: IUnwrappedMotifContext, target: HTMLElement, text: string, options: { readonly delay?: number; readonly speed?: number; readonly caret?: HTMLElement } = {}, done?: () => void): void {
	const { delay = 0, speed = typingSpeed, caret } = options;
	if (context.reduced) {
		target.textContent = text;
		if (caret) {
			target.appendChild(caret);
		}
		done?.();
		return;
	}
	const characters = [...text];
	let shown = -1;
	caret?.classList.add('typing');
	context.animate(elapsed => {
		const count = Math.max(0, Math.min(characters.length, Math.floor((elapsed - delay) / speed)));
		if (count !== shown) {
			shown = count;
			target.textContent = characters.slice(0, count).join('');
			if (caret) {
				target.appendChild(caret);
			}
		}
		if (count < characters.length) {
			return true;
		}
		caret?.classList.remove('typing');
		done?.();
		return false;
	});
}

function easeOutCubic(t: number): number {
	return 1 - Math.pow(1 - t, 3);
}

function easeInOutCubic(t: number): number {
	return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

/** A few 0s and 1s that fly out of a point and fade, the way keystrokes spark on the website. Purely decorative. */
export function unwrappedSparks(context: IUnwrappedMotifContext, host: HTMLElement, x: number, y: number, count = 12): void {
	if (context.reduced) {
		return;
	}
	const tones = ['blue', 'purple', 'green', 'orange', 'yellow', 'red'];
	for (let i = 0; i < count; i++) {
		const spark = decorative(el(host, 'span.unwrapped-spark', Math.random() < 0.5 ? '0' : '1'));
		const angle = -Math.PI / 2 + (Math.random() - 0.5) * Math.PI * 1.5;
		const distance = 26 + Math.random() * 46;
		spark.style.left = `${x}px`;
		spark.style.top = `${y}px`;
		spark.style.setProperty('--unwrapped-dx', `${Math.cos(angle) * distance}px`);
		spark.style.setProperty('--unwrapped-dy', `${Math.sin(angle) * distance}px`);
		spark.style.setProperty('--unwrapped-spin', `${(Math.random() - 0.5) * 120}deg`);
		spark.dataset.tone = tones[i % tones.length];
		spark.style.animationDelay = `${Math.floor(Math.random() * 90)}ms`;
		context.after(1100, () => spark.remove());
	}
}

// #region Command palette

export type UnwrappedPaletteState = 'ready' | 'loading' | 'empty';

export interface IUnwrappedPaletteOptions {
	readonly state: UnwrappedPaletteState;
	/** The command, as the Command Palette lists it. */
	readonly command: string;
	/** What autoplay types, as a person would. */
	readonly query: string;
}

/**
 * The story opens the way VS Code features do: from the Command Palette. The query types itself unless you type first,
 * the list filters like the real one, and Enter runs the command. While history loads, the palette's own progress bar
 * runs along its top edge.
 */
export function unwrappedPaletteMotif(options: IUnwrappedPaletteOptions): UnwrappedMotifFactory {
	return context => {
		const palette = el(context.stage, `.unwrapped-palette.${options.state}`);
		if (options.state === 'loading') {
			decorative(el(palette, '.unwrapped-palette-progress'));
		}
		const inputRow = el(palette, '.unwrapped-palette-input');
		const list = el(palette, '.unwrapped-palette-list');
		const ready = options.state === 'ready';
		if (!ready) {
			// While the year loads, or when there is nothing to show, the palette is a picture of itself: nothing to click.
			decorative(palette);
			el(inputRow, 'span.unwrapped-palette-value', `>${options.query}`);
			const row = el(list, '.unwrapped-palette-row');
			el(row, 'span.unwrapped-palette-label', options.command);
			return;
		}

		// The command prefix stays put in front of the field, so the field holds only the query.
		decorative(el(inputRow, 'span.unwrapped-palette-prefix', '>'));
		const input = el<HTMLInputElement>(inputRow, 'input.unwrapped-palette-field');
		input.type = 'text';
		input.spellcheck = false;
		input.setAttribute('aria-label', localize('unwrapped.palette.input', "Command Palette"));
		const row = el<HTMLButtonElement>(list, 'button.unwrapped-palette-row.focused');
		row.type = 'button';
		const label = el(row, 'span.unwrapped-palette-label');
		const detail = el(row, 'span.unwrapped-palette-detail', localize('unwrapped.palette.recent', "recently used"));
		const empty = decorative(el(list, '.unwrapped-palette-row.empty', localize('unwrapped.palette.noResults', "No matching commands")));
		empty.hidden = true;

		let runnable = true;
		const render = () => {
			const query = input.value.trim();
			const matches = query ? matchesFuzzy(query, options.command, true) : [];
			runnable = !!matches;
			row.hidden = !runnable;
			empty.hidden = runnable;
			DOM.clearNode(label);
			let at = 0;
			for (const match of matches ?? []) {
				label.append(options.command.slice(at, match.start));
				el(label, 'span.unwrapped-palette-match', options.command.slice(match.start, match.end));
				at = match.end;
			}
			label.append(options.command.slice(at));
			detail.hidden = !!query;
		};
		render();

		let touched = false;
		const run = () => {
			if (runnable) {
				row.classList.add('running');
				context.next();
			}
		};
		context.store.add(DOM.addDisposableListener(input, DOM.EventType.INPUT, () => {
			touched = true;
			render();
		}));
		context.store.add(DOM.addDisposableListener(input, DOM.EventType.FOCUS, () => touched = true));
		context.store.add(DOM.addDisposableListener(input, DOM.EventType.KEY_DOWN, (e: KeyboardEvent) => {
			if (e.key === 'Enter') {
				DOM.EventHelper.stop(e, true);
				run();
			}
		}));
		context.store.add(DOM.addDisposableListener(row, DOM.EventType.CLICK, e => {
			DOM.EventHelper.stop(e, true);
			run();
		}));

		// Typing anywhere on the page goes into the palette, as it does once the Command Palette is open.
		const motif: IUnwrappedMotif = {
			onKeyDown: event => {
				const key = event.browserEvent.key;
				if (key.length === 1 && key !== ' ' && !event.ctrlKey && !event.altKey && !event.metaKey) {
					// Your own typing replaces the query the palette typed for you.
					if (!touched) {
						touched = true;
						input.value = '';
						render();
					}
					input.focus();
				}
				// Let the key through, so the character lands in the field.
				return false;
			}
		};
		if (context.reduced) {
			input.value = options.query;
			render();
			return motif;
		}
		// The query types itself, at a person's pace, unless you get there first.
		const characters = [...options.query];
		let typed = 0;
		const typeNext = () => {
			if (touched || typed >= characters.length) {
				return;
			}
			input.value = characters.slice(0, ++typed).join('');
			render();
			context.after(85 + Math.random() * 70, typeNext);
		};
		context.after(900, typeNext);
		return motif;
	};
}

// #endregion

// #region The year, typed

/** The year, typed on the first line of an empty editor: the palette's command opened something new. */
export function unwrappedYearLineMotif(year: number): UnwrappedMotifFactory {
	return context => {
		const line = decorative(el(context.stage, '.unwrapped-year-line'));
		el(line, 'span.unwrapped-line-number', '1');
		const digits = el(line, 'span.unwrapped-year-digits');
		unwrappedTypeText(context, digits, String(year), { delay: 260, speed: 150, caret: unwrappedCaret(line) });
	};
}

// #endregion

// #region Ghost text and the minimap

export interface IUnwrappedGhostOptions {
	/** Turns or saves per day of the year. */
	readonly daily?: readonly number[];
	readonly year: number;
	/** The zero-based day of the year the recap was made on. */
	readonly today: number;
	/** How one day's count reads, such as "12 chat turns". */
	readonly describe: (count: number) => string;
}

/** The longest run of days with activity. The earliest run wins a tie. */
export function unwrappedLongestRun(daily: readonly number[]): { readonly start: number; readonly length: number } | undefined {
	let best: { start: number; length: number } | undefined;
	let start = -1;
	for (let day = 0; day <= daily.length; day++) {
		const active = day < daily.length && daily[day] > 0;
		if (active && start < 0) {
			start = day;
		} else if (!active && start >= 0) {
			if (!best || day - start > best.length) {
				best = { start, length: day - start };
			}
			start = -1;
		}
	}
	return best;
}

/**
 * The year's number arrives as an inline suggestion: the caret waits, the number appears in ghost text with a Tab
 * keycap, and pressing Tab accepts it with a wipe to full ink. Under it, the year reads like a minimap: one line per
 * day, as long as that day was busy, with the longest streak highlighted.
 */
export function unwrappedGhostMotif(options: IUnwrappedGhostOptions): UnwrappedMotifFactory {
	return context => {
		const value = context.value;
		let accepted = false;
		let offered = false;
		let accept = () => { };
		if (value) {
			const text = value.textContent ?? '';
			DOM.clearNode(value);
			const line = el(value, 'span.unwrapped-ghost-line');
			const caret = unwrappedCaret(line);
			const ghost = el(line, 'span.unwrapped-ghost', text);
			// The hint the editor shows next to an inline suggestion. Clicking it accepts too; on the keyboard, Tab itself does.
			const hint = el<HTMLButtonElement>(line, 'button.unwrapped-ghost-hint');
			hint.type = 'button';
			hint.tabIndex = -1;
			hint.setAttribute('aria-label', localize('unwrapped.ghost.accept', "Accept Suggestion"));
			el(hint, 'span', localize('unwrapped.ghost.acceptLabel', "Accept"));
			el(hint, 'span.unwrapped-keycap', localize('unwrapped.ghost.tab', "Tab"));
			accept = () => {
				if (accepted) {
					return;
				}
				accepted = true;
				line.classList.add('accepted');
				caret.style.transform = `translateX(${ghost.offsetWidth}px)`;
			};
			context.store.add(DOM.addDisposableListener(hint, DOM.EventType.CLICK, e => {
				DOM.EventHelper.stop(e, true);
				if (offered) {
					accept();
				}
			}));
			const offer = () => {
				offered = true;
				line.classList.add('shown');
			};
			if (context.reduced) {
				offer();
				accept();
			} else {
				context.after(options.daily ? 1500 : 500, offer);
				context.after(options.daily ? 3100 : 2100, accept);
			}
		}
		if (options.daily) {
			unwrappedMinimap(context, options.daily, options);
		}
		return {
			onKeyDown: event => {
				if (event.keyCode === KeyCode.Tab && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey && !accepted && offered) {
					accept();
					return true;
				}
				return false;
			}
		};
	};
}

function unwrappedMinimap(context: IUnwrappedMotifContext, daily: readonly number[], options: IUnwrappedGhostOptions): void {
	const minimap = el(context.stage, '.unwrapped-minimap');
	const months = el(minimap, '.unwrapped-minimap-months');
	const slider = decorative(el(minimap, '.unwrapped-minimap-slider'));
	const max = Math.max(1, ...daily);
	const streak = unwrappedLongestRun(daily.slice(0, options.today + 1));
	let day = 0;
	const todayMonth = new Date(options.year, 0, 1 + options.today).getMonth();
	for (let month = 0; month < 12; month++) {
		const column = el(months, '.unwrapped-minimap-month');
		column.style.setProperty('--unwrapped-index', String(month));
		const lines = decorative(el(column, '.unwrapped-minimap-lines'));
		const length = new Date(options.year, month + 1, 0).getDate();
		for (let date = 0; date < length; date++, day++) {
			const count = daily[day] ?? 0;
			const line = el(lines, '.unwrapped-minimap-line');
			line.dataset.day = String(day);
			if (day > options.today) {
				line.classList.add('ahead');
				continue;
			}
			if (count > 0) {
				// Like a minimap of code: each day is a line, as long as the day was busy.
				line.style.setProperty('--unwrapped-width', `${20 + 80 * Math.sqrt(count / max)}%`);
				line.classList.add('active');
				if (streak && day >= streak.start && day < streak.start + streak.length) {
					line.classList.add('streak');
				}
			}
		}
		decorative(el(column, 'span.unwrapped-minimap-label', new Date(options.year, month, 1).toLocaleDateString(undefined, { month: 'narrow' })));
	}
	slider.style.setProperty('--unwrapped-index', String(todayMonth));
	if (!context.reduced) {
		minimap.classList.add('revealing');
	}
	context.store.add(DOM.addDisposableListener(minimap, DOM.EventType.POINTER_MOVE, (e: PointerEvent) => {
		const target = DOM.isHTMLElement(e.target) ? e.target.closest<HTMLElement>('.unwrapped-minimap-line') : null;
		const index = target ? Number(target.dataset.day) : NaN;
		if (!target || isNaN(index) || index > options.today) {
			context.describe(undefined);
			return;
		}
		const date = new Date(options.year, 0, 1 + index).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
		context.describe(localize('unwrapped.minimap.day', "{0}: {1}", date, options.describe(daily[index] ?? 0)));
	}));
	context.store.add(DOM.addDisposableListener(minimap, DOM.EventType.POINTER_LEAVE, () => context.describe(undefined)));
	if (streak && streak.length > 1) {
		const note = el(context.stage, 'p.unwrapped-motif-note', localize('unwrapped.minimap.note', "Each line is a day, as long as it was busy. Highlighted: your longest streak, {0} days.", streak.length));
		note.classList.add('unwrapped-minimap-note');
	}
}

// #endregion

// #region Debugger

export interface IUnwrappedDebugOptions {
	/** Turns or saves started in each hour of the day. */
	readonly hours: readonly number[];
	readonly describe: (hour: number, count: number) => string;
	/** The paused line's inline value, such as "2,345 turns". */
	readonly inlineValue: (count: number) => string;
}

/**
 * Your day as a file with one line per hour, each as long as that hour was busy. A breakpoint marks the busiest hour,
 * the debugger steps down through the day and pauses there, and the hour arrives as the paused line's value.
 */
export function unwrappedDebugMotif(options: IUnwrappedDebugOptions): UnwrappedMotifFactory {
	return context => {
		const hours = options.hours.length === 24 ? options.hours : Array.from({ length: 24 }, (_, hour) => options.hours[hour] ?? 0);
		const max = Math.max(1, ...hours);
		const peak = hours.indexOf(Math.max(...hours));
		const debug = el(context.stage, '.unwrapped-debug');
		const highlight = decorative(el(debug, '.unwrapped-debug-highlight'));
		const lines: HTMLElement[] = [];
		for (let hour = 0; hour < 24; hour++) {
			const line = decorative(el(debug, '.unwrapped-debug-line'));
			line.dataset.hour = String(hour);
			const glyph = el(line, 'span.unwrapped-debug-glyph');
			if (hour === peak) {
				glyph.classList.add(...ThemeIcon.asClassNameArray(Codicon.debugBreakpoint));
			}
			el(line, 'span.unwrapped-debug-number', String(hour).padStart(2, '0'));
			const code = el(line, 'span.unwrapped-debug-code');
			// Leave room after the longest line for the paused line's inline value.
			code.style.setProperty('--unwrapped-width', `${hours[hour] > 0 ? 6 + 62 * hours[hour] / max : 0}%`);
			code.style.setProperty('--unwrapped-break', `${30 + (hour * 29) % 45}%`);
			if (hour === peak) {
				el(code, 'span.unwrapped-debug-inline', options.inlineValue(hours[hour]));
			}
			lines.push(line);
		}
		const arrow = decorative(el(debug, `span.unwrapped-debug-arrow${ThemeIcon.asCSSSelector(Codicon.debugStackframe)}`));
		const moveTo = (line: number) => {
			const y = lines[line]?.offsetTop ?? 0;
			arrow.style.transform = `translateY(${y}px)`;
			highlight.style.transform = `translateY(${y}px)`;
		};
		const pause = () => {
			debug.classList.add('paused');
			lines[peak]?.classList.add('paused');
			context.value?.classList.add('shown');
		};
		context.store.add(DOM.addDisposableListener(debug, DOM.EventType.POINTER_MOVE, (e: PointerEvent) => {
			const target = DOM.isHTMLElement(e.target) ? e.target.closest<HTMLElement>('.unwrapped-debug-line') : null;
			const hour = target ? Number(target.dataset.hour) : NaN;
			context.describe(isNaN(hour) ? undefined : options.describe(hour, hours[hour]));
		}));
		context.store.add(DOM.addDisposableListener(debug, DOM.EventType.POINTER_LEAVE, () => context.describe(undefined)));
		context.value?.classList.add('unwrapped-reveal');
		if (context.reduced) {
			moveTo(peak);
			debug.classList.add('running');
			pause();
			return;
		}
		moveTo(0);
		context.after(500, () => {
			debug.classList.add('running');
			const duration = Math.min(1900, 500 + peak * 70);
			let current = -1;
			context.animate(elapsed => {
				const progress = Math.min(1, elapsed / duration);
				const line = Math.round(peak * easeOutCubic(progress));
				if (line !== current) {
					current = line;
					moveTo(line);
				}
				if (progress < 1) {
					return true;
				}
				pause();
				return false;
			});
		});
	};
}

// #endregion

// #region Working

export interface IUnwrappedWorkingOptions {
	readonly durationMs: number;
	readonly format: (ms: number) => string;
}

/**
 * The longest turn, replayed as Chat's working state: VS Code's six-dot pixel spinner runs while the clock races to the
 * real duration, then it settles to done.
 */
export function unwrappedWorkingMotif(options: IUnwrappedWorkingOptions): UnwrappedMotifFactory {
	return context => {
		const working = decorative(el(context.stage, '.unwrapped-working'));
		const icon = el(working, '.unwrapped-working-icon');
		const spinner = createPixelSpinner(icon);
		context.store.add(spinner);
		el(icon, `span.unwrapped-working-check${ThemeIcon.asCSSSelector(Codicon.check)}`);
		const label = el(working, '.unwrapped-working-label');
		const finalValue = options.format(options.durationMs);
		const done = () => {
			working.classList.add('done');
			label.textContent = localize('unwrapped.working.done', "Worked for {0}", finalValue);
			if (context.value) {
				context.value.textContent = finalValue;
			}
		};
		if (context.reduced) {
			done();
			return;
		}
		// allow-any-unicode-next-line
		label.textContent = localize('unwrapped.working.label', "Working…");
		const run = 2600;
		context.animate(elapsed => {
			const progress = Math.min(1, Math.max(0, elapsed - 300) / run);
			if (context.value) {
				context.value.textContent = options.format(Math.round(options.durationMs * easeInOutCubic(progress) / 1000) * 1000);
			}
			if (progress < 1) {
				return true;
			}
			done();
			return false;
		});
	};
}

// #endregion

// #region Proposed edit

export interface IUnwrappedProposedEditOptions {
	/** The line the edit replaces. */
	readonly removed: string;
	/** How long the edit waits before it keeps itself, in milliseconds. */
	readonly autoKeep?: number;
}

/**
 * The verdict arrives as a proposed edit: the question is struck out in red, your answer inserted in green, and Keep
 * settles it into clean text. Autoplay keeps it for you if you don't.
 */
export function unwrappedProposedEditMotif(options: IUnwrappedProposedEditOptions): UnwrappedMotifFactory {
	return context => {
		const text = context.text;
		text.classList.add('unwrapped-diff');
		const removed = decorative(DOM.$('.unwrapped-diff-removed'));
		el(removed, 'span', options.removed);
		text.insertBefore(removed, context.title.parentElement);
		const actions = el(context.stage, '.unwrapped-diff-actions');
		const keep = context.store.add(new Button(actions, { ...defaultButtonStyles }));
		keep.label = localize('unwrapped.diff.keep', "Keep");
		keep.element.classList.add('unwrapped-keep');
		let kept = false;
		const settle = () => {
			if (kept) {
				return;
			}
			kept = true;
			// Keep hides itself, so keyboard focus moves to the page's heading instead of being lost.
			if (DOM.isAncestor(DOM.getActiveElement(), actions)) {
				context.title.parentElement?.focus();
			}
			text.classList.add('kept');
			actions.classList.add('kept');
			keep.enabled = false;
			context.announce(localize('unwrapped.diff.kept', "Kept."));
		};
		context.store.add(keep.onDidClick(settle));
		if (context.reduced) {
			text.classList.add('proposed');
			return;
		}
		context.after(250, () => text.classList.add('proposed'));
		// Like the chat editing bar, Keep fills while it waits and keeps on its own, unless you are about to click it.
		const timer = decorative(el(keep.element, 'span.unwrapped-keep-timer'));
		let remaining = options.autoKeep ?? 4600;
		timer.style.animationDuration = `${remaining}ms`;
		const targetWindow = DOM.getWindow(actions);
		let started = false;
		let pointerInside = false;
		let focusInside = false;
		let startedAt = 0;
		let handle: number | undefined;
		const run = () => {
			if (kept || !started || handle !== undefined || pointerInside || focusInside) {
				return;
			}
			startedAt = Date.now();
			handle = targetWindow.setTimeout(settle, remaining);
			actions.classList.add('timing');
			actions.classList.remove('waiting');
		};
		const hold = () => {
			if (handle !== undefined) {
				targetWindow.clearTimeout(handle);
				handle = undefined;
				remaining = Math.max(0, remaining - (Date.now() - startedAt));
			}
			actions.classList.toggle('waiting', started);
		};
		context.store.add(toDisposable(() => targetWindow.clearTimeout(handle)));
		context.store.add(DOM.addDisposableListener(actions, DOM.EventType.MOUSE_ENTER, () => { pointerInside = true; hold(); }));
		context.store.add(DOM.addDisposableListener(actions, DOM.EventType.MOUSE_LEAVE, () => { pointerInside = false; run(); }));
		context.store.add(DOM.addDisposableListener(actions, DOM.EventType.FOCUS_IN, () => { focusInside = true; hold(); }));
		context.store.add(DOM.addDisposableListener(actions, DOM.EventType.FOCUS_OUT, () => { focusInside = false; run(); }));
		context.after(900, () => {
			started = true;
			if (pointerInside || focusInside) {
				hold();
			} else {
				run();
			}
		});
	};
}

// #endregion

// #region Many cursors

/** The chart colors the cursors take, one per line, the way each collaborator gets a color in a shared editor. */
const cursorInks = ['blue', 'purple', 'green', 'orange', 'yellow'] as const;

/**
 * The year's totals, typed by many cursors at once: one per line, each in its own color with a small flag that shows
 * what it is writing. The cursors start a beat apart and type at their own pace; each flag flips to a check when its line
 * is done, a few 0s and 1s spark, and the cursors rest at the ends of their lines, as in the shared image.
 */
export function unwrappedCursorsMotif(icons: readonly (ThemeIcon | undefined)[] = []): UnwrappedMotifFactory {
	return context => {
		const cursorFor = (index: number) => {
			const cursor = decorative(DOM.$('span.unwrapped-cursor'));
			const flag = el(cursor, 'span.unwrapped-cursor-flag');
			const faces = el(flag, 'span.unwrapped-cursor-faces');
			el(faces, `span.unwrapped-cursor-face${ThemeIcon.asCSSSelector(icons[index] ?? Codicon.edit)}`);
			el(faces, `span.unwrapped-cursor-face.back${ThemeIcon.asCSSSelector(Codicon.check)}`);
			return cursor;
		};
		context.stats.forEach(({ row }, index) => row.dataset.ink = cursorInks[index % cursorInks.length]);
		if (context.reduced) {
			for (const [index, { value }] of context.stats.entries()) {
				value.appendChild(cursorFor(index)).classList.add('shown', 'done', 'rested');
			}
			return;
		}
		const writers = context.stats.map(({ row, label, value }, index) => {
			const cursor = cursorFor(index);
			const labelText = label.textContent ?? '';
			const valueText = value.textContent ?? '';
			label.textContent = '';
			value.textContent = '';
			row.classList.add('typing');
			label.appendChild(cursor);
			// Each cursor arrives a beat after the one above it and keeps its own pace.
			const start = 500 + index * 170;
			const speed = 30 + (index * 11) % 17;
			return { row, label, value, cursor, labelText, valueText, start, speed, shown: -1, done: false };
		});
		context.after(120, () => writers.forEach((writer, index) => context.after(index * 110, () => writer.cursor.classList.add('shown'))));
		const host = context.stage.parentElement ?? context.stage;
		const spark = (cursor: HTMLElement) => {
			// The page covers the card, so its corner is the origin for the sparks.
			const origin = host.getBoundingClientRect();
			const scale = origin.width ? host.offsetWidth / origin.width : 1;
			const rect = cursor.getBoundingClientRect();
			unwrappedSparks(context, host, (rect.left - origin.left) * scale, (rect.top - origin.top + rect.height / 2) * scale, 8);
		};
		context.animate(elapsed => {
			let typing = false;
			for (const writer of writers) {
				if (writer.done) {
					continue;
				}
				const total = writer.labelText.length + writer.valueText.length;
				const count = Math.max(0, Math.min(total, Math.floor((elapsed - writer.start) / writer.speed)));
				if (count !== writer.shown) {
					writer.shown = count;
					if (count <= writer.labelText.length) {
						writer.label.textContent = writer.labelText.slice(0, count);
						writer.label.appendChild(writer.cursor);
					} else {
						if (writer.label.textContent !== writer.labelText) {
							writer.label.textContent = writer.labelText;
						}
						writer.row.classList.add('leader');
						writer.value.textContent = writer.valueText.slice(0, count - writer.labelText.length);
						writer.value.appendChild(writer.cursor);
					}
					writer.cursor.classList.toggle('moving', count > 0 && count < total);
				}
				if (count < total) {
					typing = true;
					continue;
				}
				writer.done = true;
				writer.row.classList.remove('typing');
				context.after(150, () => {
					writer.cursor.classList.add('done');
					spark(writer.cursor);
				});
				context.after(1300, () => writer.cursor.classList.add('rested'));
			}
			return typing;
		});
	};
}

// #endregion

// #region Quick pick

export interface IUnwrappedPickItem {
	readonly label: string;
	readonly description: string;
	readonly icon?: ThemeIcon;
	/** Colors the row like a change: lines added or removed. */
	readonly tone?: 'added' | 'removed';
}

/** How far apart quick pick rows sit, which the selection bar moves by. Must match unwrapped.css. */
const pickRowPitch = 32;

/**
 * A ranking as a quick pick: the rows file in, then the selection walks up the list, the way the arrow keys move it,
 * and lands on your #1.
 */
export function unwrappedQuickPickMotif(items: readonly IUnwrappedPickItem[]): UnwrappedMotifFactory {
	return context => {
		const pick = decorative(el(context.stage, '.unwrapped-pick'));
		const list = el(pick, '.unwrapped-pick-list');
		const bar = el(list, '.unwrapped-pick-bar');
		const shown = items.slice(0, 5);
		const rows = shown.map((item, index) => {
			const row = el(list, '.unwrapped-pick-row');
			row.style.setProperty('--unwrapped-index', String(index));
			if (item.tone) {
				row.dataset.tone = item.tone;
			}
			if (item.icon) {
				el(row, `span${ThemeIcon.asCSSSelector(item.icon)}`);
			}
			el(row, 'span.unwrapped-pick-label', item.label);
			el(row, 'span.unwrapped-pick-description', item.description);
			return row;
		});
		const select = (index: number) => {
			bar.style.transform = `translateY(${index * pickRowPitch}px)`;
			rows.forEach((row, i) => row.classList.toggle('focused', i === index));
		};
		if (context.reduced || rows.length < 2) {
			select(0);
			return;
		}
		pick.classList.add('entering');
		bar.style.animationDelay = `${300 + (rows.length - 1) * 70}ms`;
		select(rows.length - 1);
		// After the rows arrive, the selection steps up one row at a time to the top.
		const arrived = 300 + rows.length * 70 + 260;
		for (let step = 1; step < rows.length; step++) {
			context.after(arrived + step * 150, () => select(rows.length - 1 - step));
		}
	};
}

// #endregion
