/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import {
	addEdge,
	addNodeAndEdge,
	changeEdgeOperator,
	editEdgeLabel,
	editNodeLabel,
	parseFlowchart,
	removeEdge,
	removeNode,
	retargetEdge,
	retargetEdgeSource,
	type EdgeOperator,
	type FlowchartDocument,
	type StringEdit,
} from './flowchartAst';

const SVG_NS = 'http://www.w3.org/2000/svg';

export type SelectionTarget =
	| { readonly kind: 'node'; readonly id: string }
	| { readonly kind: 'edge'; readonly index: number };

export interface InteractiveFlowchartHost {
	applyEdits(edits: readonly StringEdit[]): void;
	isReadOnly?(): boolean;
}

interface BoundNode {
	readonly id: string;
	readonly el: SVGGElement;
	readonly bbox: DOMRect;
}

interface BoundEdge {
	readonly index: number;
	readonly fromId: string;
	readonly toId: string;
	readonly pathEl: SVGPathElement;
	readonly labelEl?: SVGGElement;
}

type DragState =
	| {
		readonly kind: 'connect';
		readonly fromId: string;
		readonly startX: number;
		readonly startY: number;
		readonly currentX: number;
		readonly currentY: number;
		readonly targetNodeId?: string;
	}
	| {
		readonly kind: 'retarget';
		readonly edgeIndex: number;
		readonly fromId: string;
		readonly startX: number;
		readonly startY: number;
		readonly currentX: number;
		readonly currentY: number;
		readonly targetNodeId?: string;
	}
	| {
		readonly kind: 'retarget-source';
		readonly edgeIndex: number;
		readonly toId: string;
		readonly startX: number;
		readonly startY: number;
		readonly currentX: number;
		readonly currentY: number;
		readonly targetNodeId?: string;
	};

/**
 * Adds calm, direct-manipulation editing on top of a rendered Mermaid flowchart SVG.
 * At rest, the diagram is untouched. Hovering or selecting reveals subtle handles,
 * double-clicking edits labels inline, dragging from node ports connects or creates nodes,
 * and dragging an edge's arrowhead retargets it.
 */
export class InteractiveFlowchartController {
	private _doc: FlowchartDocument | undefined;
	private _svg: SVGSVGElement | undefined;
	private _container: HTMLElement | undefined;
	private _nodes = new Map<string, BoundNode>();
	private _edges = new Map<number, BoundEdge>();

	private _selection: SelectionTarget | undefined;
	private _hoveredNodeId: string | undefined;
	private _drag: DragState | undefined;

	private _overlaySvg: SVGGElement | undefined;
	private _dragOverlaySvg: SVGSVGElement | undefined;
	private _floatingLayer: HTMLDivElement | undefined;
	private _liveRegion: HTMLDivElement | undefined;
	private _inlineEditor: HTMLInputElement | undefined;
	private _actionPill: HTMLDivElement | undefined;

	private _boundCleanups: (() => void)[] = [];
	private _dragCleanup: (() => void) | undefined;
	private _disposed = false;

	constructor(private readonly _host: InteractiveFlowchartHost) {
		window.addEventListener('keydown', this._onKeyDown);
		window.addEventListener('blur', this._onWindowBlur);
	}

	public attach(container: HTMLElement, source: string): void {
		this._clearAttached();
		if (this._disposed || this._isReadOnly()) {
			return;
		}

		const doc = parseFlowchart(source);
		const svg = container.querySelector<SVGSVGElement>('svg');
		if (!doc || !svg) {
			return;
		}

		this._ensureStyles();
		this._doc = doc;
		this._svg = svg;
		this._container = container;
		container.classList.add('mme-interactive-root');
		container.tabIndex = 0;
		container.setAttribute('role', 'application');
		container.setAttribute('aria-label', 'Interactive Mermaid flowchart. Use arrow keys to navigate nodes and edges, Enter to edit label, Shift+N to add a connected node, Delete to remove.');
		document.documentElement.classList.add('mme-interactive-doc');

		// Bind SVG nodes and edges to the parsed flowchart AST.
		// Create SVG overlay group inside the rendered SVG so coordinates match 1:1.
		const overlaySvg = document.createElementNS(SVG_NS, 'g');
		overlaySvg.setAttribute('class', 'mme-overlay-layer');
		svg.appendChild(overlaySvg);
		this._overlaySvg = overlaySvg;

		const hitGroup = document.createElementNS(SVG_NS, 'g');
		hitGroup.setAttribute('class', 'mme-hit-layer');
		svg.insertBefore(hitGroup, overlaySvg);
		this._boundCleanups.push(() => hitGroup.remove());

		if (!this._bindSvgElements(svg, doc, hitGroup)) {
			// Rendered edges do not match the parsed AST 1-to-1; leave the diagram read-only rather than guessing.
			this._clearAttached();
			return;
		}

		// HTML layer for inline text inputs and floating edge action pill.
		const floating = document.createElement('div');
		floating.className = 'mme-floating-layer';
		container.appendChild(floating);
		this._floatingLayer = floating;

		// Screen-reader live region announcing keyboard selection changes.
		const liveRegion = document.createElement('div');
		liveRegion.className = 'mme-sr-only';
		liveRegion.setAttribute('aria-live', 'polite');
		liveRegion.setAttribute('aria-atomic', 'true');
		container.appendChild(liveRegion);
		this._liveRegion = liveRegion;

		// Keep selection valid across re-renders if the element still exists.
		if (this._selection) {
			if (this._selection.kind === 'node' && !this._nodes.has(this._selection.id)) {
				this._selection = undefined;
			} else if (this._selection.kind === 'edge' && !this._edges.has(this._selection.index)) {
				this._selection = undefined;
			}
		}

		this._wireEvents(svg);
		this._renderOverlay();
	}

	/** Suspends active DOM bindings while a same-document re-render is in flight, keeping pending selection. */
	public suspend(): void {
		this._clearAttached();
	}

	public detach(): void {
		this._selection = undefined;
		this._clearAttached();
	}

	public getSelection(): SelectionTarget | undefined {
		return this._selection;
	}

