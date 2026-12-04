/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../../../../base/browser/keyboardEvent.js';
import { Button } from '../../../../../../../base/browser/ui/button/button.js';
import { Codicon } from '../../../../../../../base/common/codicons.js';
import { Emitter } from '../../../../../../../base/common/event.js';
import { KeyCode, KeyMod } from '../../../../../../../base/common/keyCodes.js';
import { Disposable } from '../../../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../../../base/common/themables.js';
import { localize } from '../../../../../../../nls.js';
import { IHoverService } from '../../../../../../../platform/hover/browser/hover.js';
import { defaultButtonStyles } from '../../../../../../../platform/theme/browser/defaultStyles.js';
import { IWorkPresentationAnnotationSource } from './chatWorkPresentationMedia.js';

type AnnotationTool = 'pen' | 'arrow' | 'box';

interface IPoint {
	readonly x: number;
	readonly y: number;
}

type AnnotationShape =
	| { readonly tool: 'pen'; readonly color: string; readonly points: IPoint[] }
	| { readonly tool: 'arrow' | 'box'; readonly color: string; readonly from: IPoint; to: IPoint };

export interface IWorkPresentationAnnotation {
	readonly label: string;
	readonly png: Uint8Array;
	readonly note: string;
}

const colors: readonly { readonly token: string; readonly fallback: string; readonly label: string }[] = [
	{ token: '--vscode-charts-red', fallback: '#f14c4c', label: localize('chat.workPresentation.color.red', "Red") },
	{ token: '--vscode-charts-yellow', fallback: '#cca700', label: localize('chat.workPresentation.color.yellow', "Yellow") },
	{ token: '--vscode-charts-green', fallback: '#89d185', label: localize('chat.workPresentation.color.green', "Green") },
	{ token: '--vscode-charts-blue', fallback: '#3794ff', label: localize('chat.workPresentation.color.blue', "Blue") },
];

/**
 * A modal surface for drawing on a still image of a visual: a screenshot, or the current frame of a
 * recording. The result is attached to the chat input as an image together with an optional note, so
 * the user can point at what should change instead of describing it.
 */
export class WorkPresentationAnnotator extends Disposable {

	private readonly _onDidSubmit = this._register(new Emitter<IWorkPresentationAnnotation>());
	readonly onDidSubmit = this._onDidSubmit.event;

	private readonly _onDidClose = this._register(new Emitter<void>());
	readonly onDidClose = this._onDidClose.event;

	private readonly overlay: HTMLElement;
	private readonly dialog: HTMLElement;
	private readonly canvas: HTMLCanvasElement;
	private readonly note: HTMLTextAreaElement;
	private readonly shapes: AnnotationShape[] = [];
	private readonly toolButtons = new Map<AnnotationTool, HTMLButtonElement>();
	private readonly colorButtons: HTMLButtonElement[] = [];
	/** Every control of the dialog in tab order, to keep focus inside it. */
	private readonly focusables: HTMLElement[] = [];
	private tool: AnnotationTool = 'arrow';
	private colorIndex = 0;
	private readonly resolvedColors: readonly string[];
	private closed = false;
	private drawing: AnnotationShape | undefined;
	private readonly lineWidth: number;

