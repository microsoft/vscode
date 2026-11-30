/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/connectedTabs.css';
import { $, addDisposableListener, append, DisposableResizeObserver, EventType, getDomNodeZoomLevel, getWindow, Namespace, scheduleAtNextAnimationFrame } from '../../../base/browser/dom.js';
import { mainWindow } from '../../../base/browser/window.js';
import { Disposable, MutableDisposable, toDisposable } from '../../../base/common/lifecycle.js';
import { IConfigurationService } from '../../../platform/configuration/common/configuration.js';
import { IThemeService } from '../../../platform/theme/common/themeService.js';

/**
 * Creates decorative fill and cap elements without consuming the tab's drop-indicator pseudo-elements.
 * Pane indicators contain their edge; editor-style tabs keep it beside the fill for independent clipping.
 */
export function createConnectedTabFill(tab: HTMLElement, selector = '.tab-fill', edgeParent: 'tab' | 'fill' = 'tab'): HTMLElement {
	const fill = append(tab, $(selector, { 'aria-hidden': true }));
	append(edgeParent === 'fill' ? fill : tab, $('.tab-connected-edge', { 'aria-hidden': true }));
	return fill;
}

/** Creates the shared viewport-edge reconstruction for horizontally clipped tabs. */
export function createConnectedTabOverflow(container: HTMLElement): HTMLElement {
	const overflow = append(container, $('.tab-connected-overflow-edge', { 'aria-hidden': true }));
	const right = append(overflow, $('.tab-connected-overflow-right'));
	append(right, $('.tab-connected-overflow-right-edge'));
	return overflow;
}

export interface IConnectedTabBounds {
	readonly tab: HTMLElement;
	readonly overflowEdge: HTMLElement;
	readonly fillLeft: number;
	readonly fillRight: number;
	readonly viewportLeft: number;
	readonly viewportRight: number;
	readonly shoulderExtent: number;
}

export function clearConnectedTabClipping(tab: HTMLElement | undefined, overflowEdge: HTMLElement | undefined): void {
	tab?.classList.remove('connected-tab-left-edge', 'connected-tab-right-edge', 'connected-tab-left-clipped', 'connected-tab-right-clipped', 'connected-tab-hidden');
	if (overflowEdge) {
		overflowEdge.style.removeProperty('top');
		overflowEdge.style.removeProperty('right');
		overflowEdge.style.removeProperty('bottom');
		overflowEdge.style.removeProperty('left');
		overflowEdge.classList.remove('connected-tab-left-clipped', 'connected-tab-right-clipped', 'connected-tab-hovered');
	}
}

export function updateConnectedTabClipping(bounds: IConnectedTabBounds, scrollLeft: number): void {
	const { tab, overflowEdge, fillLeft, fillRight, viewportLeft, viewportRight, shoulderExtent } = bounds;
	const visibleLeft = scrollLeft + viewportLeft;
	const visibleRight = scrollLeft + viewportRight;
	const visibleFillLeft = Math.max(fillLeft, visibleLeft);
	const visibleFillRight = Math.min(fillRight, visibleRight);
	const leftClipped = fillLeft < visibleLeft;
	const rightClipped = fillRight > visibleRight;
	const leftEdge = fillLeft - shoulderExtent < visibleLeft;
	const rightEdge = fillRight + shoulderExtent > visibleRight;
	const hidden = visibleFillLeft + shoulderExtent >= visibleFillRight;
	tab.classList.toggle('connected-tab-left-edge', leftEdge);
	tab.classList.toggle('connected-tab-right-edge', rightEdge);
	tab.classList.toggle('connected-tab-left-clipped', leftClipped);
	tab.classList.toggle('connected-tab-right-clipped', rightClipped);
	tab.classList.toggle('connected-tab-hidden', hidden);
	overflowEdge.classList.toggle('connected-tab-left-clipped', leftClipped && !hidden);
	overflowEdge.classList.toggle('connected-tab-right-clipped', rightEdge && !hidden);
}

/* eslint-disable eslint-js/no-restricted-syntax -- Host state classes select the active surface across tab implementations. */

/**
 * Owns the shared connected-tab silhouette with its stylesheet and decorative element builders.
 * Hosts supply layout, semantic state, and the current background, border, cap and shoulder tokens.
 * CSS paints fills and caps synchronously; this overlay joins each shoulder to its separator in
 * one stroke. Native caps retain theme accents and focus treatment.
 */
