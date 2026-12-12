/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../../base/common/buffer.js';
import * as DOM from '../../../../base/browser/dom.js';
import { Schemas } from '../../../../base/common/network.js';
import { joinPath } from '../../../../base/common/resources.js';
import { localize } from '../../../../nls.js';
import { IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { Color } from '../../../../base/common/color.js';
import { chartsBlue, chartsGreen, chartsOrange, chartsPurple, chartsRed, chartsYellow, descriptionForeground, editorBackground, foreground } from '../../../../platform/theme/common/colorRegistry.js';
import { isHighContrast } from '../../../../platform/theme/common/theme.js';
import { IUnwrappedDashboard, IUnwrappedDashboardTile, IUnwrappedShareCard, IUnwrappedShareRankingItem, unwrappedShareHashtag } from './unwrappedPresentation.js';

const fontFamily = '"Segoe WPC", "Segoe UI", system-ui, -apple-system, sans-serif';

/** Shareable image formats, sized for common social surfaces. */
export type UnwrappedExportFormat = 'dashboard' | 'story' | 'square' | 'wide';

export interface IUnwrappedExportFormat {
	readonly id: UnwrappedExportFormat;
	readonly label: string;
	readonly description: string;
}

export function unwrappedExportFormats(): readonly IUnwrappedExportFormat[] {
	return [
		{ id: 'dashboard', label: localize('unwrapped.format.dashboard', "Dashboard"), description: localize('unwrapped.format.dashboard.description', "Every stat on one wide dashboard") },
		{ id: 'story', label: localize('unwrapped.format.story', "Story"), description: localize('unwrapped.format.story.description', "1080 × 1920 for stories and reels") },
		{ id: 'square', label: localize('unwrapped.format.square', "Square"), description: localize('unwrapped.format.square.description', "1080 × 1080 for feed posts") },
		{ id: 'wide', label: localize('unwrapped.format.wide', "Wide"), description: localize('unwrapped.format.wide.description', "1200 × 630 for link cards and banners") },
	];
}

/** A layout format, or a single-stat card identified by its {@link IUnwrappedShareCard.id}. */
export type UnwrappedExportTarget = UnwrappedExportFormat | `card-${string}` | `landscape-card-${string}`;

export function unwrappedExportFileName(year: number, target: UnwrappedExportTarget): string {
	return target === 'dashboard' ? `VS-Code-Unwrapped-${year}.png` : `VS-Code-Unwrapped-${year}-${target}.png`;
}

/** Shared drawing primitives for one render pass. */
class UnwrappedCanvasPainter {
	readonly background: Color;
	readonly text: Color;
	readonly muted: Color;
	readonly palette: readonly Color[];

	constructor(
		readonly context: CanvasRenderingContext2D,
		readonly highContrast: boolean,
		color: (id: string, fallback: Color) => Color,
	) {
		this.background = color(editorBackground, Color.black);
		this.text = color(foreground, Color.white);
		this.muted = color(descriptionForeground, this.text.transparent(0.7));
		this.palette = highContrast
			? [this.text, this.text, this.text, this.text, this.text, this.text]
			: [chartsBlue, chartsPurple, chartsGreen, chartsOrange, chartsRed, chartsYellow].map(id => color(id, this.text));
	}

	font(weight: number, size: number): string {
		return `${weight} ${size}px ${fontFamily}`;
	}

	backdrop(width: number, height: number, glows: readonly [number, number, number, number][]): void {
		const context = this.context;
		context.fillStyle = this.background.toString();
		context.fillRect(0, 0, width, height);
		if (this.highContrast) {
			return;
		}
		for (const [x, y, radius, tint] of glows) {
			const gradient = context.createRadialGradient(x, y, 0, x, y, radius);
			const glowColor = this.palette[tint];
			gradient.addColorStop(0, glowColor.transparent(0.28).toString());
			gradient.addColorStop(1, glowColor.transparent(0).toString());
			context.fillStyle = gradient;
			context.fillRect(0, 0, width, height);
		}
	}

	titleGradient(x: number, w: number): string | CanvasGradient {
		if (this.highContrast) {
			return this.text.toString();
		}
		const gradient = this.context.createLinearGradient(x, 0, x + w, 0);
		gradient.addColorStop(0, this.palette[0].toString());
		gradient.addColorStop(0.5, this.palette[1].toString());
		gradient.addColorStop(1, this.palette[3].toString());
		return gradient;
	}

	/** Draws the small title above a large gradient year and returns the year's baseline. */
	header(dashboard: IUnwrappedDashboard, x: number, top: number, maxWidth: number, yearSize: number): number {
		const context = this.context;
		context.textBaseline = 'alphabetic';
		context.fillStyle = this.muted.toString();
		context.font = this.font(600, 24);
		context.fillText(dashboard.title.toLocaleUpperCase(), x, top + 22, maxWidth);
		context.font = this.font(800, yearSize);
		const yearText = String(dashboard.year);
		context.fillStyle = this.titleGradient(x, context.measureText(yearText).width);
		const baseline = top + 22 + yearSize * 1.0;
		context.fillText(yearText, x, baseline, maxWidth);
		return baseline;
	}

	panel(x: number, y: number, w: number, h: number, tint: Color): void {
		const context = this.context;
		context.beginPath();
		context.roundRect(x, y, w, h, 24);
		context.fillStyle = this.highContrast ? this.background.toString() : this.text.transparent(0.06).toString();
		context.fill();
		context.lineWidth = this.highContrast ? 2 : 1.5;
		context.strokeStyle = this.highContrast ? this.text.toString() : tint.transparent(0.45).toString();
		context.stroke();
		if (!this.highContrast) {
			const sheen = context.createLinearGradient(x, y, x + w, y + h);
			sheen.addColorStop(0, tint.transparent(0.22).toString());
			sheen.addColorStop(0.6, tint.transparent(0).toString());
			context.fillStyle = sheen;
			context.fill();
		}
	}

	tile(item: IUnwrappedDashboardTile, x: number, y: number, w: number, h: number, tint: Color, valueSize: number): void {
		const context = this.context;
		this.panel(x, y, w, h, tint);
		context.fillStyle = tint.toString();
		context.beginPath();
		context.roundRect(x + 32, y + 30, 40, 8, 4);
		context.fill();
		context.fillStyle = this.muted.toString();
		// Shrink long labels so they wrap to at most three lines and leave room for the value.
		const labelSpace = Math.max(24, h - 34 - 52 - Math.min(valueSize, 40) - 12);
		let labelSize = 22;
		let labelLines: string[] = [];
		for (; labelSize >= 14; labelSize -= 2) {
			context.font = this.font(600, labelSize);
			labelLines = wrapUnwrappedText(item.label.toLocaleUpperCase(), value => context.measureText(value).width, w - 64);
			if (labelLines.length <= 3 && labelLines.length * labelSize * 1.1 <= labelSpace) {
				break;
			}
		}
		labelSize = Math.max(14, labelSize);
		const maxLines = Math.max(1, Math.min(3, Math.floor(labelSpace / (labelSize * 1.1))));
		if (labelLines.length > maxLines) {
			labelLines = labelLines.slice(0, maxLines);
			labelLines[maxLines - 1] = `${labelLines[maxLines - 1]}…`;
		}
		const lineHeight = labelSize * 1.1;
		context.font = this.font(600, labelSize);
		for (const [index, line] of labelLines.entries()) {
			context.fillText(line, x + 32, y + 52 + (index + 1) * lineHeight, w - 64);
		}
		context.font = this.font(800, valueSize);
		const valueSpace = h - 34 - (52 + labelLines.length * lineHeight) - 12;
		const valueAscent = context.measureText(item.value).actualBoundingBoxAscent;
		if (valueAscent > valueSpace) {
			context.font = this.font(800, Math.floor(valueSize * valueSpace / valueAscent));
		}
		context.fillStyle = this.highContrast ? this.text.toString() : tint.toString();
		context.fillText(item.value, x + 32, y + h - 34, w - 64);
	}

	/** Lays out tiles in rows; a partial last row stretches its tiles so the grid has no empty slots. */
	grid(tiles: readonly IUnwrappedDashboardTile[], x: number, y: number, w: number, columns: number, tileHeight: number, gap: number, valueSize: number, tintOffset: number): number {
		const rows = Math.ceil(tiles.length / columns);
		for (const [index, item] of tiles.entries()) {
			const column = index % columns;
			const row = Math.floor(index / columns);
			const inRow = Math.min(columns, tiles.length - row * columns);
			const tileWidth = (w - gap * (inRow - 1)) / inRow;
			this.tile(item, x + column * (tileWidth + gap), y + row * (tileHeight + gap), tileWidth, tileHeight, this.palette[(index + tintOffset) % this.palette.length], valueSize);
		}
		return rows ? y + rows * (tileHeight + gap) - gap : y;
	}

	hourChart(dashboard: Pick<IUnwrappedDashboard, 'hours' | 'hoursLabel'>, x: number, y: number, w: number, h: number): void {
		if (!dashboard.hours.some(count => count > 0)) {
			return;
		}
		const context = this.context;
		const palette = this.palette;
		this.panel(x, y, w, h, palette[3]);
		context.fillStyle = this.muted.toString();
		context.font = this.font(600, 22);
		context.fillText(dashboard.hoursLabel.toLocaleUpperCase(), x + 32, y + 50, w - 64);
		const max = Math.max(1, ...dashboard.hours);
		const chartLeft = x + 32;
		const chartWidth = w - 64;
		const barGap = chartWidth > 1000 ? 8 : 6;
		const barWidth = (chartWidth - barGap * 23) / 24;
		const baseline = y + h - 52;
		const barSpace = baseline - (y + 76);
		for (const [hour, count] of dashboard.hours.entries()) {
			const barHeight = Math.max(4, count / max * barSpace);
			const barX = chartLeft + hour * (barWidth + barGap);
			const fill = context.createLinearGradient(0, baseline - barHeight, 0, baseline);
			if (this.highContrast) {
				fill.addColorStop(0, this.text.toString());
				fill.addColorStop(1, this.text.toString());
			} else if (count === max) {
				fill.addColorStop(0, palette[5].toString());
				fill.addColorStop(1, palette[3].toString());
			} else {
				fill.addColorStop(0, palette[3].transparent(0.85).toString());
				fill.addColorStop(1, palette[3].transparent(0.25).toString());
			}
			context.fillStyle = fill;
			context.beginPath();
			context.roundRect(barX, baseline - barHeight, barWidth, barHeight, [6, 6, 0, 0]);
			context.fill();
			if (hour % 6 === 0 || hour === 23) {
				context.fillStyle = this.muted.toString();
				context.font = this.font(400, 18);
				context.fillText(String(hour).padStart(2, '0'), barX, baseline + 30);
			}
		}
	}

	/** Height a {@link list} panel needs for the given number of rows. */
	static listHeight(rows: number): number {
		return rows ? 72 + rows * 44 : 0;
	}

	/** A titled panel of rows with proportional bars, mirroring a chapter's ranking or split. */
	list(title: string, items: readonly IUnwrappedShareRankingItem[], x: number, y: number, w: number, h: number, tint: Color, numbered: boolean): void {
		if (!items.length) {
			return;
		}
		const context = this.context;
		this.panel(x, y, w, h, tint);
		context.fillStyle = this.muted.toString();
		context.font = this.font(600, 22);
		context.fillText(title.toLocaleUpperCase(), x + 32, y + 46, w - 64);
		const rowHeight = Math.min(44, (h - 72) / items.length);
		const max = Math.max(1, ...items.map(item => item.amount));
		const left = x + 32;
		const inner = w - 64;
		for (const [index, item] of items.entries()) {
			const top = y + 64 + index * rowHeight;
			const barHeight = rowHeight - 8;
			context.fillStyle = this.highContrast ? this.text.transparent(0.25).toString() : this.palette[(index + 3) % this.palette.length].transparent(0.35).toString();
			context.beginPath();
			context.roundRect(left, top, Math.max(6, item.amount / max * inner), barHeight, 8);
			context.fill();
			const baseline = top + barHeight / 2 + 8;
			context.fillStyle = this.text.toString();
			context.font = this.font(600, 22);
			const valueWidth = context.measureText(item.value).width;
			context.textAlign = 'right';
			context.fillText(item.value, left + inner - 12, baseline);
			context.textAlign = 'left';
			context.fillText(numbered ? `${index + 1}  ${item.name}` : item.name, left + 12, baseline, Math.max(40, inner - valueWidth - 48));
		}
	}

	/** Draws the footer label and share hashtag on the same baseline. */
	footer(label: string, padding: number, width: number, baseline: number): void {
		const context = this.context;
		const inner = width - padding * 2;
		context.fillStyle = this.muted.toString();
		context.font = this.font(400, 20);
		context.fillText(label, padding, baseline, inner * 0.62);
		this.hashtag(width - padding, baseline);
	}

	hashtag(right: number, baseline: number): void {
		const context = this.context;
		context.textAlign = 'right';
		context.font = this.font(700, 28);
		context.fillStyle = this.text.toString();
		context.fillText(unwrappedShareHashtag, right, baseline);
		context.textAlign = 'left';
	}
}

/** A loaded pet sprite sheet; the card draws its first frame. */
export interface IUnwrappedBlobbySprite {
	readonly image: CanvasImageSource;
	readonly frameWidth: number;
	readonly frameHeight: number;
}

/** Canvas output contains only the privacy-filtered dashboard, never a screenshot of the workbench. */
export class UnwrappedImageExport {
	private blobbySprite: IUnwrappedBlobbySprite | undefined;

	constructor(
		@IFileDialogService private readonly fileDialogService: IFileDialogService,
		@IFileService private readonly fileService: IFileService,
		@IThemeService private readonly themeService: IThemeService,
	) { }

	/** Supplies a loaded pet frame for the Blobby card; rendering stays synchronous, so callers re-render once it loads. */
	setBlobbySprite(sprite: IUnwrappedBlobbySprite | undefined): void {
		this.blobbySprite = sprite;
	}

	render(canvas: HTMLCanvasElement, dashboard: IUnwrappedDashboard, format: UnwrappedExportTarget = 'dashboard'): void {
		const context = canvas.getContext('2d');
		if (!context) {
			throw new Error(localize('unwrapped.export.noCanvas', "This environment cannot create an image preview."));
		}
		const theme = this.themeService.getColorTheme();
		const painter = new UnwrappedCanvasPainter(context, isHighContrast(theme.type), (id, fallback) => theme.getColor(id) ?? fallback);
		const landscape = format.startsWith('landscape-card-');
		if (landscape || format.startsWith('card-')) {
			const index = dashboard.cards.findIndex(card => `${landscape ? 'landscape-card' : 'card'}-${card.id}` === format);
			if (index >= 0) {
				return this.renderCard(canvas, painter, dashboard, dashboard.cards[index], index, landscape);
			}
		}
		switch (format) {
			case 'story': return this.renderStory(canvas, painter, dashboard);
			case 'square': return this.renderSquare(canvas, painter, dashboard);
			case 'wide': return this.renderWide(canvas, painter, dashboard);
			default: return this.renderDashboard(canvas, painter, dashboard);
		}
	}

	private renderDashboard(canvas: HTMLCanvasElement, painter: UnwrappedCanvasPainter, dashboard: IUnwrappedDashboard): void {
		const width = 1600;
		const padding = 72;
		const gap = 24;
		const inner = width - padding * 2;
		const columns = 4;
		const heroHeight = 230;
		const tileHeight = 196;
		const chartHeight = 230;
		const rows = Math.ceil(dashboard.tiles.length / columns);
		const heroTop = 268;
		const tilesTop = heroTop + heroHeight + gap;
		const chartTop = tilesTop + rows * (tileHeight + gap);
		const height = chartTop + chartHeight + 120;
		canvas.width = width;
		canvas.height = height;
		painter.backdrop(width, height, [[width - 120, 40, 700, 1], [160, height - 60, 640, 0], [width * 0.55, height * 0.55, 520, 3]]);
		painter.header(dashboard, padding, padding, inner, 120);
		painter.grid(dashboard.hero, padding, heroTop, inner, dashboard.hero.length, heroHeight, gap, 112, 0);
		painter.grid(dashboard.tiles, padding, tilesTop, inner, columns, tileHeight, gap, 72, 2);
		painter.hourChart(dashboard, padding, chartTop, inner, chartHeight);
		painter.footer(dashboard.footer, padding, width, height - 56);
	}

	/** Vertical 9:16: one giant year, both headline stats stacked, a stat grid and the activity chart. */
	private renderStory(canvas: HTMLCanvasElement, painter: UnwrappedCanvasPainter, dashboard: IUnwrappedDashboard): void {
		const width = 1080;
		const height = 1920;
		const padding = 72;
		const gap = 24;
		const inner = width - padding * 2;
		canvas.width = width;
		canvas.height = height;
		painter.backdrop(width, height, [[width, 0, 900, 1], [0, height * 0.45, 800, 0], [width, height, 900, 3]]);
		painter.header(dashboard, padding, padding + 8, inner, 200);
		const heroTop = 348;
		const heroBottom = painter.grid(dashboard.hero, padding, heroTop, inner, 1, 260, gap, 140, 0);
		const tilesBottom = painter.grid(dashboard.tiles.slice(0, 6), padding, heroBottom + gap, inner, 2, 180, gap, 60, 2);
		painter.hourChart(dashboard, padding, tilesBottom + gap, inner, Math.min(250, height - 150 - tilesBottom - gap));
		painter.footer(dashboard.footer, padding, width, height - 64);
	}

	/** 1:1 feed post: year, two headline stats and four supporting stats. */
	private renderSquare(canvas: HTMLCanvasElement, painter: UnwrappedCanvasPainter, dashboard: IUnwrappedDashboard): void {
		const width = 1080;
		const height = 1080;
		const padding = 64;
		const gap = 24;
		const inner = width - padding * 2;
		canvas.width = width;
		canvas.height = height;
		painter.backdrop(width, height, [[width, 0, 760, 1], [0, height, 760, 0], [width * 0.6, height * 0.6, 480, 3]]);
		painter.header(dashboard, padding, padding, inner, 140);
		const heroBottom = painter.grid(dashboard.hero, padding, 296, inner, dashboard.hero.length, 240, gap, 96, 0);
		painter.grid(dashboard.tiles.slice(0, 4), padding, heroBottom + gap, inner, 2, 190, gap, 60, 2);
		painter.hashtag(width - padding, height - 40);
	}

	/** 1.91:1 link card: title and year on the left, headline and two supporting stats on the right. */
	private renderWide(canvas: HTMLCanvasElement, painter: UnwrappedCanvasPainter, dashboard: IUnwrappedDashboard): void {
		const width = 1200;
		const height = 630;
		const padding = 56;
		const gap = 20;
		canvas.width = width;
		canvas.height = height;
		painter.backdrop(width, height, [[0, 0, 640, 1], [width, height, 640, 0], [width * 0.5, height, 420, 3]]);
		const left = 400;
		painter.header(dashboard, padding, padding + 40, left - padding, 150);
		painter.hashtag(left, height - padding);
		const x = left + 40;
		const w = width - padding - x;
		const heroBottom = painter.grid(dashboard.hero, x, padding, w, dashboard.hero.length, 250, gap, 80, 0);
		painter.grid(dashboard.tiles.slice(0, 2), x, heroBottom + gap, w, 2, height - padding * 2 - 250 - gap, gap, 52, 2);
	}

	/** Mirrors a chapter page: chapter name, headline, big value and caption, then the chapter's facts and chart. */
	private renderCard(canvas: HTMLCanvasElement, painter: UnwrappedCanvasPainter, dashboard: IUnwrappedDashboard, card: IUnwrappedShareCard, index: number, landscape: boolean): void {
		const width = landscape ? 1200 : 1080;
		const height = landscape ? 800 : 1350;
		const padding = landscape ? 48 : 56;
		const gap = 20;
		const context = painter.context;
		canvas.width = width;
		canvas.height = height;
		painter.backdrop(width, height, [[width, 0, 900, index % 6], [0, height, 900, (index + 1) % 6], [width * 0.5, height * 0.5, 520, (index + 3) % 6]]);
		context.textBaseline = 'alphabetic';
		const bottom = height - padding - 48;
		const textWidth = landscape ? 540 : width - padding * 2;
		const panelX = landscape ? padding + textWidth + 40 : padding;
		const panelWidth = width - padding - panelX;
		const factRows = Math.ceil(card.facts.length / 2);
		const chartHeight = card.hours ? (landscape ? 230 : 250) : 0;
		const sprite = card.id === 'blobby' ? this.blobbySprite : undefined;
		const spriteHeight = sprite ? (landscape ? 210 : 240) : 0;
		const listItems = card.ranking?.length ? card.ranking : card.split ?? [];
		const listTitle = card.ranking?.length ? localize('unwrapped.export.ranking', "Top {0}", card.ranking.length) : localize('unwrapped.export.split', "Breakdown");
		const listHeight = UnwrappedCanvasPainter.listHeight(listItems.length);
		const titleSize = landscape ? 68 : 88;
		context.font = painter.font(800, titleSize);
		const titleLines = wrapUnwrappedText(card.title, text => context.measureText(text).width, textWidth).slice(0, 2);
		const captionSize = landscape ? 32 : 40;
		context.font = painter.font(500, captionSize);
		const captionLines = wrapUnwrappedText(card.caption, text => context.measureText(text).width, textWidth).slice(0, landscape ? 4 : 3);
		const valueTop = padding + 26 + titleSize * 1.25 + titleLines.length * titleSize * 1.1 - titleSize * 0.6 + 16;
		let minimumPanelsTop = padding;
		if (!landscape) {
			context.font = painter.font(900, 48);
			const measured = context.measureText(card.value);
			const minimumValueSize = measured.width > textWidth ? Math.max(1, Math.floor(48 * textWidth / measured.width)) : 48;
			context.font = painter.font(900, minimumValueSize);
			const valueMetrics = context.measureText(card.value);
			context.font = painter.font(500, captionSize);
			const captionDescent = Math.max(0, ...captionLines.map(line => context.measureText(line).actualBoundingBoxDescent));
			minimumPanelsTop = valueTop + valueMetrics.actualBoundingBoxAscent + valueMetrics.actualBoundingBoxDescent
				+ captionSize * 1.4 + (captionLines.length - 1) * captionSize * 1.3 + captionDescent + 32;
		}

		// Supporting panels: the right column in landscape, the lower half in portrait.
		let panelsTop: number;
		if (landscape) {
			panelsTop = padding;
			if (sprite) {
				this.drawBlobby(painter, sprite, panelX, panelsTop, panelWidth, spriteHeight);
			}
			const listTop = panelsTop + (chartHeight ? chartHeight + gap : 0) + (sprite ? spriteHeight + gap : 0);
			if (chartHeight) {
				painter.hourChart(card.hours ?? dashboard, panelX, panelsTop, panelWidth, chartHeight);
			}
			painter.list(listTitle, listItems, panelX, listTop, panelWidth, listHeight, painter.palette[(index + 1) % painter.palette.length], !!card.ranking?.length);
			const factsTop = listTop + (listHeight ? listHeight + gap : 0);
			if (factRows) {
				painter.grid(card.facts, panelX, factsTop, panelWidth, 2, (bottom - factsTop - gap * (factRows - 1)) / factRows, gap, sprite ? 52 : (listHeight ? 48 : 64), index + 2);
			}
		} else {
			const otherPanelsHeight = listHeight + (factRows && listHeight ? gap : 0)
				+ (chartHeight ? chartHeight + ((factRows || listHeight) ? gap : 0) : 0)
				+ (sprite ? spriteHeight + gap : 0);
			const factHeight = factRows ? Math.min(210, (bottom - minimumPanelsTop - otherPanelsHeight - (factRows - 1) * gap) / factRows) : 0;
			const factsHeight = factRows ? factRows * factHeight + (factRows - 1) * gap : 0;
			const listTop = bottom - factsHeight - (factRows && listHeight ? gap : 0) - listHeight;
			painter.list(listTitle, listItems, panelX, listTop, panelWidth, listHeight, painter.palette[(index + 1) % painter.palette.length], !!card.ranking?.length);
			panelsTop = listTop - (chartHeight ? chartHeight + ((factRows || listHeight) ? gap : 0) : 0);
			if (chartHeight) {
				painter.hourChart(card.hours ?? dashboard, panelX, panelsTop, panelWidth, chartHeight);
			}
			if (factRows) {
				painter.grid(card.facts, panelX, bottom - factsHeight, panelWidth, 2, factHeight, gap, listHeight ? 60 : 72, index + 2);
			}
			if (sprite) {
				panelsTop -= spriteHeight + gap;
				this.drawBlobby(painter, sprite, panelX, panelsTop, panelWidth, spriteHeight);
			}
		}

		context.fillStyle = painter.muted.toString();
		context.font = painter.font(600, 26);
		context.fillText(`${card.label} · ${dashboard.year}`.toLocaleUpperCase(), padding, padding + 26, textWidth);

		context.fillStyle = painter.text.toString();
		context.font = painter.font(800, titleSize);
		let y = padding + 26 + titleSize * 1.25;
		for (const line of titleLines) {
			context.fillText(line, padding, y, textWidth);
			y += titleSize * 1.1;
		}

		context.font = painter.font(500, captionSize);
		const textBottom = landscape ? bottom : panelsTop - 32;
		const valueSpace = textBottom - captionSize * (0.6 + captionLines.length * 1.3) - valueTop;
		let valueSize = Math.max(48, Math.min(landscape ? 300 : 360, valueSpace / 0.85));
		context.font = painter.font(900, valueSize);
		const measured = context.measureText(card.value).width;
		if (measured > textWidth) {
			valueSize = Math.floor(valueSize * textWidth / measured);
			context.font = painter.font(900, valueSize);
		}
		const metrics = context.measureText(card.value);
		y = valueTop + metrics.actualBoundingBoxAscent;
		if (painter.highContrast) {
			context.fillStyle = painter.text.toString();
		} else {
			const gradient = context.createLinearGradient(padding, 0, padding + Math.min(textWidth, metrics.width), 0);
			gradient.addColorStop(0, painter.palette[index % painter.palette.length].toString());
			gradient.addColorStop(1, painter.palette[(index + 1) % painter.palette.length].toString());
			context.fillStyle = gradient;
		}
		context.fillText(card.value, padding, y, textWidth);

		context.fillStyle = painter.text.transparent(0.85).toString();
		context.font = painter.font(500, captionSize);
		y += metrics.actualBoundingBoxDescent + captionSize * 1.4;
		for (const line of captionLines) {
			context.fillText(line, padding, y, textWidth);
			y += captionSize * 1.3;
		}
		painter.footer(dashboard.title, padding, width, height - padding + 16);
	}

	/** Centers a crisp, integer-scaled pet frame on a soft floor shadow within the given box. */
	private drawBlobby(painter: UnwrappedCanvasPainter, sprite: IUnwrappedBlobbySprite, x: number, y: number, width: number, height: number): void {
		const context = painter.context;
		const floor = height * 0.12;
		const scale = Math.max(1, Math.floor(Math.min(width / sprite.frameWidth, (height - floor) / sprite.frameHeight)));
		const drawWidth = sprite.frameWidth * scale;
		const drawHeight = sprite.frameHeight * scale;
		const left = x + (width - drawWidth) / 2;
		const top = y + height - floor - drawHeight;
		context.save();
		if (!painter.highContrast) {
			const glow = context.createRadialGradient(x + width / 2, y + height / 2, 0, x + width / 2, y + height / 2, Math.min(width, height) / 2);
			glow.addColorStop(0, painter.palette[0].transparent(0.35).toString());
			glow.addColorStop(1, painter.palette[0].transparent(0).toString());
			context.fillStyle = glow;
			context.fillRect(x, y, width, height);
		}
		context.fillStyle = painter.text.transparent(0.18).toString();
		context.beginPath();
		context.ellipse(x + width / 2, y + height - floor * 0.9, drawWidth * 0.32, floor * 0.3, 0, 0, Math.PI * 2);
		context.fill();
		context.imageSmoothingEnabled = false;
		context.drawImage(sprite.image, 0, 0, sprite.frameWidth, sprite.frameHeight, left, top, drawWidth, drawHeight);
		context.restore();
	}

	async encode(canvas: HTMLCanvasElement): Promise<Uint8Array> {
		const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(value => value ? resolve(value) : reject(new Error(localize('unwrapped.export.encodeFailed', "The summary image could not be encoded."))), 'image/png'));
		return new Uint8Array(await blob.arrayBuffer());
	}

	async save(canvas: HTMLCanvasElement, fileName: string): Promise<void> {
		const data = await this.encode(canvas);
		const destination = await this.fileDialogService.showSaveDialog({
			title: localize('unwrapped.export.dialog', "Save VS Code Unwrapped Image"),
			defaultUri: joinPath(await this.fileDialogService.defaultFilePath(), fileName),
			filters: [{ name: 'PNG', extensions: ['png'] }],
			availableFileSystems: [Schemas.file],
		});
		if (destination) {
			await this.fileService.writeFile(destination, VSBuffer.wrap(data));
		}
	}

	/** Renders every target into a chosen folder; returns how many images were written, or 0 when cancelled. */
	async saveAll(owner: HTMLElement, dashboard: IUnwrappedDashboard, targets: readonly UnwrappedExportTarget[]): Promise<number> {
		const folders = await this.fileDialogService.showOpenDialog({
			title: localize('unwrapped.export.saveAllDialog', "Choose a Folder for VS Code Unwrapped Images"),
			defaultUri: await this.fileDialogService.defaultFilePath(),
			canSelectFiles: false,
			canSelectFolders: true,
			canSelectMany: false,
			openLabel: localize('unwrapped.export.saveAllLabel', "Save Here"),
			availableFileSystems: [Schemas.file],
		});
		const folder = folders?.[0];
		if (!folder) {
			return 0;
		}
		const canvas = DOM.$<HTMLCanvasElement>('canvas');
		for (const target of targets) {
			this.render(canvas, dashboard, target);
			await this.fileService.writeFile(joinPath(folder, unwrappedExportFileName(dashboard.year, target)), VSBuffer.wrap(await this.encode(canvas)));
		}
		return targets.length;
	}
}

/** Splits even unbroken localized text so every exported line fits the canvas. */
export function wrapUnwrappedText(text: string, measure: (text: string) => number, maxWidth: number): string[] {
	const lines: string[] = [];
	let line = '';
	for (const character of text) {
		if (line && measure(line + character) > maxWidth) {
			if (character === ' ') {
				lines.push(line.trimEnd());
				line = '';
				continue;
			}
			const boundary = line.lastIndexOf(' ');
			if (boundary > 0) {
				lines.push(line.slice(0, boundary).trimEnd());
				line = line.slice(boundary + 1);
			} else {
				lines.push(line.trimEnd());
				line = '';
			}
		}
		line += character;
	}
	if (line) {
		lines.push(line.trimEnd());
	}
	return lines;
}