	public dispose(): void {
		this._disposed = true;
		this._clearAttached();
		window.removeEventListener('keydown', this._onKeyDown);
		window.removeEventListener('blur', this._onWindowBlur);
	}

	private _isReadOnly(): boolean {
		return this._host.isReadOnly?.() ?? false;
	}

	private _clearAttached(): void {
		this._closeInlineEditor(false);
		this._dragCleanup?.();
		this._dragCleanup = undefined;
		for (const fn of this._boundCleanups) {
			fn();
		}
		this._boundCleanups = [];
		for (const node of this._nodes.values()) {
			node.el.classList.remove('mme-node');
			delete node.el.dataset.mmeNodeId;
		}
		for (const edge of this._edges.values()) {
			edge.pathEl.classList.remove('mme-edge', 'mme-edge-selected');
			delete edge.pathEl.dataset.mmeEdgeIndex;
			if (edge.labelEl) {
				edge.labelEl.classList.remove('mme-edge-label');
				delete edge.labelEl.dataset.mmeEdgeIndex;
			}
		}
		this._overlaySvg?.remove();
		this._overlaySvg = undefined;
		this._dragOverlaySvg?.remove();
		this._dragOverlaySvg = undefined;
		this._floatingLayer?.remove();
		this._floatingLayer = undefined;
		this._liveRegion?.remove();
		this._liveRegion = undefined;
		this._actionPill = undefined;
		this._container?.classList.remove('mme-interactive-root');
		this._container?.removeAttribute('tabindex');
		this._container?.removeAttribute('role');
		this._container?.removeAttribute('aria-label');
		document.documentElement.classList.remove('mme-interactive-doc');
		this._container = undefined;
		this._svg = undefined;
		this._doc = undefined;
		this._nodes.clear();
		this._edges.clear();
		this._hoveredNodeId = undefined;
		this._drag = undefined;
	}

	private _bindSvgElements(svg: SVGSVGElement, doc: FlowchartDocument, hitGroup: SVGGElement): boolean {
		for (const el of svg.querySelectorAll<SVGGElement>('g.node')) {
			const id = extractNodeId(el, doc);
			if (!id || !doc.nodes.has(id)) {
				continue;
			}
			el.classList.add('mme-node');
			el.dataset.mmeNodeId = id;
			this._nodes.set(id, { id, el, bbox: getSvgElementBox(svg, el) });
		}

		const edgePaths = [...svg.querySelectorAll<SVGPathElement>('path.flowchart-link')];
		if (edgePaths.length !== doc.edges.length) {
			return false;
		}

		const edgeLabels = [...svg.querySelectorAll<SVGGElement>('g.edgeLabels > g.edgeLabel')];

		// Validate 1-to-1 correspondence between rendered edges and parsed AST edges in statement order.
		for (let i = 0; i < edgePaths.length; i++) {
			const pathEl = edgePaths[i];
			const edgeAst = doc.edges[i];
			const dataId = pathEl.getAttribute('data-id') ?? '';
			if (dataId && !matchesEdgeDataId(dataId, edgeAst.fromId, edgeAst.toId)) {
				return false;
			}
		}

		for (let i = 0; i < edgePaths.length; i++) {
			const pathEl = edgePaths[i];
			const edgeAst = doc.edges[i];
			pathEl.classList.add('mme-edge');
			pathEl.dataset.mmeEdgeIndex = String(edgeAst.index);

			// Add an invisible wide hit-target stroke in our dedicated hit layer (leaving `.edgePaths` untouched).
			const hitPath = document.createElementNS(SVG_NS, 'path');
			hitPath.setAttribute('d', pathEl.getAttribute('d') ?? '');
			const relativeTransform = getRelativeSvgTransform(svg, pathEl);
			if (relativeTransform) {
				hitPath.setAttribute('transform', relativeTransform);
			}
			hitPath.setAttribute('class', 'mme-edge-hit');
			hitPath.dataset.mmeEdgeIndex = String(edgeAst.index);
			hitGroup.appendChild(hitPath);

			const labelEl = edgeLabels[i];
			if (labelEl) {
				labelEl.classList.add('mme-edge-label');
				labelEl.dataset.mmeEdgeIndex = String(edgeAst.index);
			}

			this._edges.set(edgeAst.index, {
				index: edgeAst.index,
				fromId: edgeAst.fromId,
				toId: edgeAst.toId,
				pathEl,
				labelEl,
			});
		}

		return true;
	}