	constructor(
		private readonly source: IWorkPresentationAnnotationSource,
		container: HTMLElement,
		private restoreFocus: HTMLElement | undefined,
		@IHoverService private readonly hoverService: IHoverService,
	) {
		super();
		const resolvedColors = this.resolvedColors = colors.map(color => dom.getWindow(container).getComputedStyle(container).getPropertyValue(color.token).trim() || color.fallback);
		this.lineWidth = Math.max(3, Math.round(Math.max(source.width, source.height) / 300));

		this.overlay = dom.append(container, dom.$('.chat-wp-annotator'));
		const dialog = this.dialog = dom.append(this.overlay, dom.$('.chat-wp-annotator-dialog'));
		dialog.setAttribute('role', 'dialog');
		dialog.setAttribute('aria-modal', 'true');
		// Focusable, so drawing on the canvas keeps focus, and with it the dialog's keys, inside the dialog.
		dialog.tabIndex = -1;

		const header = dom.append(dialog, dom.$('.chat-wp-annotator-header'));
		const title = dom.append(header, dom.$('h2.chat-wp-annotator-title'));
		title.id = `chat-wp-annotator-title-${Date.now()}`;
		title.textContent = localize('chat.workPresentation.annotateTitle', "Annotate {0}", source.label);
		dialog.setAttribute('aria-labelledby', title.id);

		const tools = dom.append(header, dom.$('.chat-wp-annotator-tools'));
		tools.setAttribute('role', 'toolbar');
		tools.setAttribute('aria-label', localize('chat.workPresentation.drawingTools', "Drawing tools"));
		this.addToolButton(tools, 'arrow', Codicon.arrowRight, localize('chat.workPresentation.tool.arrow', "Arrow"));
		this.addToolButton(tools, 'box', Codicon.primitiveSquare, localize('chat.workPresentation.tool.box', "Box"));
		this.addToolButton(tools, 'pen', Codicon.edit, localize('chat.workPresentation.tool.pen', "Pen"));
		dom.append(tools, dom.$('.chat-wp-annotator-separator')).setAttribute('aria-hidden', 'true');
		colors.forEach((color, index) => {
			const button = dom.append(tools, dom.$<HTMLButtonElement>('button.chat-wp-annotator-swatch'));
			button.type = 'button';
			button.style.setProperty('--chat-wp-swatch', resolvedColors[index]);
			button.setAttribute('aria-label', color.label);
			this._register(this.hoverService.setupDelayedHover(button, { content: color.label }));
			this._register(dom.addDisposableListener(button, dom.EventType.CLICK, () => {
				this.colorIndex = index;
				this.updateToolState();
			}));
			this.colorButtons.push(button);
			this.focusables.push(button);
		});
		dom.append(tools, dom.$('.chat-wp-annotator-separator')).setAttribute('aria-hidden', 'true');
		this.addCommandButton(tools, Codicon.discard, localize('chat.workPresentation.undo', "Undo"), () => this.undo());
		this.addCommandButton(tools, Codicon.trash, localize('chat.workPresentation.clear', "Clear Drawing"), () => this.clear());
		this.addCommandButton(header, Codicon.close, localize('chat.workPresentation.closeAnnotator', "Close"), () => this.close());

		const stage = dom.append(dialog, dom.$('.chat-wp-annotator-stage'));
		this.canvas = dom.append(stage, dom.$<HTMLCanvasElement>('canvas.chat-wp-annotator-canvas'));
		this.canvas.width = source.width;
		this.canvas.height = source.height;
		this.canvas.setAttribute('role', 'img');
		this.canvas.setAttribute('aria-label', localize('chat.workPresentation.canvasLabel', "{0}. Drag to draw on it.", source.label));
		this.registerPointerListeners();

		const footer = dom.append(dialog, dom.$('.chat-wp-annotator-footer'));
		this.note = dom.append(footer, dom.$<HTMLTextAreaElement>('textarea.chat-wp-annotator-note'));
		this.note.rows = 2;
		this.note.placeholder = localize('chat.workPresentation.notePlaceholder', "What should change? (optional)");
		this.note.setAttribute('aria-label', localize('chat.workPresentation.noteLabel', "Feedback for the agent"));
		this.focusables.push(this.note);
		const buttons = dom.append(footer, dom.$('.chat-wp-annotator-buttons'));
		const submit = this._register(new Button(buttons, { ...defaultButtonStyles, supportIcons: true }));
		submit.label = localize('chat.workPresentation.addToChat', "Add to Chat");
		this._register(submit.onDidClick(() => this.submit()));
		this.focusables.push(submit.element);
		const cancel = this._register(new Button(buttons, { ...defaultButtonStyles, secondary: true }));
		cancel.label = localize('chat.workPresentation.cancel', "Cancel");
		this._register(cancel.onDidClick(() => this.close()));
		this.focusables.push(cancel.element);

		// Capture, so the dialog's keys win over its buttons, which otherwise take Escape to blur themselves.
		this._register(dom.addDisposableListener(this.overlay, dom.EventType.KEY_DOWN, event => this.onKeyDown(event), true));
		this._register(dom.addDisposableListener(this.overlay, dom.EventType.MOUSE_DOWN, event => {
			if (event.target === this.overlay) {
				this.close();
			}
		}));

		this.updateToolState();
		this.redraw();
		this.note.focus();
	}

	private addToolButton(parent: HTMLElement, tool: AnnotationTool, icon: ThemeIcon, label: string): void {
		const button = this.addCommandButton(parent, icon, label, () => {
			this.tool = tool;
			this.updateToolState();
		});
		this.toolButtons.set(tool, button);
	}

	private addCommandButton(parent: HTMLElement, icon: ThemeIcon, label: string, run: () => void): HTMLButtonElement {
		const button = dom.append(parent, dom.$<HTMLButtonElement>('button.chat-wp-icon-button'));
		button.type = 'button';
		button.setAttribute('aria-label', label);
		dom.append(button, dom.$(ThemeIcon.asCSSSelector(icon))).setAttribute('aria-hidden', 'true');
		this._register(this.hoverService.setupDelayedHover(button, { content: label }));
		this._register(dom.addDisposableListener(button, dom.EventType.CLICK, () => run()));
		this.focusables.push(button);
		return button;
	}

	private updateToolState(): void {
		for (const [tool, button] of this.toolButtons) {
			button.setAttribute('aria-pressed', String(tool === this.tool));
		}
		this.colorButtons.forEach((button, index) => button.setAttribute('aria-pressed', String(index === this.colorIndex)));
	}

	private toCanvasPoint(event: PointerEvent): IPoint {
		const rect = this.canvas.getBoundingClientRect();
		return {
			x: (event.clientX - rect.left) / rect.width * this.canvas.width,
			y: (event.clientY - rect.top) / rect.height * this.canvas.height,
		};
	}

