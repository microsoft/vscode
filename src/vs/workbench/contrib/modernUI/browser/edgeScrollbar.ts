/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { addDisposableListener, EventType, getWindow, isHTMLElement } from '../../../../base/browser/dom.js';
import { findOverlayAnchorOf } from '../../../../base/browser/overlayLayoutElement.js';
import { getVerticalScrollbar } from '../../../../base/browser/ui/scrollbar/verticalScrollbar.js';
import { DisposableStore, IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';

interface IEdgeScrollbar {
	readonly element: HTMLElement;
	setHovered(hovered: boolean, pointerInside: boolean): void;
	delegatePointerDown(event: PointerEvent): void;
}

export function registerEdgeScrollbar(container: HTMLElement): IDisposable {
	const store = new DisposableStore();
	let hoveredScrollbar: IEdgeScrollbar | undefined;

	function setHoveredScrollbar(scrollbar: IEdgeScrollbar | undefined, event?: PointerEvent): void {
		if (hoveredScrollbar?.element !== scrollbar?.element) {
			const pointerInside = !!event && !!hoveredScrollbar?.element.contains(getWindow(container).document.elementFromPoint(event.clientX, event.clientY));
			hoveredScrollbar?.setHovered(false, pointerInside);
			hoveredScrollbar = scrollbar;
			hoveredScrollbar?.setHovered(true, false);
		}
	}

	function findScrollbar(event: PointerEvent, preserveFocusedEditor = false): IEdgeScrollbar | undefined {
		if (!container.classList.contains('floating-panels') || !container.classList.contains('modern-ui') || !isHTMLElement(event.target)) {
			return undefined;
		}

		const window = getWindow(container);
		const containerBounds = container.getBoundingClientRect();
		if (event.clientX >= containerBounds.right || event.target.closest('.part') && !event.target.classList.contains('part')) {
			return undefined;
		}
		// Scrollbars belong to many independently owned widgets, so find the outer card and its tracks in the rendered tree.
		// eslint-disable-next-line eslint-js/no-restricted-syntax
		for (const part of container.querySelectorAll<HTMLElement>('.part.floating-editor-outer-right, .part.floating-part-outer-right, .part.chat')) {
			if (!event.target.contains(part) && !(part.classList.contains('chat') && part.contains(event.target) && event.target.classList.contains('part'))) {
				continue;
			}
			const bounds = part.getBoundingClientRect();
			const cellBounds = part.parentElement?.getBoundingClientRect();
			const scale = bounds.width / part.offsetWidth;
			const borderRight = Number.parseFloat(window.getComputedStyle(part).borderRightWidth);
			const contentRight = bounds.right - borderRight * scale;
			if (!cellBounds || Math.abs(containerBounds.right - cellBounds.right) > 1 || event.clientY < bounds.top || event.clientY >= bounds.bottom) {
				continue;
			}

			function scrollbarContentRight(element: HTMLElement): number {
				if (part.classList.contains('chat')) {
					const editorPart = element.closest<HTMLElement>('.part.editor');
					if (editorPart && part.contains(editorPart) && editorPart.offsetWidth > 0) {
						const editorBounds = editorPart.getBoundingClientRect();
						if (Math.abs(editorBounds.right - contentRight) <= 1) {
							const editorScale = editorBounds.width / editorPart.offsetWidth;
							return editorBounds.left + (editorPart.clientLeft + editorPart.clientWidth) * editorScale;
						}
					}
				}
				return contentRight;
			}

			// eslint-disable-next-line eslint-js/no-restricted-syntax
			for (const element of container.querySelectorAll<HTMLElement>('.monaco-scrollable-element > .scrollbar.vertical')) {
				if (!part.contains(element)) {
					const anchor = findOverlayAnchorOf(element);
					if (!anchor || !part.contains(anchor)) {
						continue;
					}
				}
				const scrollbar = getVerticalScrollbar(element);
				const track = element.getBoundingClientRect();
				const trackContentRight = scrollbarContentRight(element);
				const edgeStart = part.classList.contains('chat') ? Math.min(contentRight, trackContentRight) : contentRight;
				if (!scrollbar || track.width <= 0 || event.clientX < edgeStart || event.clientY < track.top || event.clientY >= track.bottom) {
					continue;
				}

				const editor = element.closest('.monaco-editor');
				const canDelegate = scrollbar.canDelegatePointerDown();
				// A short document may have no scrollable range. Clicking its outer gutter should
				// still preserve the focused editor, without pretending there is a draggable thumb.
				const keepFocus = preserveFocusedEditor && scrollbar.isEnabled() && !scrollbar.isNeeded() && part.classList.contains('editor')
					&& element.parentElement?.classList.contains('editor-scrollable')
					&& editor?.classList.contains('focused') && editor.contains(window.document.activeElement);
				if (!canDelegate && !keepFocus) {
					continue;
				}
				const diffEditor = editor?.classList.contains('modified-in-monaco-diff-editor') ? editor.closest('.monaco-diff-editor') : undefined;
				const notebookDiff = element.matches('.notebook-text-diff-editor > .notebook-diff-list-view > .monaco-list > .monaco-scrollable-element > .scrollbar.vertical')
					? element.closest('.notebook-text-diff-editor')
					: undefined;
				// eslint-disable-next-line eslint-js/no-restricted-syntax
				const overview = diffEditor?.querySelector<HTMLElement>(':scope > .diffOverview')
					// eslint-disable-next-line eslint-js/no-restricted-syntax
					?? notebookDiff?.querySelector<HTMLElement>(':scope > .notebook-overview-ruler-container');
				const overviewBounds = overview?.getBoundingClientRect();
				const atOverview = !!overviewBounds && overviewBounds.width > 0 && Math.abs(overviewBounds.left - track.right) <= 1 && Math.abs(overviewBounds.right - trackContentRight) <= 1 && event.clientY >= overviewBounds.top && event.clientY < overviewBounds.bottom;
				if (!atOverview && Math.abs(track.right - trackContentRight) > 1) {
					continue;
				}
				const hit = window.document.elementFromPoint(atOverview ? overviewBounds.right - Math.min(1, overviewBounds.width / 2) : track.right - Math.min(1, track.width / 2), event.clientY);
				const isEditorMinimap = editor && hit?.closest('.minimap')?.closest('.monaco-editor') === editor;
				if (!hit || (atOverview ? !overview?.contains(hit) : !element.parentElement?.contains(hit) && !isEditorMinimap)) {
					continue;
				}

				if (!canDelegate) {
					return {
						element,
						setHovered: () => { },
						delegatePointerDown: event => event.preventDefault()
					};
				}

				return {
					element,
					setHovered: hovered => scrollbar.setEdgeHover(hovered),
					delegatePointerDown: event => scrollbar.delegateEdgePointerDown(event)
				};
			}

			// Forward to xterm's own scrollbar rather than adding a terminal-specific workbench API.
			// eslint-disable-next-line eslint-js/no-restricted-syntax
			for (const element of part.querySelectorAll<HTMLElement>('.xterm .xterm-scrollable-element > .xterm-scrollbar.xterm-vertical')) {
				const track = element.getBoundingClientRect();
				// eslint-disable-next-line eslint-js/no-restricted-syntax
				const slider = element.querySelector<HTMLElement>('.xterm-slider');
				const sliderBounds = slider?.getBoundingClientRect();
				const scrollableElement = element.parentElement;
				const trackContentRight = scrollbarContentRight(element);
				const edgeStart = part.classList.contains('chat') ? Math.min(contentRight, trackContentRight) : contentRight;
				if (!scrollableElement || !slider || !sliderBounds || track.width <= 0 || track.height <= 0 || sliderBounds.height >= track.height - 1 || Math.abs(track.right - trackContentRight) > 1 || event.clientX < edgeStart || event.clientY < track.top || event.clientY >= track.bottom) {
					continue;
				}

				const hit = window.document.elementFromPoint(track.right - Math.min(1, track.width / 2), event.clientY);
				if (!hit || hit.closest('.xterm-scrollable-element') !== scrollableElement) {
					continue;
				}

				return {
					element: scrollableElement,
					setHovered: (hovered, pointerInside) => {
						if (hovered || !pointerInside) {
							scrollableElement.dispatchEvent(new window.MouseEvent(hovered ? 'mouseover' : 'mouseleave'));
						}
					},
					delegatePointerDown: event => {
						const target = event.clientY >= sliderBounds.top && event.clientY < sliderBounds.bottom ? slider : element;
						const forwardedEvent = new window.PointerEvent(EventType.POINTER_DOWN, {
							bubbles: true,
							cancelable: true,
							pointerId: event.pointerId,
							pointerType: event.pointerType,
							button: event.button,
							buttons: event.buttons,
							clientX: event.clientX,
							clientY: event.clientY
						});
						Object.defineProperties(forwardedEvent, {
							offsetX: { value: event.clientX - track.left },
							offsetY: { value: event.clientY - track.top }
						});
						target.dispatchEvent(forwardedEvent);
						if (forwardedEvent.defaultPrevented) {
							event.preventDefault();
						}
					}
				};
			}
		}
		return undefined;
	}

	store.add(addDisposableListener(container, EventType.POINTER_DOWN, (event: PointerEvent) => {
		if (event.button === 0 && event.pointerType === 'mouse') {
			const edgeScrollbar = findScrollbar(event, true);
			if (edgeScrollbar) {
				event.stopPropagation();
				edgeScrollbar.delegatePointerDown(event);
			}
		}
	}, true));
	store.add(addDisposableListener(container, EventType.POINTER_MOVE, (event: PointerEvent) => {
		if (event.pointerType === 'mouse') {
			setHoveredScrollbar(findScrollbar(event), event);
		}
	}, true));
	store.add(addDisposableListener(container, EventType.POINTER_LEAVE, (event: PointerEvent) => {
		if (event.pointerType === 'mouse') {
			setHoveredScrollbar(undefined, event);
		}
	}));
	store.add(toDisposable(() => setHoveredScrollbar(undefined)));
	return store;
}