	private _wireEvents(svg: SVGSVGElement): void {
		const add = <K extends keyof SVGElementEventMap>(
			target: EventTarget,
			type: K | string,
			handler: EventListener,
		) => {
			target.addEventListener(type, handler);
			this._boundCleanups.push(() => target.removeEventListener(type, handler));
		};

		// Clicking anywhere outside nodes/edges/inline-input/action-pill (including empty margins outside `<svg>`) clears selection.
		add(document, 'pointerdown', (ev: Event) => {
			const e = ev as PointerEvent;
			if (e.button !== 0 || this._isReadOnly()) {
				return;
			}
			const target = e.target as Element | null;
			if (!target) {
				return;
			}
			if (
				target.closest('[data-mme-node-id]')
				|| target.closest('[data-mme-edge-index]')
				|| target.closest('[data-mme-port-node]')
				|| target.closest('[data-mme-retarget-edge]')
				|| target.closest('[data-mme-retarget-source-edge]')
				|| target.closest('.mme-inline-input')
				|| target.closest('.mme-edge-pill')
			) {
				return;
			}
			this._closeInlineEditor(true);
			if (this._selection) {
				this._selection = undefined;
				this._renderOverlay();
			}
		});

		add(svg, 'pointerdown', (ev: Event) => {
			const e = ev as PointerEvent;
			if (e.button !== 0 || this._isReadOnly()) {
				return;
			}
			const target = e.target as Element | null;
			if (!target) {
				return;
			}

			// 1. Port handle drag (connect from node)
			const portEl = target.closest<SVGElement>('[data-mme-port-node]');
			if (portEl) {
				e.preventDefault();
				e.stopPropagation();
				const fromId = portEl.dataset.mmePortNode!;
				const pt = clientToSvgPoint(svg, e.clientX, e.clientY);
				this._drag = {
					kind: 'connect',
					fromId,
					startX: pt.x,
					startY: pt.y,
					currentX: pt.x,
					currentY: pt.y,
				};
				this._startPointerDrag(svg, e.pointerId);
				this._renderOverlay();
				return;
			}

			// 2. Edge target handle drag (retarget edge destination)
			const retargetEl = target.closest<SVGElement>('[data-mme-retarget-edge]');
			if (retargetEl) {
				e.preventDefault();
				e.stopPropagation();
				const edgeIndex = Number(retargetEl.dataset.mmeRetargetEdge);
				const edge = this._edges.get(edgeIndex);
				if (edge) {
					const rawStart = edge.pathEl.getPointAtLength(0);
					const startPt = elementToSvgPoint(svg, edge.pathEl, rawStart.x, rawStart.y);
					const pt = clientToSvgPoint(svg, e.clientX, e.clientY);
					this._drag = {
						kind: 'retarget',
						edgeIndex,
						fromId: edge.fromId,
						startX: startPt.x,
						startY: startPt.y,
						currentX: pt.x,
						currentY: pt.y,
					};
					this._startPointerDrag(svg, e.pointerId);
					this._renderOverlay();
				}
				return;
			}

			// 2b. Edge source handle drag (retarget edge source)
			const retargetSourceEl = target.closest<SVGElement>('[data-mme-retarget-source-edge]');
			if (retargetSourceEl) {
				e.preventDefault();
				e.stopPropagation();
				const edgeIndex = Number(retargetSourceEl.dataset.mmeRetargetSourceEdge);
				const edge = this._edges.get(edgeIndex);
				if (edge) {
					const totalLen = edge.pathEl.getTotalLength();
					const rawEnd = edge.pathEl.getPointAtLength(totalLen);
					const endPt = elementToSvgPoint(svg, edge.pathEl, rawEnd.x, rawEnd.y);
					const pt = clientToSvgPoint(svg, e.clientX, e.clientY);
					this._drag = {
						kind: 'retarget-source',
						edgeIndex,
						toId: edge.toId,
						startX: endPt.x,
						startY: endPt.y,
						currentX: pt.x,
						currentY: pt.y,
					};
					this._startPointerDrag(svg, e.pointerId);
					this._renderOverlay();
				}
				return;
			}

			// 3. Node click -> select & focus diagram so Delete/Enter/blur work naturally
			const nodeEl = target.closest<SVGGElement>('[data-mme-node-id]');
			if (nodeEl) {
				e.stopPropagation();
				this._closeInlineEditor(true);
				this._container?.focus({ preventScroll: true });
				this._selection = { kind: 'node', id: nodeEl.dataset.mmeNodeId! };
				this._renderOverlay();
				return;
			}

			// 4. Edge / edge-label click -> select & focus diagram
			const edgeEl = target.closest<SVGElement>('[data-mme-edge-index]');
			if (edgeEl) {
				e.stopPropagation();
				this._closeInlineEditor(true);
				this._container?.focus({ preventScroll: true });
				this._selection = { kind: 'edge', index: Number(edgeEl.dataset.mmeEdgeIndex) };
				this._renderOverlay();
				return;
			}

			// 5. Canvas background click -> clear selection
			this._closeInlineEditor(true);
			if (this._selection) {
				this._selection = undefined;
				this._renderOverlay();
			}
		});

		// Prevent native browser double-click selection from highlighting the entire SVG/iframe.
		add(svg, 'mousedown', (ev: Event) => {
			const e = ev as MouseEvent;
			if (e.detail >= 2 && !this._isReadOnly()) {
				e.preventDefault();
			}
		});

		add(svg, 'dblclick', (ev: Event) => {
			const e = ev as MouseEvent;
			if (this._isReadOnly()) {
				return;
			}
			const target = e.target as Element | null;
			if (!target) {
				return;
			}

			const nodeEl = target.closest<SVGGElement>('[data-mme-node-id]');
			if (nodeEl) {
				e.preventDefault();
				e.stopPropagation();
				const id = nodeEl.dataset.mmeNodeId!;
				this._selection = { kind: 'node', id };
				this._renderOverlay();
				this._openNodeLabelEditor(id);
				return;
			}

			const edgeEl = target.closest<SVGElement>('[data-mme-edge-index]');
			if (edgeEl) {
				e.preventDefault();
				e.stopPropagation();
				const index = Number(edgeEl.dataset.mmeEdgeIndex);
				this._selection = { kind: 'edge', index };
				this._renderOverlay();
				this._openEdgeLabelEditor(index);
			}
		});

		add(svg, 'pointermove', (ev: Event) => {
			const e = ev as PointerEvent;
			if (this._drag || this._isReadOnly()) {
				return;
			}
			const target = e.target as Element | null;
			const nodeEl = target?.closest<SVGGElement>('[data-mme-node-id]');
			const portEl = target?.closest<SVGElement>('[data-mme-port-node]');
			const nextHover = nodeEl?.dataset.mmeNodeId ?? portEl?.dataset.mmePortNode;
			if (nextHover !== this._hoveredNodeId) {
				this._hoveredNodeId = nextHover;
				this._renderOverlay();
			}
		});

		add(svg, 'pointerleave', () => {
			if (!this._drag && this._hoveredNodeId) {
				this._hoveredNodeId = undefined;
				this._renderOverlay();
			}
		});
	}