	private registerPointerListeners(): void {
		this._register(dom.addDisposableListener(this.canvas, dom.EventType.POINTER_DOWN, (event: PointerEvent) => {
			if (event.button !== 0) {
				return;
			}
			this.canvas.setPointerCapture(event.pointerId);
			if (!dom.isAncestorOfActiveElement(this.dialog)) {
				this.dialog.focus();
			}
			const point = this.toCanvasPoint(event);
			const color = this.resolvedColors[this.colorIndex];
			this.drawing = this.tool === 'pen'
				? { tool: 'pen', color, points: [point] }
				: { tool: this.tool, color, from: point, to: point };
			this.shapes.push(this.drawing);
			this.redraw();
		}));
		this._register(dom.addDisposableListener(this.canvas, dom.EventType.POINTER_MOVE, (event: PointerEvent) => {
			if (!this.drawing) {
				return;
			}
			const point = this.toCanvasPoint(event);
			if (this.drawing.tool === 'pen') {
				this.drawing.points.push(point);
			} else {
				this.drawing.to = point;
			}
			this.redraw();
		}));
		const finish = (event: PointerEvent) => {
			if (this.drawing) {
				this.drawing = undefined;
				this.canvas.releasePointerCapture(event.pointerId);
			}
		};
		this._register(dom.addDisposableListener(this.canvas, dom.EventType.POINTER_UP, finish));
		this._register(dom.addDisposableListener(this.canvas, 'pointercancel', finish));
	}

	private redraw(): void {
		const context = this.canvas.getContext('2d');
		if (!context) {
			return;
		}
		context.clearRect(0, 0, this.canvas.width, this.canvas.height);
		context.drawImage(this.source.image, 0, 0, this.canvas.width, this.canvas.height);
		context.lineWidth = this.lineWidth;
		context.lineCap = 'round';
		context.lineJoin = 'round';
		for (const shape of this.shapes) {
			context.strokeStyle = shape.color;
			context.beginPath();
			if (shape.tool === 'pen') {
				shape.points.forEach((point, index) => index === 0 ? context.moveTo(point.x, point.y) : context.lineTo(point.x, point.y));
			} else if (shape.tool === 'box') {
				context.rect(shape.from.x, shape.from.y, shape.to.x - shape.from.x, shape.to.y - shape.from.y);
			} else {
				const angle = Math.atan2(shape.to.y - shape.from.y, shape.to.x - shape.from.x);
				const head = this.lineWidth * 5;
				context.moveTo(shape.from.x, shape.from.y);
				context.lineTo(shape.to.x, shape.to.y);
				context.moveTo(shape.to.x - head * Math.cos(angle - Math.PI / 7), shape.to.y - head * Math.sin(angle - Math.PI / 7));
				context.lineTo(shape.to.x, shape.to.y);
				context.lineTo(shape.to.x - head * Math.cos(angle + Math.PI / 7), shape.to.y - head * Math.sin(angle + Math.PI / 7));
			}
			context.stroke();
		}
	}

	private undo(): void {
		this.shapes.pop();
		this.redraw();
	}

	private clear(): void {
		this.shapes.length = 0;
		this.redraw();
	}

	private onKeyDown(event: KeyboardEvent): void {
		const keyboardEvent = new StandardKeyboardEvent(event);
		if (keyboardEvent.equals(KeyCode.Escape)) {
			dom.EventHelper.stop(event, true);
			this.close();
		} else if (keyboardEvent.equals(KeyMod.CtrlCmd | KeyCode.Enter)) {
			dom.EventHelper.stop(event, true);
			this.submit();
		} else if (keyboardEvent.equals(KeyMod.CtrlCmd | KeyCode.KeyZ) && event.target !== this.note) {
			dom.EventHelper.stop(event, true);
			this.undo();
		} else if (keyboardEvent.equals(KeyCode.Tab) || keyboardEvent.equals(KeyMod.Shift | KeyCode.Tab)) {
			// The dialog is modal: keep focus inside it.
			const focusable = this.focusables.filter(element => element.isConnected);
			const index = focusable.indexOf(event.target as HTMLElement);
			const next = keyboardEvent.shiftKey ? (index <= 0 ? focusable.length - 1 : index - 1) : (index + 1) % focusable.length;
			dom.EventHelper.stop(event, true);
			focusable[next]?.focus();
		}
	}

	private submit(): void {
		const note = this.note.value.trim();
		this.canvas.toBlob(blob => {
			if (!blob || this._store.isDisposed) {
				return;
			}
			blob.arrayBuffer().then(buffer => {
				if (this._store.isDisposed) {
					return;
				}
				this._onDidSubmit.fire({ label: this.source.label, png: new Uint8Array(buffer), note });
				// Whoever handles the submission decides where focus goes, such as to the chat input.
				this.close(false);
			});
		}, 'image/png');
	}

	private close(restoreFocus = true): void {
		if (this.closed) {
			return;
		}
		if (!restoreFocus) {
			this.restoreFocus = undefined;
		}
		this._onDidClose.fire();
		this.dispose();
	}

	override dispose(): void {
		if (!this.closed) {
			this.closed = true;
			this.overlay.remove();
			this.restoreFocus?.focus();
		}
		super.dispose();
	}
}
