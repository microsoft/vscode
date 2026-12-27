/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/dictationHeap.css';
import * as dom from '../../../../../base/browser/dom.js';
import { disposableTimeout } from '../../../../../base/common/async.js';
import { Event } from '../../../../../base/common/event.js';
import { DisposableStore, IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { autorun, observableFromEvent } from '../../../../../base/common/observable.js';
import { commonPrefixLength } from '../../../../../base/common/strings.js';
import { ICodeEditor } from '../../../../../editor/browser/editorBrowser.js';
import { EditorOption } from '../../../../../editor/common/config/editorOptions.js';
import { Range } from '../../../../../editor/common/core/range.js';
import { IAccessibilityService } from '../../../../../platform/accessibility/common/accessibility.js';
import { clamp01, easeInOutCubic, hash } from '../attachments/chatImageTextures.js';
import { IChatSpeechToTextService } from './chatSpeechToTextService.js';
import { getDictationMicGlowPhase, shapeDictationMicLevel } from './dictationMicGlow.js';
import { readMicrophoneLevel } from './dictationOnboarding.js';
import { activeDictationEditor, onDidChangeDictationEditor } from './dictationSession.js';

/** When new text becomes readable, in milliseconds after it arrived. */
const LAND = 300;
/** Where the heap starts, right of the timer. */
const LEFT = 56;
/** Size of a symbol of the heap, and of a grain. */
const COLUMN = 4.3;
const ROW = 6.2;
const GRAIN = 1.2;
/** The symbols of the heap, from its surface to its core. */
const SYMBOLS = [`.,:;'-`, '()<>/=+;:', '{}[]#&@$%*=>'];

/**
 * While dictating in `editor`, shows a heap of code symbols in `container`, left of its `buttons`, that rises
 * with the microphone level. Its grains form the transcribed text.
 */
export function setupDictationHeap(container: HTMLElement, buttons: HTMLElement, editor: ICodeEditor, service: IChatSpeechToTextService, accessibilityService: IAccessibilityService): IDisposable {
	const live = observableFromEvent(
		Event.any<unknown>(service.onDidChangeState, service.onDidChangePreparingModel, onDidChangeDictationEditor, accessibilityService.onDidChangeReducedMotion),
		() => activeDictationEditor() === editor && getDictationMicGlowPhase(service.state, service.isPreparingModel) === 'live' && !accessibilityService.isMotionReduced());
	return autorun(reader => {
		if (!live.read(reader)) {
			return;
		}
		const canvas = dom.append(container, dom.$<HTMLCanvasElement>('canvas.dictation-heap', { 'aria-hidden': 'true' }));
		const context = canvas.getContext('2d')!;
		const decorations = editor.createDecorationsCollection();
		container.classList.add('dictation-heap-open');
		canvas.animate({ transform: ['scaleY(0)', 'none'] }, { duration: 300, easing: 'ease-out' });
		reader.store.add(toDisposable(() => {
			decorations.clear();
			container.classList.remove('dictation-heap-open');
			if (accessibilityService.isMotionReduced()) {
				canvas.remove();
			} else {
				canvas.animate({ transform: ['none', 'scaleY(0)'], opacity: [1, 0] }, 200).onfinish = () => canvas.remove();
			}
		}));

		// Offsets in the dictated text: up to where it got grains, and is readable.
		// They can exceed its length, because the transcript can shrink.
		let text = '', start = 0, sent = 0, shown = 0;
		const reveals = reader.store.add(new DisposableStore());
		const positionAt = (offset: number) => editor.getModel()!.getPositionAt(start + Math.min(offset, text.length));
		const decorate = () => decorations.set([
			{ range: Range.fromPositions(positionAt(shown), positionAt(text.length)), options: { description: 'dictation-flying', inlineClassName: 'dictation-flying' } },
		]);
		reader.store.add(editor.onDidChangeModelContent(({ changes: [change], detailedReasons: [reason] }) => {
			if (reason.getType() !== 'chatSpeechToText') {
				return;
			}
			// An update replaces the text of the previous one, unless there is none or the user edited it.
			if (!change.rangeLength) {
				reveals.clear();
				sent = shown = 0;
			}
			// It can replace text that arrived while the heap was closed, and that is readable.
			const reopened = !text && change.rangeLength > 0;
			const readable = text.slice(0, shown);
			text = change.text;
			start = change.rangeOffset;
			// Text that extends the readable text flies. A correction just appears, so that readable text never hides again.
			const same = commonPrefixLength(readable, text), end = text.length;
			shown = reopened || /[\p{L}\p{N}]/u.test(readable.slice(same)) ? end : same;
			decorate();
			// Timers rather than frames, so text cannot stay hidden in a window that stopped painting.
			disposableTimeout(() => { shown = Math.max(shown, end); decorate(); }, LAND, reveals);
			editor.revealPosition(positionAt(end));
		}));

		const waveform = new Uint8Array(256), started = performance.now();
		let last = started, level = 0;
		let grains: { x: number; y: number; toX: number; toY: number; start: number; land: number }[] = [];
		reader.store.add(dom.animate(dom.getWindow(container), () => {
			const window = dom.getWindow(container), style = window.getComputedStyle(canvas), scale = window.devicePixelRatio;
			const now = performance.now(), target = shapeDictationMicLevel(readMicrophoneLevel(service.analyserNode, waveform));
			level += (target - level) * (1 - Math.exp((last - now) / (target > level ? 90 : 240)));
			last = now;

			const width = buttons.offsetLeft - LEFT, height = canvas.clientHeight;
			const pixelWidth = Math.round(canvas.clientWidth * scale), pixelHeight = Math.round(height * scale);
			if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
				canvas.width = pixelWidth;
				canvas.height = pixelHeight;
			}
			context.resetTransform();
			context.clearRect(0, 0, pixelWidth, pixelHeight);
			context.scale(scale, scale);
			context.fillStyle = style.color;

			// A bell curve with a slow ripple, never lower than one row.
			const heightAt = (x: number) => {
				const offset = (x / width - .5) * 5.2;
				const ripple = 1 + .12 * Math.sin(now / 260 + offset * 3) + .1 * Math.sin(now / 410 - offset * 5);
				return Math.max(5, Math.min(34, width / 3) * Math.exp(-offset * offset * .62) * (.36 + .64 * level) * ripple);
			};
			context.font = '600 6.6px monospace';
			const columns = width < 40 ? 0 : Math.floor(width / COLUMN);
			for (let column = 0; column < columns; column++) {
				const rows = heightAt(column * COLUMN) / ROW;
				for (let row = 0; row < rows; row++) {
					const depth = clamp01((rows - row) / 3);
					const random = hash(column, row, Math.floor(now / 190 + hash(row, column) * 7));
					const symbols = SYMBOLS[Math.min(2, Math.floor(depth * 3))];
					// The top symbol of a column fades with the height, so that rows do not pop in and out.
					context.globalAlpha = clamp01(rows - row) * (.34 + .64 * depth) * (.65 + .35 * random);
					context.fillText(symbols[Math.floor(random * symbols.length)], LEFT + column * COLUMN, height - 3 - row * ROW);
				}
			}

			// The pixels of the text that arrived since the last frame become grains. The editor rendered before this, so positions are current.
			let offset = Math.max(sent, shown, text.length - 80);
			sent = text.length;
			const box = canvas.getBoundingClientRect(), editorBox = editor.getDomNode()?.getBoundingClientRect();
			if (offset < text.length && editorBox?.width && editorBox.height) {
				const font = editor.getOption(EditorOption.fontInfo);
				const raster = new OffscreenCanvas(editorBox.width / GRAIN, editorBox.height / GRAIN).getContext('2d', { willReadFrequently: true })!;
				raster.scale(1 / GRAIN, 1 / GRAIN);
				raster.font = `${font.fontWeight} ${font.fontSize}px ${font.getMassagedFontFamily()}`;
				const { fontBoundingBoxAscent, fontBoundingBoxDescent } = raster.measureText('x');
				for (const char of text.slice(offset)) {
					const position = editor.getScrolledVisiblePosition(positionAt(offset));
					offset += char.length;
					if (position) {
						raster.fillText(char, position.left, position.top + (position.height + fontBoundingBoxAscent - fontBoundingBoxDescent) / 2);
					}
				}
				const { data, width: rasterWidth } = raster.getImageData(0, 0, raster.canvas.width, raster.canvas.height);
				for (let pixel = 0; pixel < data.length / 4; pixel++) {
					if (data[pixel * 4 + 3] > 100) {
						const x = width * (Math.random() + Math.random() + 1) / 4;
						grains.push({
							x: LEFT + x,
							// From anywhere inside the heap: grains that start on its surface would draw its outline.
							y: height - heightAt(x) * Math.random(),
							toX: editorBox.left - box.left + pixel % rasterWidth * GRAIN,
							// From the bottom, which stays in place while the canvas opens.
							toY: height + editorBox.top - box.bottom + Math.floor(pixel / rasterWidth) * GRAIN,
							start: now + Math.random() * 80,
							land: now + LAND,
						});
					}
				}
			}
			grains = grains.filter(grain => now < grain.land + 120);
			for (const { x, y, toX, toY, start, land } of grains) {
				const progress = easeInOutCubic((now - start) / (land - start));
				// Grains brighten as they leave the heap, and fade once they landed.
				context.globalAlpha = clamp01(progress * 4) * (1 - clamp01((now - land) / 120));
				context.fillRect(x + (toX - x) * progress, y + (toY - y) * progress - Math.sin(Math.PI * progress) * 10, GRAIN, GRAIN);
			}

			context.globalAlpha = .6;
			context.font = `11px ${style.fontFamily}`;
			context.fillText(`\u25cf ${new Date(now - started).toISOString().slice(14, 19).replace(/^0/, '')}`, 12, height - 12);
		}));
	});
}