	private _startPointerDrag(svg: SVGSVGElement, pointerId: number): void {
		this._dragCleanup?.();

		const onMove = (e: PointerEvent) => {
			if (e.pointerId !== pointerId || !this._drag) {
				return;
			}
			const pt = clientToSvgPoint(svg, e.clientX, e.clientY);
			const targetNodeId = this._findNodeAtPoint(pt.x, pt.y, this._drag.kind === 'connect' ? this._drag.fromId : undefined);
			this._drag = {
				...this._drag,
				currentX: pt.x,
				currentY: pt.y,
				targetNodeId,
			};
			this._renderOverlay();
		};

		const cleanup = () => {
			window.removeEventListener('pointermove', onMove);
			window.removeEventListener('pointerup', onUp);
			window.removeEventListener('pointercancel', onCancel);
			try { svg.releasePointerCapture(pointerId); } catch { /* ignore */ }
			if (this._dragCleanup === cleanup) {
				this._dragCleanup = undefined;
			}
		};

		const onCancel = (e: PointerEvent) => {
			if (e.pointerId !== pointerId) {
				return;
			}
			cleanup();
			this._drag = undefined;
			this._renderOverlay();
		};

		const onUp = (e: PointerEvent) => {
			if (e.pointerId !== pointerId) {
				return;
			}
			cleanup();

			const drag = this._drag;
			this._drag = undefined;
			this._renderOverlay();
			if (!drag || !this._doc) {
				return;
			}

			const dist = Math.hypot(drag.currentX - drag.startX, drag.currentY - drag.startY);
			if (dist < 10) {
				return;
			}

			if (drag.kind === 'connect') {
				const dropNodeId = this._findNodeAtPoint(drag.currentX, drag.currentY);
				if (dropNodeId && dropNodeId !== drag.fromId) {
					const edits = addEdge(this._doc, drag.fromId, dropNodeId);
					if (edits.length > 0) {
						this._selection = { kind: 'edge', index: this._doc.edges.length };
						this._host.applyEdits(edits);
					}
				} else if (!dropNodeId) {
					// Dragged to empty canvas: create a new node + edge and immediately select it.
					// Dropping back onto the source node is a no-op.
					const { nodeId, edits } = addNodeAndEdge(this._doc, drag.fromId, 'New Node');
					this._selection = { kind: 'node', id: nodeId };
					this._host.applyEdits(edits);
				}
			} else if (drag.kind === 'retarget') {
				if (drag.targetNodeId) {
					const edits = retargetEdge(this._doc, drag.edgeIndex, drag.targetNodeId);
					if (edits.length > 0) {
						this._host.applyEdits(edits);
					}
				}
			} else if (drag.kind === 'retarget-source') {
				if (drag.targetNodeId) {
					const edits = retargetEdgeSource(this._doc, drag.edgeIndex, drag.targetNodeId);
					if (edits.length > 0) {
						this._host.applyEdits(edits);
					}
				}
			}
		};

		this._dragCleanup = cleanup;
		try { svg.setPointerCapture(pointerId); } catch { /* ignore */ }
		window.addEventListener('pointermove', onMove);
		window.addEventListener('pointerup', onUp);
		window.addEventListener('pointercancel', onCancel);
	}

	private _findNodeAtPoint(x: number, y: number, excludeId?: string): string | undefined {
		const pad = 8;
		for (const [id, node] of this._nodes) {
			if (id === excludeId) {
				continue;
			}
			const b = node.bbox;
			if (x >= b.x - pad && x <= b.x + b.width + pad && y >= b.y - pad && y <= b.y + b.height + pad) {
				return id;
			}
		}
		return undefined;
	}

	private readonly _onWindowBlur = (): void => {
		this._closeInlineEditor(true);
		if (this._selection || this._hoveredNodeId) {
			this._selection = undefined;
			this._hoveredNodeId = undefined;
			this._renderOverlay();
		}
	};

	private readonly _onKeyDown = (e: KeyboardEvent): void => {
		if (this._isReadOnly() || this._inlineEditor || !this._doc) {
			return;
		}
		// Let focused controls inside the floating action pill (or any button/input) handle their own keyboard activation.
		const target = e.target as Element | null;
		if (target?.closest('.mme-edge-pill, button, input, textarea')) {
			if (e.key === 'Escape' && this._selection) {
				this._selection = undefined;
				this._container?.focus({ preventScroll: true });
				this._renderOverlay();
			}
			return;
		}
		// Keyboard navigation across nodes and edges when the diagram container is focused.
		if (e.key === 'ArrowRight' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
			if (this._container && (document.activeElement === this._container || this._selection)) {
				e.preventDefault();
				this._stepSelection(e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : -1);
			}
			return;
		}
		if (!this._selection) {
			return;
		}
		if (e.key === 'Escape') {
			this._selection = undefined;
			this._renderOverlay();
			return;
		}
		if (e.key === 'Enter' || e.key === 'F2') {
			e.preventDefault();
			if (this._selection.kind === 'node') {
				this._openNodeLabelEditor(this._selection.id);
			} else {
				this._openEdgeLabelEditor(this._selection.index);
			}
			return;
		}
		if ((e.key === 'N' || e.key === 'n') && e.shiftKey && this._selection.kind === 'node') {
			e.preventDefault();
			const { nodeId, edits } = addNodeAndEdge(this._doc, this._selection.id, 'New Node');
			this._selection = { kind: 'node', id: nodeId };
			this._host.applyEdits(edits);
			return;
		}
		if (e.key === 'Delete' || e.key === 'Backspace') {
			if (this._selection.kind === 'edge') {
				const edits = removeEdge(this._doc, this._selection.index);
				if (edits.length > 0) {
					e.preventDefault();
					this._selection = undefined;
					this._host.applyEdits(edits);
				}
			} else if (this._selection.kind === 'node') {
				const edits = removeNode(this._doc, this._selection.id);
				if (edits.length > 0) {
					e.preventDefault();
					this._selection = undefined;
					this._host.applyEdits(edits);
				}
			}
		}
	};

	private _stepSelection(delta: 1 | -1): void {
		const items: SelectionTarget[] = [
			...[...this._nodes.keys()].map(id => ({ kind: 'node' as const, id })),
			...[...this._edges.keys()].map(index => ({ kind: 'edge' as const, index })),
		];
		if (items.length === 0) {
			return;
		}
		const currentIdx = this._selection
			? items.findIndex(item => item.kind === this._selection!.kind
				&& (item.kind === 'node' ? item.id === (this._selection as { id: string }).id : item.index === (this._selection as { index: number }).index))
			: -1;
		const nextIdx = currentIdx === -1
			? (delta > 0 ? 0 : items.length - 1)
			: (currentIdx + delta + items.length) % items.length;
		this._selection = items[nextIdx];
		this._renderOverlay();
		this._announceSelection();
	}

