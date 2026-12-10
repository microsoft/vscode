/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as DOM from '../../../../../base/browser/dom.js';
import { Disposable, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { localize } from '../../../../../nls.js';
import { unwrappedShareHashtag } from '../unwrappedPresentation.js';
import { IUnwrappedColors, IUnwrappedExperienceContext, UnwrappedCanvas } from './unwrappedCelebration.js';
import { IMixtapeScore } from './unwrappedMixtapeScore.js';
import { mixtapeAlpha } from './unwrappedMixtapeTracker.js';

const posterWidth = 1080;
const posterHeight = 1920;

/** Seconds as m:ss, like a track length. */
export function formatMixtapeLength(seconds: number): string {
	const whole = Math.round(seconds);
	return localize('unwrapped.mixtape.length', "{0}:{1}", Math.floor(whole / 60), String(whole % 60).padStart(2, '0'));
}

/**
 * The album at the end of the song: a cover drawn from the shape of the year, the verdict as the artist, and the
 * chapters as the track list, with the real share actions. The shared image is the album with totals only.
 */
export class MixtapeAlbum extends Disposable {
	readonly element: HTMLElement;
	private readonly cover: UnwrappedCanvas;
	private readonly share = this._register(new MutableDisposable());
	private readonly actions: HTMLElement;
	private readonly tracks: HTMLElement;
	private readonly body: HTMLElement;
	private colors: IUnwrappedColors | undefined;
	private logo: HTMLImageElement | undefined;
	private coverSize = 0;

	constructor(parent: HTMLElement, private readonly context: IUnwrappedExperienceContext, private readonly score: IMixtapeScore, onReplay: () => void) {
		super();
		const { year } = context;
		this.element = DOM.append(parent, DOM.$('section.unwrapped-mixtape-album'));
		this.element.setAttribute('aria-label', localize('unwrapped.mixtape.album.label', "{0}, the mixtape", year.year));
		this._register(toDisposable(() => this.element.remove()));
		const art = DOM.append(this.element, DOM.$('.unwrapped-mixtape-album-art'));
		this.cover = this._register(new UnwrappedCanvas(art, 'unwrapped-mixtape-cover'));
		const body = this.body = DOM.append(this.element, DOM.$('.unwrapped-mixtape-album-body'));
		DOM.append(body, DOM.$('.unwrapped-mixtape-album-eyebrow')).textContent = localize('unwrapped.mixtape.album.eyebrow', "{0} Unwrapped", year.year);
		DOM.append(body, DOM.$('h2.unwrapped-mixtape-album-title')).textContent = localize('unwrapped.mixtape.album.title', "{0}, the mixtape", year.year);
		DOM.append(body, DOM.$('p.unwrapped-mixtape-album-artist')).textContent = year.verdict
			? localize('unwrapped.mixtape.album.artist', "by {0}", year.verdict.title)
			: localize('unwrapped.mixtape.album.artistYou', "by you");
		const days = score.last + 1;
		DOM.append(body, DOM.$('p.unwrapped-mixtape-album-meta')).textContent = days === 1
			? localize('unwrapped.mixtape.album.metaOne', "{0}, {1} BPM, 1 day, {2}", score.keyName, score.bpm, formatMixtapeLength(score.duration))
			: localize('unwrapped.mixtape.album.meta', "{0}, {1} BPM, {2} days, {3}", score.keyName, score.bpm, days, formatMixtapeLength(score.duration));
		const list = this.tracks = DOM.append(body, DOM.$('ol.unwrapped-mixtape-tracks'));
		list.setAttribute('aria-label', localize('unwrapped.mixtape.album.tracks', "Track list"));
		year.chapters.forEach((chapter, index) => {
			const item = DOM.append(list, DOM.$('li.unwrapped-mixtape-track'));
			const number = DOM.append(item, DOM.$('span.unwrapped-mixtape-track-number', { 'aria-hidden': 'true' }));
			number.textContent = String(index + 1).padStart(2, '0');
			number.style.fontFamily = context.codeFont;
			const text = DOM.append(item, DOM.$('span.unwrapped-mixtape-track-text'));
			DOM.append(text, DOM.$('span.unwrapped-mixtape-track-title')).textContent = chapter.title;
			DOM.append(text, DOM.$('span.unwrapped-mixtape-track-caption')).textContent = chapter.caption;
			const value = DOM.append(item, DOM.$('span.unwrapped-mixtape-track-value'));
			value.textContent = chapter.value;
			value.style.fontFamily = context.codeFont;
		});
		this.actions = DOM.append(body, DOM.$('.unwrapped-mixtape-album-actions'));
		this.share.value = context.renderShareActions(this.actions, { poster: (canvas, colors) => this.drawPoster(canvas, colors), onReplay });
		const logo = DOM.$<HTMLImageElement>('img');
		// The poster draws the logo; on the web it comes from another origin and must not taint the canvas.
		logo.crossOrigin = /^https?:/.test(context.logoUrl) ? 'anonymous' : null;
		logo.onload = () => this.drawCover();
		logo.src = context.logoUrl;
		this.logo = logo;
	}

	setColors(colors: IUnwrappedColors): void {
		this.colors = colors;
		this.drawCover();
	}

	/**
	 * Sizes the cover, splits a long track list into two columns when there is room, and scales everything up on big
	 * stages. The cover draws at its scaled size, so it stays sharp. With `fitHeight`, the cover stacks above the
	 * title and track list and takes the height they leave, up to `coverSize`.
	 */
	layout(coverSize: number, columns: 1 | 2, zoom: number, fitHeight?: number): void {
		const count = this.context.year.chapters.length;
		this.tracks.classList.toggle('columns', columns === 2);
		this.tracks.style.gridTemplateRows = columns === 2 ? `repeat(${Math.ceil(count / 2)}, auto)` : '';
		this.element.style.zoom = zoom === 1 ? '' : String(zoom);
		const fitted = fitHeight === undefined ? coverSize : Math.max(coverSize * 0.4, Math.min(coverSize, fitHeight - this.body.offsetHeight));
		const size = Math.max(96, Math.round(fitted));
		this.coverSize = Math.round(size * zoom);
		this.cover.resize(this.coverSize, this.coverSize);
		this.cover.element.style.width = `${size}px`;
		this.cover.element.style.height = `${size}px`;
		this.drawCover();
	}

	/** Focuses the first share action. */
	focus(): void {
		const first = this.actions.firstElementChild?.firstElementChild;
		if (DOM.isHTMLElement(first)) {
			// Small editors scroll the album; keep the cover in view rather than jumping to the actions.
			first.focus({ preventScroll: true });
		}
	}

	private drawCover(): void {
		const colors = this.colors;
		if (!colors || !this.coverSize) {
			return;
		}
		const context = this.cover.context;
		const size = this.coverSize;
		const year = this.context.year;
		const light = colors.kind === 'light' || colors.kind === 'hcLight';
		context.clearRect(0, 0, size, size);
		context.fillStyle = colors.background;
		context.fillRect(0, 0, size, size);
		if (!colors.highContrast) {
			const wash = context.createLinearGradient(0, 0, size, size);
			wash.addColorStop(0, mixtapeAlpha(colors.inks[0], light ? 0.3 : 0.5));
			wash.addColorStop(0.6, mixtapeAlpha(colors.inks[1], light ? 0.16 : 0.26));
			wash.addColorStop(1, mixtapeAlpha(colors.inks[3], light ? 0.22 : 0.34));
			context.fillStyle = wash;
			context.fillRect(0, 0, size, size);
		}
		// The year's waveform: chat turns above the line, saves below, one bar per day, in the colors of the months.
		const days = this.score.rows.filter(row => !!row.day);
		const left = size * 0.08;
		const right = size * 0.92;
		const middle = size * 0.62;
		const reach = size * 0.2;
		const step = (right - left) / Math.max(1, days.length);
		const barWidth = Math.max(1, step * 0.72);
		let maxSaves = 0;
		for (const row of days) {
			maxSaves = Math.max(maxSaves, row.day!.saves);
		}
		for (const row of days) {
			const day = row.day!;
			const x = left + row.index * step;
			const ink = colors.inks[new Date(day.date).getMonth() % colors.inks.length];
			context.fillStyle = ink;
			const up = Math.max(row.level > 0 ? 2 : 0, row.level * reach);
			const down = maxSaves ? Math.max(day.saves ? 2 : 0, Math.sqrt(day.saves / maxSaves) * reach * 0.6) : 0;
			context.fillRect(x, middle - up, barWidth, up);
			context.globalAlpha = colors.highContrast ? 1 : 0.55;
			context.fillRect(x, middle + 2, barWidth, down);
			context.globalAlpha = 1;
		}
		context.fillStyle = colors.highContrast ? colors.foreground : mixtapeAlpha(colors.foreground, 0.35);
		context.fillRect(left, middle, right - left, 1);
		this.drawTitle(context, size, colors, String(year.year));
		if (colors.highContrast) {
			context.strokeStyle = colors.border;
			context.lineWidth = 2;
			context.strokeRect(1, 1, size - 2, size - 2);
		}
	}

	/** The cover's words: the year big in the editor font, the title, and the product in the corner. */
	private drawTitle(context: CanvasRenderingContext2D, size: number, colors: IUnwrappedColors, year: string): void {
		const pad = size * 0.08;
		context.textBaseline = 'alphabetic';
		context.textAlign = 'left';
		context.fillStyle = colors.foreground;
		context.font = `700 ${Math.round(size * 0.24)}px ${this.context.codeFont}`;
		context.fillText(year, pad - size * 0.01, pad + size * 0.2);
		context.font = `600 ${Math.round(size * 0.075)}px ${this.context.uiFont}`;
		context.fillStyle = colors.accent;
		context.fillText(localize('unwrapped.mixtape.cover.title', "the mixtape"), pad, pad + size * 0.31);
		const logo = this.logo?.complete && this.logo.naturalWidth ? this.logo : undefined;
		const bottom = size - pad;
		context.font = `${Math.round(size * 0.04)}px ${this.context.uiFont}`;
		context.fillStyle = colors.muted;
		if (logo) {
			context.drawImage(logo, pad, bottom - size * 0.05, size * 0.05, size * 0.05);
		}
		context.fillText(localize('unwrapped.mixtape.cover.brand', "VS Code Unwrapped"), pad + (logo ? size * 0.07 : 0), bottom - size * 0.012);
	}

	/** The shared image: the album cover with totals only, and the verdict as the artist. */
	private drawPoster(canvas: HTMLCanvasElement, colors: IUnwrappedColors): void {
		canvas.width = posterWidth;
		canvas.height = posterHeight;
		const context = canvas.getContext('2d');
		if (!context) {
			return;
		}
		const year = this.context.year;
		const light = colors.kind === 'light' || colors.kind === 'hcLight';
		context.fillStyle = colors.background;
		context.fillRect(0, 0, posterWidth, posterHeight);
		const pad = 96;
		const coverSize = posterWidth - pad * 2;
		const top = 160;
		// The cover: a square in the theme's colors, with the year and the title.
		context.save();
		context.translate(pad, top);
		context.fillStyle = colors.background;
		context.fillRect(0, 0, coverSize, coverSize);
		if (!colors.highContrast) {
			const wash = context.createLinearGradient(0, 0, coverSize, coverSize);
			wash.addColorStop(0, mixtapeAlpha(colors.inks[0], light ? 0.16 : 0.3));
			wash.addColorStop(0.55, mixtapeAlpha(colors.inks[1], light ? 0.1 : 0.16));
			wash.addColorStop(1, mixtapeAlpha(colors.inks[3], light ? 0.14 : 0.24));
			context.fillStyle = wash;
			context.fillRect(0, 0, coverSize, coverSize);
		} else {
			context.strokeStyle = colors.border;
			context.lineWidth = 4;
			context.strokeRect(2, 2, coverSize - 4, coverSize - 4);
		}
		// Five tracks in the chart colors, one per total, like the spine of a tape.
		year.finale.forEach((_, index) => {
			context.fillStyle = colors.inks[index % colors.inks.length];
			context.fillRect(coverSize * 0.08, coverSize * (0.5 + index * 0.075), coverSize * 0.84, coverSize * 0.035);
		});
		this.drawTitle(context, coverSize, colors, String(year.year));
		context.restore();
		// The artist, then the totals as the track list.
		let y = top + coverSize + 96;
		context.textBaseline = 'alphabetic';
		context.textAlign = 'left';
		context.fillStyle = colors.foreground;
		context.font = `600 52px ${this.context.uiFont}`;
		context.fillText(year.verdict ? localize('unwrapped.mixtape.album.artist', "by {0}", year.verdict.title) : localize('unwrapped.mixtape.album.artistYou', "by you"), pad, y);
		y += 84;
		year.finale.forEach((stat, index) => {
			context.font = `30px ${this.context.codeFont}`;
			context.fillStyle = colors.lineNumber;
			context.fillText(String(index + 1).padStart(2, '0'), pad, y);
			context.font = `34px ${this.context.uiFont}`;
			context.fillStyle = colors.muted;
			context.fillText(stat.label, pad + 72, y);
			context.font = `600 36px ${this.context.codeFont}`;
			context.fillStyle = colors.inks[index % colors.inks.length];
			const width = context.measureText(stat.value).width;
			context.fillText(stat.value, posterWidth - pad - width, y);
			y += 64;
		});
		context.font = `30px ${this.context.uiFont}`;
		context.fillStyle = colors.muted;
		context.fillText(unwrappedShareHashtag, pad, posterHeight - 96);
	}
}
