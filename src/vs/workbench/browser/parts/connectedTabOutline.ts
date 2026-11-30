/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/connectedTabOutline.css';
import { addDisposableListener, DisposableResizeObserver, EventType, getDomNodeZoomLevel, getWindow, Namespace, scheduleAtNextAnimationFrame } from '../../../base/browser/dom.js';
import { mainWindow } from '../../../base/browser/window.js';
import { Disposable, MutableDisposable, toDisposable } from '../../../base/common/lifecycle.js';
import { IConfigurationService } from '../../../platform/configuration/common/configuration.js';
import { IThemeService } from '../../../platform/theme/common/themeService.js';

/* eslint-disable eslint-js/no-restricted-syntax -- Tab strips share fill, cap and overflow classes, but not a DOM builder. */

/**
 * Continues the native cap at its vertical tangents. Each reverse curve and its horizontal
 * separator are one stroke; the native cap retains theme accents and focus treatment.
 */
export class ConnectedTabOutline extends Disposable {
	private readonly svg: SVGSVGElement;
	private readonly path: SVGPathElement;
	private readonly pendingUpdate = this._register(new MutableDisposable());
	private readonly activeResize = this._register(new MutableDisposable());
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
			host.style.removeProperty('--connected-tab-outline-clip-bottom');
			this.svg.remove();
		}));

		const schedule = () => {
			this.pendingUpdate.value ??= scheduleAtNextAnimationFrame(getWindow(host), () => {
				this.pendingUpdate.clear();
				this.update();
			});
		};
		const mutations = new (getWindow(host).MutationObserver)(records => {
			if (records.some(record => !this.svg.contains(record.target))) {
				schedule();
			}
		});
		this._register(toDisposable(() => mutations.disconnect()));
		mutations.observe(host, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['class', 'style', 'dir'] });

		const ancestors = new (getWindow(host).MutationObserver)(schedule);
		this._register(toDisposable(() => ancestors.disconnect()));
		for (let ancestor = host.parentElement; ancestor; ancestor = ancestor.parentElement) {
			ancestors.observe(ancestor, { attributes: true, attributeFilter: ['class', 'style', 'dir'] });
		}
		this._register(addDisposableListener(host, EventType.SCROLL, schedule, true));
		const resize = this._register(new DisposableResizeObserver('ConnectedTabOutline', schedule, getWindow(host)));
		this._register(resize.observe(host));
		this.resize = resize;
		this._register(configurationService.onDidChangeConfiguration(schedule));
		this._register(themeService.onDidColorThemeChange(schedule));
		schedule();
	}

	private readonly resize: DisposableResizeObserver;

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
		const frame = this.host.closest('.part, .editor-group-container');
		const frameStyle = frame ? window.getComputedStyle(frame, '::after') : undefined;
		const frameBounds = frame?.getBoundingClientRect();
		const frameTop = frameStyle && frameBounds && frameStyle.content !== 'none'
			? Math.max(0, (frameBounds.top - hostBounds.top) / scale + parseFloat(frameStyle.borderTopWidth)) : 0;
		const frameLeft = frameStyle && frameBounds && frameStyle.content !== 'none'
			? Math.max(0, (frameBounds.left - hostBounds.left) / scale + parseFloat(frameStyle.borderLeftWidth)) : 0;
		const frameBottom = frameStyle && frameBounds && frameStyle.content !== 'none'
			? Math.max(0, (hostBounds.bottom - frameBounds.bottom) / scale + parseFloat(frameStyle.borderBottomWidth)) : 0;
		const frameRight = frameStyle && frameBounds && frameStyle.content !== 'none'
			? Math.max(0, (hostBounds.right - frameBounds.right) / scale + parseFloat(frameStyle.borderRightWidth)) : 0;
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
		const edgeBounds = edge.getBoundingClientRect();
		const clipTop = `${footer
			? Math.max(0, (edgeBounds.bottom - hostBounds.bottom) / scale + frameBottom)
			: Math.max(0, (hostBounds.top - edgeBounds.top) / scale + frameTop)}px`;
		const capEnd = (footer ? hostBounds.bottom - edgeBounds.top : edgeBounds.bottom - hostBounds.top) / scale;
		// A square junction belongs entirely to the horizontal stroke, including its half-width.
		const clipBottom = `${Math.max(0, capEnd - baseline + Math.max(shoulderLeft, shoulderRight, stroke / 2))}px`;
		for (const [name, value] of [['--connected-tab-outline-clip-top', clipTop], ['--connected-tab-outline-clip-bottom', clipBottom]]) {
			if (this.host.style.getPropertyValue(name) !== value) {
				this.host.style.setProperty(name, value);
			}
		}
	}
}