	private _announceSelection(): void {
		if (!this._liveRegion || !this._doc) {
			return;
		}
		if (!this._selection) {
			this._liveRegion.textContent = '';
			return;
		}
		if (this._selection.kind === 'node') {
			const node = this._doc.nodes.get(this._selection.id);
			this._liveRegion.textContent = node
				? `Node ${node.label}. Press Enter to edit label, Shift+N to add connected node, Delete to remove.`
				: '';
		} else {
			const edge = this._doc.edges[this._selection.index];
			if (edge) {
				const labelPart = edge.label ? `, label ${edge.label}` : '';
				this._liveRegion.textContent = `Edge from ${edge.fromId} to ${edge.toId}${labelPart}. Press Enter to edit label, Delete to remove.`;
			}
		}
	}

	private _openNodeLabelEditor(nodeId: string): void {
		if (!this._doc || !this._svg || !this._floatingLayer) {
			return;
		}
		const node = this._nodes.get(nodeId);
		const astNode = this._doc.nodes.get(nodeId);
		if (!node || !astNode) {
			return;
		}

		const rect = node.el.getBoundingClientRect();
		const containerRect = this._floatingLayer.getBoundingClientRect();
		this._mountInlineEditor(
			astNode.label,
			rect.left - containerRect.left + rect.width / 2,
			rect.top - containerRect.top + rect.height / 2,
			Math.max(110, rect.width + 16),
			`Edit label for node ${astNode.label}`,
			value => {
				if (!this._doc || value === astNode.label || !value.trim()) {
					return;
				}
				const edits = editNodeLabel(this._doc, nodeId, value.trim());
				if (edits.length > 0) {
					this._host.applyEdits(edits);
				}
			},
		);
	}

	private _openEdgeLabelEditor(edgeIndex: number): void {
		if (!this._doc || !this._svg || !this._floatingLayer) {
			return;
		}
		const edge = this._edges.get(edgeIndex);
		const astEdge = this._doc.edges[edgeIndex];
		if (!edge || !astEdge) {
			return;
		}

		const totalLen = edge.pathEl.getTotalLength();
		const mid = edge.pathEl.getPointAtLength(totalLen / 2);
		const screenPt = elementToClientPoint(edge.pathEl, mid.x, mid.y);
		const containerRect = this._floatingLayer.getBoundingClientRect();

		this._mountInlineEditor(
			astEdge.label ?? '',
			screenPt.x - containerRect.left,
			screenPt.y - containerRect.top,
			120,
			`Edit label for edge from ${astEdge.fromId} to ${astEdge.toId}`,
			value => {
				if (!this._doc || value.trim() === (astEdge.label ?? '')) {
					return;
				}
				const edits = editEdgeLabel(this._doc, edgeIndex, value);
				if (edits.length > 0) {
					this._host.applyEdits(edits);
				}
			},
			'Edge label…',
		);
	}

	private _mountInlineEditor(
		initialValue: string,
		centerX: number,
		centerY: number,
		width: number,
		ariaLabel: string,
		onCommit: (value: string) => void,
		placeholder?: string,
	): void {
		this._closeInlineEditor(false);
		if (!this._floatingLayer) {
			return;
		}

		const input = document.createElement('input');
		input.type = 'text';
		input.className = 'mme-inline-input';
		input.value = initialValue;
		input.setAttribute('aria-label', ariaLabel);
		if (placeholder) {
			input.placeholder = placeholder;
		}
		input.style.left = `${centerX}px`;
		input.style.top = `${centerY}px`;
		input.style.width = `${Math.round(width)}px`;

		let finished = false;
		const finish = (commit: boolean) => {
			if (finished) {
				return;
			}
			finished = true;
			const value = input.value;
			input.remove();
			if (this._inlineEditor === input) {
				this._inlineEditor = undefined;
			}
			if (commit) {
				onCommit(value);
			}
		};

		input.addEventListener('keydown', e => {
			e.stopPropagation();
			if (e.isComposing || e.keyCode === 229) {
				return;
			}
			if (e.key === 'Enter') {
				e.preventDefault();
				finish(true);
			} else if (e.key === 'Escape') {
				e.preventDefault();
				finish(false);
			}
		});
		input.addEventListener('blur', () => finish(true));
		input.addEventListener('pointerdown', e => e.stopPropagation());

		this._floatingLayer.appendChild(input);
		this._inlineEditor = input;
		window.getSelection()?.removeAllRanges();
		input.focus();
		input.select();
	}

	private _closeInlineEditor(commit: boolean): void {
		if (!this._inlineEditor) {
			return;
		}
		const input = this._inlineEditor;
		this._inlineEditor = undefined;
		if (commit) {
			input.blur();
		} else {
			input.remove();
		}
	}

