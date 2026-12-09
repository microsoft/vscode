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
import { DisposableStore } from '../../../../base/common/lifecycle.js';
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

		const input = el<HTMLInputElement>(inputRow, 'input.unwrapped-palette-field');
		input.type = 'text';
		input.spellcheck = false;
		input.value = '>';
		input.setAttribute('aria-label', localize('unwrapped.palette.input', "Command Palette"));
		input.setAttribute('aria-describedby', '');
		const row = el<HTMLButtonElement>(list, 'button.unwrapped-palette-row.focused');
		row.type = 'button';
		const label = el(row, 'span.unwrapped-palette-label');
		const detail = el(row, 'span.unwrapped-palette-detail', localize('unwrapped.palette.recent', "recently used"));
		const empty = decorative(el(list, '.unwrapped-palette-row.empty', localize('unwrapped.palette.noResults', "No matching commands")));
		empty.hidden = true;

		let runnable = true;
		const render = () => {
			const query = input.value.replace(/^>\s*/, '');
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
			if (!input.value.startsWith('>')) {
				input.value = `>${input.value}`;
			}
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

		if (context.reduced) {
			input.value = `>${options.query}`;
			render();
			return;
		}
		// The query types itself, at a person's pace, unless you get there first.
		const characters = [...options.query];
		let typed = 0;
		const typeNext = () => {
			if (touched || typed >= characters.length) {
				return;
			}
			input.value = `>${characters.slice(0, ++typed).join('')}`;
			render();
			context.after(85 + Math.random() * 70, typeNext);
		};
		context.after(900, typeNext);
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
			const keycap = el<HTMLButtonElement>(line, 'button.unwrapped-keycap', localize('unwrapped.ghost.tab', "Tab"));
			keycap.type = 'button';
			keycap.setAttribute('aria-label', localize('unwrapped.ghost.accept', "Accept Suggestion"));
			accept = () => {
				if (accepted) {
					return;
				}
				accepted = true;
				line.classList.add('accepted');
				caret.style.transform = `translateX(${ghost.offsetWidth}px)`;
				keycap.tabIndex = -1;
			};
			context.store.add(DOM.addDisposableListener(keycap, DOM.EventType.CLICK, e => {
				DOM.EventHelper.stop(e, true);
				accept();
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
				if (event.keyCode === KeyCode.Tab && !event.shiftKey && !accepted && offered) {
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
		context.after(4200, settle);
	};
}

// #endregion

// #region Many cursors

/**
 * The year's totals, typed by many cursors at once: one per line, the way multi-cursor editing works. When they finish,
 * each cursor sparks a few 0s and 1s.
 */
export function unwrappedCursorsMotif(): UnwrappedMotifFactory {
	return context => {
		const parts = context.stats.map(({ row, label, value }) => ({ row, label, value, labelText: label.textContent ?? '', valueText: value.textContent ?? '' }));
		if (context.reduced) {
			return;
		}
		const carets = parts.map(part => {
			part.label.textContent = '';
			part.value.textContent = '';
			part.row.classList.add('typing');
			return unwrappedCaret(part.label);
		});
		context.text.classList.add('cursors');
		const start = 700;
		const speed = 34;
		const longest = Math.max(0, ...parts.map(part => part.labelText.length + part.valueText.length));
		context.animate(elapsed => {
			const count = Math.max(0, Math.floor((elapsed - start) / speed));
			parts.forEach((part, i) => {
				const caret = carets[i];
				if (count <= part.labelText.length) {
					part.label.textContent = part.labelText.slice(0, count);
					part.label.appendChild(caret);
				} else {
					if (part.label.textContent !== part.labelText) {
						part.label.textContent = part.labelText;
					}
					part.row.classList.add('leader');
					part.value.textContent = part.valueText.slice(0, count - part.labelText.length);
					part.value.appendChild(caret);
				}
			});
			if (count < longest) {
				return true;
			}
			parts.forEach(part => part.row.classList.remove('typing'));
			// The page covers the card, so its corner is the origin for the sparks.
			const host = context.stage.parentElement ?? context.stage;
			const origin = host.getBoundingClientRect();
			const scale = origin.width ? host.offsetWidth / origin.width : 1;
			for (const caret of carets) {
				const rect = caret.getBoundingClientRect();
				unwrappedSparks(context, host, (rect.left - origin.left) * scale, (rect.top - origin.top + rect.height / 2) * scale, 9);
			}
			context.after(1500, () => context.text.classList.add('rested'));
			return false;
		});
	};
}

// #endregion

// #region Quick pick

export interface IUnwrappedPickItem {
	readonly label: string;
	readonly description: string;
	readonly icon?: ThemeIcon;
}

/** A ranking as a quick pick: your #1 sits on the focused row, and the rest file in under it. */
export function unwrappedQuickPickMotif(items: readonly IUnwrappedPickItem[], options: { readonly placeholder?: string } = {}): UnwrappedMotifFactory {
	return context => {
		const pick = decorative(el(context.stage, '.unwrapped-pick'));
		if (options.placeholder) {
			el(el(pick, '.unwrapped-pick-input'), 'span', options.placeholder);
		}
		const list = el(pick, '.unwrapped-pick-list');
		items.slice(0, 5).forEach((item, index) => {
			const row = el(list, '.unwrapped-pick-row');
			row.style.setProperty('--unwrapped-index', String(index));
			if (index === 0) {
				row.classList.add('focused');
			}
			if (item.icon) {
				el(row, `span${ThemeIcon.asCSSSelector(item.icon)}`);
			}
			el(row, 'span.unwrapped-pick-label', item.label);
			el(row, 'span.unwrapped-pick-description', item.description);
		});
		if (!context.reduced) {
			pick.classList.add('entering');
		}
	};
}

// #endregion