export class ConnectedTabOutline extends Disposable {
	private readonly svg: SVGSVGElement;
	private readonly path: SVGPathElement;
	private readonly pendingUpdate = this._register(new MutableDisposable());
	private readonly activeResize = this._register(new MutableDisposable());
	private readonly resize: DisposableResizeObserver;
	private activeFill: HTMLElement | undefined;

	constructor(
		private readonly host: HTMLElement,
		@IConfigurationService configurationService: IConfigurationService,
		@IThemeService themeService: IThemeService,
	) {
		super();
		this.svg = mainWindow.document.createElementNS(Namespace.SVG, 'svg');
		this.svg.classList.add('connected-tab-outline');
		this.svg.setAttribute('aria-hidden', 'true');
		this.svg.setAttribute('focusable', 'false');
		this.path = mainWindow.document.createElementNS(Namespace.SVG, 'path');
		this.path.setAttribute('fill', 'none');
		this.svg.appendChild(this.path);
		host.appendChild(this.svg);
		this._register(toDisposable(() => {
			host.classList.remove('connected-tab-outline-enabled');
			host.style.removeProperty('--connected-tab-outline-clip-top');
			this.svg.remove();
		}));

		const schedule = () => {
			this.pendingUpdate.value ??= scheduleAtNextAnimationFrame(getWindow(host), () => {
				this.pendingUpdate.clear();
				this.update();
				mutations.takeRecords(); // Discard the outline's own writes.
			});
		};
		const mutations = new (getWindow(host).MutationObserver)(schedule);
		this._register(toDisposable(() => mutations.disconnect()));
		mutations.observe(host, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['class', 'style', 'dir'] });
		// Ancestors toggle the connected mode, direction and zoom without resizing the host.
		const ancestors = new (getWindow(host).MutationObserver)(schedule);
		this._register(toDisposable(() => ancestors.disconnect()));
		for (let ancestor = host.parentElement; ancestor; ancestor = ancestor.parentElement) {
			ancestors.observe(ancestor, { attributes: true, attributeFilter: ['class', 'style', 'dir'] });
		}
		this._register(addDisposableListener(host, EventType.SCROLL, schedule, true));
		this.resize = this._register(new DisposableResizeObserver('ConnectedTabOutline', schedule, getWindow(host)));
		this._register(this.resize.observe(host));
		this._register(configurationService.onDidChangeConfiguration(schedule));
		this._register(themeService.onDidColorThemeChange(schedule));
		schedule();
	}

	private update(): void {
		const root = this.host.closest('.modern-ui-connected-editor-tabs:not(.phone-layout)');
		const iconPanel = root?.classList.contains('agent-sessions-workbench')
			&& this.host.closest('.part.panel:not(.panel-labels)');
		const enabled = !!root && !iconPanel && !this.host.classList.contains('connected-tab-upper-bar')
			&& (!this.host.classList.contains('title') || this.host.classList.contains('has-composite-bar'));
		this.host.classList.toggle('connected-tab-outline-enabled', enabled);
		if (!enabled) {
			this.activeResize.clear();
			this.activeFill = undefined;
			return;
		}
		if (this.svg !== this.host.lastChild) {
			this.host.appendChild(this.svg);
		}

		const hostBounds = this.host.getBoundingClientRect();
		const scale = getDomNodeZoomLevel(this.host);
		const width = hostBounds.width / scale;
		const height = hostBounds.height / scale;
		const tab = this.host.querySelector<HTMLElement>('.tab.active:not(.connected-tab-upper-row), .modern-ui-editor-tab.active, .action-item.checked');
		const fill = tab?.querySelector<HTMLElement>(':scope > .tab-fill, :scope > .modern-ui-editor-tab-fill, :scope > .active-item-indicator') ?? undefined;
		const edge = tab?.querySelector<HTMLElement>('.tab-connected-edge');
		if (fill !== this.activeFill) {
			this.activeResize.value = fill ? this.resize.observe(fill) : undefined;
			this.activeFill = fill;
		}
		const window = getWindow(this.host);
		const hostStyle = window.getComputedStyle(this.host);
		const color = tab
			? window.getComputedStyle(tab).getPropertyValue('--modern-ui-connected-tab-border').trim()
			: hostStyle.getPropertyValue('--modern-ui-connected-tab-border').trim();
		const stroke = edge ? parseFloat(window.getComputedStyle(edge).borderTopWidth) : parseFloat(window.getComputedStyle(this.svg).strokeWidth);
		const baseline = height - stroke / 2;
		const footer = this.host.classList.contains('footer');
		this.path.setAttribute('transform', footer ? `translate(0 ${height}) scale(1 -1)` : '');
		// The surrounding frame's painted border owns the outer edge; clip the outline inside it.
		const frame = this.host.closest('.part, .editor-group-container');
		const frameStyle = frame ? window.getComputedStyle(frame, '::after') : undefined;
		const frameBounds = frameStyle?.content !== 'none' ? frame?.getBoundingClientRect() : undefined;
		const frameInset = (offset: (frame: DOMRect) => number, border: 'borderTopWidth' | 'borderRightWidth' | 'borderBottomWidth' | 'borderLeftWidth') =>
			frameStyle && frameBounds ? Math.max(0, offset(frameBounds) / scale + parseFloat(frameStyle[border])) : 0;
		const frameTop = frameInset(f => f.top - hostBounds.top, 'borderTopWidth');
		const frameRight = frameInset(f => hostBounds.right - f.right, 'borderRightWidth');
		const frameBottom = frameInset(f => hostBounds.bottom - f.bottom, 'borderBottomWidth');
		const frameLeft = frameInset(f => f.left - hostBounds.left, 'borderLeftWidth');
		this.svg.style.clipPath = `inset(${frameTop}px ${frameRight}px ${frameBottom}px ${frameLeft}px)`;
		this.path.setAttribute('stroke', color || 'transparent');
		this.path.setAttribute('stroke-width', String(stroke));

		if (!tab || !fill || !edge || tab.classList.contains('connected-tab-hidden') || !fill.getClientRects().length) {
			this.path.setAttribute('d', `M 0 ${baseline} H ${width}`);
			return;
		}

		const bounds = fill.getBoundingClientRect();
		const before = window.getComputedStyle(fill, '::before');
		const after = window.getComputedStyle(fill, '::after');
		const leftShoulder = [before, after].find(style => style.content !== 'none' && parseFloat(style.borderRightWidth) > 0);
		const rightShoulder = [before, after].find(style => style.content !== 'none' && parseFloat(style.borderLeftWidth) > 0);
		const shoulderRadius = (style: CSSStyleDeclaration | undefined) => style
			? Math.max(parseFloat(style.borderBottomLeftRadius), parseFloat(style.borderBottomRightRadius), 0)
			: 0;
		const left = (bounds.left - hostBounds.left) / scale + stroke / 2;
		const overflowRight = this.host.querySelector<HTMLElement>('.tab-connected-overflow-edge.connected-tab-right-clipped .tab-connected-overflow-right-edge');
		const rightBounds = overflowRight?.getBoundingClientRect() ?? bounds;
		const right = (rightBounds.right - hostBounds.left) / scale - stroke / 2;
		const shoulderLeft = Math.max(0, shoulderRadius(leftShoulder) - stroke / 2);
		const shoulderRight = Math.max(0, shoulderRadius(rightShoulder) - stroke / 2);
		const arc = (radius: number, sweep: number, x: number, y: number) => radius > 0
			? `A ${radius} ${radius} 0 0 ${sweep} ${x} ${y}` : `L ${x} ${y}`;
		const path = leftShoulder ? shoulderLeft > 0
			? [`M 0 ${baseline}`, `H ${left - shoulderLeft}`, arc(shoulderLeft, 0, left, baseline - shoulderLeft)]
			: [`M 0 ${baseline} H ${left + stroke / 2}`]
			: [`M 0 ${baseline} H ${Math.max(0, left - stroke / 2)}`];
		if (rightShoulder) {
			path.push(`M ${shoulderRight > 0 ? right : right - stroke / 2} ${baseline - shoulderRight}`,
				arc(shoulderRight, 0, right + shoulderRight, baseline), `H ${width}`);
		} else {
			path.push(`M ${Math.min(width, right + stroke / 2)} ${baseline} H ${width}`);
		}
		this.path.setAttribute('d', path.join(' '));
		// The cap's sides stop where the shoulders begin; only its top edge depends on the frame.
		const edgeBounds = edge.getBoundingClientRect();
		const clipTop = `${footer
			? Math.max(0, (edgeBounds.bottom - hostBounds.bottom) / scale + frameBottom)
			: Math.max(0, (hostBounds.top - edgeBounds.top) / scale + frameTop)}px`;
		if (this.host.style.getPropertyValue('--connected-tab-outline-clip-top') !== clipTop) {
			this.host.style.setProperty('--connected-tab-outline-clip-top', clipTop);
		}
	}
}