	private _renderOverlay(): void {
		if (!this._overlaySvg || !this._svg || !this._doc) {
			return;
		}

		// Clear previous overlay graphics and action pill.
		this._overlaySvg.replaceChildren();
		this._dragOverlaySvg?.remove();
		this._dragOverlaySvg = undefined;
		this._actionPill?.remove();
		this._actionPill = undefined;

		// Update selected class on edges.
		for (const [idx, edge] of this._edges) {
			const selected = this._selection?.kind === 'edge' && this._selection.index === idx;
			edge.pathEl.classList.toggle('mme-edge-selected', selected);
		}

		// 1. Selection highlight for selected node.
		if (this._selection?.kind === 'node') {
			const node = this._nodes.get(this._selection.id);
			if (node) {
				this._appendNodeRing(node.bbox, 'mme-selection-ring');
			}
		}

		// 2. Connection ports on hovered or selected node (when not dragging).
		const portNodeId = !this._drag
			? (this._hoveredNodeId ?? (this._selection?.kind === 'node' ? this._selection.id : undefined))
			: undefined;
		if (portNodeId && !this._isReadOnly()) {
			const node = this._nodes.get(portNodeId);
			if (node) {
				this._appendNodePorts(node);
			}
		}

		// 3. Selected edge: source & target retarget handles (for non-chained edges) + subtle floating action pill.
		if (this._selection?.kind === 'edge' && !this._drag && !this._isReadOnly()) {
			const edge = this._edges.get(this._selection.index);
			const astEdge = this._doc.edges[this._selection.index];
			if (edge && astEdge) {
				if (!astEdge.isChained) {
					const totalLen = edge.pathEl.getTotalLength();
					const rawStart = edge.pathEl.getPointAtLength(0);
					const startPt = elementToSvgPoint(this._svg, edge.pathEl, rawStart.x, rawStart.y);
					const sourceHandle = document.createElementNS(SVG_NS, 'circle');
					sourceHandle.setAttribute('cx', String(startPt.x));
					sourceHandle.setAttribute('cy', String(startPt.y));
					sourceHandle.setAttribute('r', '5.5');
					sourceHandle.setAttribute('class', 'mme-retarget-source-handle');
					sourceHandle.dataset.mmeRetargetSourceEdge = String(edge.index);
					sourceHandle.setAttribute('title', 'Drag to move edge source');
					this._overlaySvg.appendChild(sourceHandle);

					const rawEnd = edge.pathEl.getPointAtLength(totalLen);
					const endPt = elementToSvgPoint(this._svg, edge.pathEl, rawEnd.x, rawEnd.y);
					const handle = document.createElementNS(SVG_NS, 'circle');
					handle.setAttribute('cx', String(endPt.x));
					handle.setAttribute('cy', String(endPt.y));
					handle.setAttribute('r', '6');
					handle.setAttribute('class', 'mme-retarget-handle');
					handle.dataset.mmeRetargetEdge = String(edge.index);
					handle.setAttribute('title', 'Drag to retarget edge');
					this._overlaySvg.appendChild(handle);
				}

				this._renderEdgeActionPill(edge, astEdge);
			}
		}

		// 4. Active drag rubber-band preview + target snap ring.
		// Render the drag line and `+ Node` ghost in a full-viewport overlay `<svg>` so dragging
		// outside a tightly-cropped Mermaid `<svg>` (e.g. a single-node diagram) is never clipped.
		if (this._drag && this._floatingLayer) {
			const { startX, startY, currentX, currentY, targetNodeId } = this._drag;
			const targetNode = targetNodeId ? this._nodes.get(targetNodeId) : undefined;
			let endSvgX = currentX;
			let endSvgY = currentY;
			if (targetNode) {
				endSvgX = targetNode.bbox.x + targetNode.bbox.width / 2;
				endSvgY = targetNode.bbox.y + targetNode.bbox.height / 2;
				this._appendNodeRing(targetNode.bbox, 'mme-drop-target-ring');
			}

			const startPt = elementToClientPoint(this._svg, startX, startY);
			const endPt = elementToClientPoint(this._svg, endSvgX, endSvgY);

			const dragOverlay = document.createElementNS(SVG_NS, 'svg');
			dragOverlay.setAttribute('class', 'mme-drag-overlay');
			this._floatingLayer.appendChild(dragOverlay);
			this._dragOverlaySvg = dragOverlay;

			const dx = endPt.x - startPt.x;
			const dy = endPt.y - startPt.y;
			const c1x = startPt.x + dx * 0.4;
			const c1y = startPt.y + dy * 0.1;
			const c2x = startPt.x + dx * 0.6;
			const c2y = endPt.y - dy * 0.1;
			const preview = document.createElementNS(SVG_NS, 'path');
			preview.setAttribute('d', `M ${startPt.x} ${startPt.y} C ${c1x} ${c1y}, ${c2x} ${c2y}, ${endPt.x} ${endPt.y}`);
			preview.setAttribute('class', targetNode ? 'mme-drag-line mme-drag-line-snapped' : 'mme-drag-line');
			dragOverlay.appendChild(preview);

			// Hint badge when dragging to empty space to create a new node.
			if (this._drag.kind === 'connect' && !targetNode && !this._findNodeAtPoint(currentX, currentY) && Math.hypot(dx, dy) > 24) {
				const ghostHalfW = 36;
				const ghostHalfH = 14;
				const ghostX = Math.max(ghostHalfW + 4, Math.min(Math.max(ghostHalfW + 4, window.innerWidth - ghostHalfW - 4), endPt.x));
				const ghostY = Math.max(ghostHalfH + 4, Math.min(Math.max(ghostHalfH + 4, window.innerHeight - ghostHalfH - 4), endPt.y));

				const ghost = document.createElementNS(SVG_NS, 'rect');
				ghost.setAttribute('x', String(ghostX - ghostHalfW));
				ghost.setAttribute('y', String(ghostY - ghostHalfH));
				ghost.setAttribute('width', String(ghostHalfW * 2));
				ghost.setAttribute('height', String(ghostHalfH * 2));
				ghost.setAttribute('rx', '5');
				ghost.setAttribute('class', 'mme-ghost-node');
				dragOverlay.appendChild(ghost);

				const ghostText = document.createElementNS(SVG_NS, 'text');
				ghostText.setAttribute('x', String(ghostX));
				ghostText.setAttribute('y', String(ghostY + 4));
				ghostText.setAttribute('text-anchor', 'middle');
				ghostText.setAttribute('class', 'mme-ghost-node-text');
				ghostText.textContent = '+ Node';
				dragOverlay.appendChild(ghostText);
			}
		}
	}

	private _appendNodeRing(bbox: DOMRect, className: string): void {
		if (!this._overlaySvg) {
			return;
		}
		const pad = 4;
		const rect = document.createElementNS(SVG_NS, 'rect');
		rect.setAttribute('x', String(bbox.x - pad));
		rect.setAttribute('y', String(bbox.y - pad));
		rect.setAttribute('width', String(bbox.width + pad * 2));
		rect.setAttribute('height', String(bbox.height + pad * 2));
		rect.setAttribute('rx', '6');
		rect.setAttribute('class', className);
		this._overlaySvg.appendChild(rect);
	}

	private _appendNodePorts(node: BoundNode): void {
		if (!this._overlaySvg) {
			return;
		}
		const b = node.bbox;
		const ports: readonly [number, number][] = [
			[b.x + b.width / 2, b.y],
			[b.x + b.width, b.y + b.height / 2],
			[b.x + b.width / 2, b.y + b.height],
			[b.x, b.y + b.height / 2],
		];
		for (const [cx, cy] of ports) {
			const circle = document.createElementNS(SVG_NS, 'circle');
			circle.setAttribute('cx', String(cx));
			circle.setAttribute('cy', String(cy));
			circle.setAttribute('r', '5');
			circle.setAttribute('class', 'mme-port');
			circle.dataset.mmePortNode = node.id;
			this._overlaySvg.appendChild(circle);
		}
	}

	private _renderEdgeActionPill(edge: BoundEdge, astEdge: FlowchartDocument['edges'][number]): void {
		if (!this._floatingLayer || !this._svg || !this._doc) {
			return;
		}
		const totalLen = edge.pathEl.getTotalLength();
		const mid = edge.pathEl.getPointAtLength(totalLen / 2);
		const screenPt = elementToClientPoint(edge.pathEl, mid.x, mid.y);
		const containerRect = this._floatingLayer.getBoundingClientRect();

		const pill = document.createElement('div');
		pill.className = 'mme-edge-pill';
		pill.addEventListener('pointerdown', e => e.stopPropagation());

		const addBtn = (text: string, title: string, active: boolean, onClick: () => void, options?: { danger?: boolean; toggle?: boolean }) => {
			const btn = document.createElement('button');
			btn.type = 'button';
			btn.className = `mme-pill-btn${active ? ' mme-pill-btn-active' : ''}${options?.danger ? ' mme-pill-btn-danger' : ''}`;
			btn.textContent = text;
			btn.title = title;
			btn.setAttribute('aria-label', title);
			if (options?.toggle) {
				btn.setAttribute('aria-pressed', String(active));
			}
			btn.addEventListener('click', e => {
				e.preventDefault();
				e.stopPropagation();
				onClick();
			});
			pill.appendChild(btn);
		};

		const operators: readonly { op: EdgeOperator; symbol: string; title: string }[] = [
			{ op: '-->', symbol: '\u2192', title: 'Solid arrow (-->)' },
			{ op: '-.->', symbol: '\u21e2', title: 'Dotted arrow (-.->)' },
			{ op: '==>', symbol: '\u21d2', title: 'Thick arrow (==>)' },
		];
		for (const { op, symbol, title } of operators) {
			addBtn(symbol, title, astEdge.operator === op, () => {
				if (!this._doc) { return; }
				const edits = changeEdgeOperator(this._doc, edge.index, op);
				if (edits.length > 0) {
					this._host.applyEdits(edits);
				}
			}, { toggle: true });
		}

		addBtn('Aa', 'Edit edge label (Double-click)', Boolean(astEdge.label), () => {
			this._openEdgeLabelEditor(edge.index);
		});

		if (!astEdge.isChained) {
			addBtn('×', 'Delete edge (Delete)', false, () => {
				if (!this._doc) { return; }
				const edits = removeEdge(this._doc, edge.index);
				if (edits.length > 0) {
					this._selection = undefined;
					this._host.applyEdits(edits);
				}
			}, { danger: true });
		}

		this._floatingLayer.appendChild(pill);

		// Position above the edge midpoint when there is room, otherwise flip below so it is never clipped.
		const margin = 4;
		const gap = 14;
		const pillW = pill.offsetWidth || 120;
		const pillH = pill.offsetHeight || 28;
		const relX = screenPt.x - containerRect.left;
		const relY = screenPt.y - containerRect.top;
		const viewW = Math.max(containerRect.width, document.documentElement.clientWidth);
		const viewH = Math.max(containerRect.height, document.documentElement.clientHeight);
		const clampedLeft = Math.max(margin + pillW / 2, Math.min(viewW - margin - pillW / 2, relX));
		const aboveTop = relY - gap - pillH;
		const belowTop = relY + gap;
		const clampedTop = aboveTop >= margin
			? aboveTop
			: Math.min(Math.max(margin, belowTop), Math.max(margin, viewH - margin - pillH));
		pill.style.left = `${Math.round(clampedLeft)}px`;
		pill.style.top = `${Math.round(clampedTop)}px`;

		this._actionPill = pill;
	}

	private _ensureStyles(): void {
		if (document.getElementById('mme-interactive-styles')) {
			return;
		}
		const style = document.createElement('style');
		style.id = 'mme-interactive-styles';
		style.textContent = `
			html.mme-interactive-doc, html.mme-interactive-doc body { user-select: none; }
			.mme-interactive-root { position: relative; user-select: none; outline: none; }
			.mme-interactive-root:focus-visible { outline: 1px solid var(--vscode-focusBorder, #007fd4); outline-offset: -1px; border-radius: 4px; }
			.mme-sr-only { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }
			.mme-node { cursor: pointer; }
			.mme-edge-hit { fill: none; stroke: transparent; stroke-width: 14px; cursor: pointer; pointer-events: stroke; }
			.mme-edge-label { cursor: pointer; }
			.mme-edge-selected { stroke: var(--vscode-focusBorder, #007fd4) !important; stroke-width: 2.5px !important; }
			.mme-selection-ring {
				fill: none;
				stroke: var(--vscode-focusBorder, #007fd4);
				stroke-width: 1.75px;
				stroke-dasharray: none;
				pointer-events: none;
			}
			.mme-drop-target-ring {
				fill: color-mix(in srgb, var(--vscode-focusBorder, #007fd4) 12%, transparent);
				stroke: var(--vscode-focusBorder, #007fd4);
				stroke-width: 2px;
				pointer-events: none;
			}
			.mme-port {
				fill: var(--vscode-editor-background, #ffffff);
				stroke: var(--vscode-focusBorder, #007fd4);
				stroke-width: 1.75px;
				cursor: crosshair;
				transition: r 100ms ease, fill 100ms ease;
			}
			.mme-port:hover {
				r: 6.5;
				fill: var(--vscode-focusBorder, #007fd4);
			}
			.mme-retarget-handle {
				fill: var(--vscode-focusBorder, #007fd4);
				stroke: var(--vscode-editor-background, #ffffff);
				stroke-width: 2px;
				cursor: grab;
			}
			.mme-retarget-handle:active { cursor: grabbing; }
			.mme-retarget-source-handle {
				fill: var(--vscode-editor-background, #ffffff);
				stroke: var(--vscode-focusBorder, #007fd4);
				stroke-width: 2px;
				cursor: grab;
			}
			.mme-retarget-source-handle:active { cursor: grabbing; }
			.mme-drag-line {
				fill: none;
				stroke: var(--vscode-focusBorder, #007fd4);
				stroke-width: 2px;
				stroke-dasharray: 5 4;
				pointer-events: none;
			}
			.mme-drag-line-snapped { stroke-dasharray: none; stroke-width: 2.25px; }
			.mme-ghost-node {
				fill: var(--vscode-editorWidget-background, #f3f3f3);
				stroke: var(--vscode-focusBorder, #007fd4);
				stroke-width: 1.25px;
				stroke-dasharray: 4 3;
				pointer-events: none;
			}
			.mme-ghost-node-text {
				fill: var(--vscode-foreground, #3b3b3b);
				font-size: 11px;
				font-family: var(--vscode-font-family, system-ui, sans-serif);
				pointer-events: none;
			}
			.mme-floating-layer {
				position: absolute;
				inset: 0;
				pointer-events: none;
				overflow: visible;
			}
			.mme-drag-overlay {
				position: fixed;
				inset: 0;
				width: 100%;
				height: 100%;
				pointer-events: none;
				overflow: visible;
				z-index: 10;
			}
			.mme-inline-input {
				position: absolute;
				transform: translate(-50%, -50%);
				pointer-events: auto;
				box-sizing: border-box;
				padding: 3px 8px;
				border-radius: 4px;
				border: 1.5px solid var(--vscode-focusBorder, #007fd4);
				background: var(--vscode-input-background, var(--vscode-editor-background, #ffffff));
				color: var(--vscode-input-foreground, var(--vscode-editor-foreground, #1f1f1f));
				font-family: var(--vscode-font-family, system-ui, sans-serif);
				font-size: 13px;
				text-align: center;
				outline: none;
				user-select: text;
				box-shadow: 0 2px 8px rgba(0, 0, 0, 0.18);
			}
			.mme-edge-pill {
				position: absolute;
				transform: translateX(-50%);
				pointer-events: auto;
				display: inline-flex;
				align-items: center;
				gap: 2px;
				padding: 2px 4px;
				border-radius: 6px;
				background: var(--vscode-editorWidget-background, #f8f8f8);
				border: 1px solid var(--vscode-editorWidget-border, rgba(128, 128, 128, 0.35));
				box-shadow: 0 2px 8px rgba(0, 0, 0, 0.16);
			}
			.mme-pill-btn {
				border: none;
				background: transparent;
				color: var(--vscode-editor-foreground, #333333);
				font-family: var(--vscode-font-family, system-ui, sans-serif);
				font-size: 12px;
				line-height: 1;
				padding: 4px 6px;
				border-radius: 4px;
				cursor: pointer;
			}
			.mme-pill-btn:hover {
				background: var(--vscode-toolbar-hoverBackground, rgba(128, 128, 128, 0.18));
			}
			.mme-pill-btn-active {
				background: var(--vscode-button-background, #007fd4);
				color: var(--vscode-button-foreground, #ffffff);
			}
			.mme-pill-btn-danger:hover {
				background: var(--vscode-errorForeground, #f14c4c);
				color: #ffffff;
			}
		`;
		document.head.appendChild(style);
	}
}

function extractNodeId(el: SVGGElement, doc: FlowchartDocument): string | undefined {
	const dataId = el.getAttribute('data-id');
	if (dataId && doc.nodes.has(dataId)) {
		return dataId;
	}
	// Mermaid 12 emits `<diagramId>-flowchart-<nodeId>-<n>` (or `flowchart-<nodeId>-<n>`).
	const match = /(?:^|-)flowchart-(.+)-\d+$/.exec(el.id);
	if (match && doc.nodes.has(match[1])) {
		return match[1];
	}
	return undefined;
}

function matchesEdgeDataId(dataId: string, fromId: string, toId: string): boolean {
	// Mermaid 12 emits `L_<fromId>_<toId>_<n>` (where `<n>` may be non-contiguous across parallel links).
	const prefix = `L_${fromId}_${toId}_`;
	if (!dataId.startsWith(prefix)) {
		return false;
	}
	return /^\d+$/.test(dataId.slice(prefix.length));
}

function getSvgElementBox(svg: SVGSVGElement, el: SVGGraphicsElement): DOMRect {
	const screenRect = el.getBoundingClientRect();
	const topLeft = clientToSvgPoint(svg, screenRect.left, screenRect.top);
	const bottomRight = clientToSvgPoint(svg, screenRect.right, screenRect.bottom);
	return new DOMRect(topLeft.x, topLeft.y, bottomRight.x - topLeft.x, bottomRight.y - topLeft.y);
}

function clientToSvgPoint(svg: SVGSVGElement, clientX: number, clientY: number): { x: number; y: number } {
	const ctm = svg.getScreenCTM();
	if (!ctm) {
		return { x: clientX, y: clientY };
	}
	const pt = new DOMPoint(clientX, clientY).matrixTransform(ctm.inverse());
	return { x: pt.x, y: pt.y };
}

function elementToClientPoint(el: SVGGraphicsElement, localX: number, localY: number): { x: number; y: number } {
	const ctm = el.getScreenCTM();
	if (!ctm) {
		return { x: localX, y: localY };
	}
	const pt = new DOMPoint(localX, localY).matrixTransform(ctm);
	return { x: pt.x, y: pt.y };
}

function elementToSvgPoint(svg: SVGSVGElement, el: SVGGraphicsElement, localX: number, localY: number): { x: number; y: number } {
	const screenPt = elementToClientPoint(el, localX, localY);
	return clientToSvgPoint(svg, screenPt.x, screenPt.y);
}

function getRelativeSvgTransform(svg: SVGSVGElement, el: SVGGraphicsElement): string | undefined {
	const svgCtm = svg.getScreenCTM();
	const elCtm = el.getScreenCTM();
	if (!svgCtm || !elCtm) {
		return el.getAttribute('transform') ?? el.parentElement?.getAttribute('transform') ?? undefined;
	}
	const m = svgCtm.inverse().multiply(elCtm);
	if (m.a === 1 && m.b === 0 && m.c === 0 && m.d === 1 && m.e === 0 && m.f === 0) {
		return undefined;
	}
	return `matrix(${m.a} ${m.b} ${m.c} ${m.d} ${m.e} ${m.f})`;
}
