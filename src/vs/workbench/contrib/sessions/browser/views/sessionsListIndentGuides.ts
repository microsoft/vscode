/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { isHTMLElement } from '../../../../../base/browser/dom.js';
import { ITreeNode, ITreeRenderer } from '../../../../../base/browser/ui/tree/tree.js';

/** How a Sessions list row steps in below its header. Mirrors the row margins in `sessionsList.css`. */
export const enum SessionRowIndent {
	/** A section or custom group header, or a row outside sections, which steps in by its group depth only. */
	Header,
	/** A row within a section or group, which `sessions.list.indentItems` steps in by one more level. */
	Item,
	/** A comparison's header, attempts and their chats, which `sessions.list.indentItems` steps in by at least one level. */
	Comparison,
}

/** How many custom groups deep a Sessions list row is nested, and how it steps in below its header. */
export interface ISessionRowIndent {
	readonly depth: number;
	readonly indent: SessionRowIndent;
}

/** The parts of the tree that tell which row the list shows below a row. */
export interface ISessionsListIndentGuidesTree<T> {
	hasElement(element: T): boolean;
	getNode(element: T | null): ITreeNode<T | null, unknown>;
	getParentElement(element: T | null): T | null;
	getSelection(): readonly (T | null)[];
}

interface IIndentGuidesTemplate<TTemplateData> {
	readonly row: HTMLElement | null;
	/** The tree's element of the row that holds the row's guides. */
	readonly indent: HTMLElement | undefined;
	readonly templateData: TTemplateData;
}

interface IRenderedRow<T> {
	readonly element: T;
	readonly indent: HTMLElement | undefined;
}

/** The tree renders the indent, which holds a row's guides, before the twistie and the contents of the row. */
function getIndentElement(contents: HTMLElement): HTMLElement | undefined {
	const indent = contents.parentElement?.firstElementChild;
	return isHTMLElement(indent) && indent.classList.contains('monaco-tl-indent') ? indent : undefined;
}

/** How many guides a row draws without and with `sessions.list.indentItems`: one for each level it steps in by. */
interface IGuideCounts {
	readonly guides: number;
	readonly indented: number;
}

const NO_GUIDES: IGuideCounts = { guides: 0, indented: 0 };

const COLORED_GUIDE_CLASS = 'session-indent-guide-colored';
const SELECTED_GUIDE_CLASS = 'session-indent-guide-selected';
const GUIDE_COLOR_PROPERTY = '--session-indent-guide-color';

function getGuideCounts({ depth, indent }: ISessionRowIndent): IGuideCounts {
	return {
		guides: depth,
		indented: indent === SessionRowIndent.Item ? depth + 1 : indent === SessionRowIndent.Comparison ? Math.max(depth, 1) : depth,
	};
}

function setRowProperty(row: HTMLElement, name: string, value: number): void {
	const text = String(value);
	if (row.style.getPropertyValue(name) !== text) {
		row.style.setProperty(name, text);
	}
}

/**
 * Limits the tree indent guides of each Sessions list row to the levels that
 * the row steps in by, both with and without `sessions.list.indentItems`, so
 * that a header's guide runs only beside the rows indented below it and never
 * through a row's icon.
 *
 * Spaced rows also draw their guides through the gap below them, but only the
 * guides that the row below draws too, so that a group's guide ends at its
 * last row instead of sticking out below it. The row below comes from the
 * tree. Rows can be added, removed or collapsed below a row without rendering
 * it again, so call {@link refresh} after the tree changes.
 *
 * Colored headers draw a subdued guide, except for the closest header of the
 * selected row. Call {@link refreshSelection} after selection changes, and
 * {@link refresh} when the tree recreates guides without rendering the row again.
 */
export class SessionsListIndentGuides<T> {

	/** The rendered rows, including sticky rows, and the element that each shows. */
	private readonly renderedRows = new Map<HTMLElement, IRenderedRow<T>>();

	/**
	 * @param getHeaderGuideColor the CSS color of the guide that a header draws beside the rows below it, if it has one
	 */
	constructor(
		private readonly getRowIndent: (element: T) => ISessionRowIndent,
		private readonly getTree: () => ISessionsListIndentGuidesTree<T>,
		private readonly getHeaderGuideColor: (header: T) => string | undefined,
		private readonly isGuideHeader: (element: T) => boolean,
	) { }

	getElement(row: HTMLElement): T | undefined {
		return this.renderedRows.get(row)?.element;
	}

	/** Wraps a renderer of the tree so that the rows it renders draw their indent guides. */
	wrapRenderer<TFilterData, TTemplateData>(renderer: ITreeRenderer<T, TFilterData, TTemplateData>): ITreeRenderer<T, TFilterData, IIndentGuidesTemplate<TTemplateData>> {
		return {
			templateId: renderer.templateId,
			rowClassName: renderer.rowClassName,
			onDidChangeTwistieState: renderer.onDidChangeTwistieState,
			renderTemplate: container => ({ row: container.closest<HTMLElement>('.monaco-list-row'), indent: getIndentElement(container), templateData: renderer.renderTemplate(container) }),
			renderElement: (node, index, template, details) => {
				if (template.row) {
					const rendered = { element: node.element, indent: template.indent };
					this.renderedRows.set(template.row, rendered);
					this.updateRow(template.row, rendered, this.getSelectedHeader());
				}
				renderer.renderElement(node, index, template.templateData, details);
			},
			disposeElement: (node, index, template, details) => {
				if (template.row) {
					this.renderedRows.delete(template.row);
				}
				renderer.disposeElement?.(node, index, template.templateData, details);
			},
			disposeTemplate: template => renderer.disposeTemplate(template.templateData),
			renderTwistie: renderer.renderTwistie && ((element, twistieElement) => renderer.renderTwistie?.(element, twistieElement) ?? false),
		};
	}

	/** Updates the geometry and color of guides on rows already rendered. */
	refresh(): void {
		const selectedHeader = this.getSelectedHeader();
		for (const [row, rendered] of this.renderedRows) {
			this.updateRow(row, rendered, selectedHeader);
		}
	}

	/** Moves the full-opacity guide to the closest header of the selected row. */
	refreshSelection(): void {
		const selectedHeader = this.getSelectedHeader();
		for (const { element, indent } of this.renderedRows.values()) {
			if (indent) {
				this.updateGuideColors(indent, element, selectedHeader);
			}
		}
	}

	private getSelectedHeader(): T | null {
		const tree = this.getTree();
		for (let element: T | null = tree.getSelection()[0] ?? null; element !== null && tree.hasElement(element); element = tree.getParentElement(element)) {
			if (this.isGuideHeader(element)) {
				return element;
			}
		}
		return null;
	}

	private updateRow(row: HTMLElement, { element, indent }: IRenderedRow<T>, selectedHeader: T | null): void {
		const guides = getGuideCounts(this.getRowIndent(element));
		const next = this.getNextRowElement(element);
		const nextGuides = next === undefined ? NO_GUIDES : getGuideCounts(this.getRowIndent(next));
		setRowProperty(row, '--session-indent-guides', guides.guides);
		setRowProperty(row, '--session-indent-guides-indented', guides.indented);
		setRowProperty(row, '--session-indent-guides-below', Math.min(guides.guides, nextGuides.guides));
		setRowProperty(row, '--session-indent-guides-below-indented', Math.min(guides.indented, nextGuides.indented));
		if (indent) {
			this.updateGuideColors(indent, element, selectedHeader);
		}
	}

	/**
	 * Keeps each guide with its tree owner, hiding ancestors flattened behind a
	 * closer owner at the same presentation depth so color and activation agree.
	 */
	private updateGuideColors(indent: HTMLElement, element: T, selectedHeader: T | null): void {
		const guides = indent.children;
		if (!guides.length) {
			return;
		}
		const tree = this.getTree();
		if (!tree.hasElement(element)) {
			return;
		}
		const levels = new Set<number>();
		let header = tree.getParentElement(element);
		for (let level = guides.length - 1; level >= 0 && header !== null; level--, header = tree.getParentElement(header)) {
			const guide = guides[level];
			if (!isHTMLElement(guide)) {
				continue;
			}
			const depth = getGuideCounts(this.getRowIndent(header)).indented;
			guide.style.display = levels.has(depth) ? 'none' : '';
			levels.add(depth);
			const color = this.getHeaderGuideColor(header);
			guide.classList.toggle(COLORED_GUIDE_CLASS, color !== undefined);
			guide.classList.toggle(SELECTED_GUIDE_CLASS, color !== undefined && header === selectedHeader);
			if (color === undefined) {
				guide.style.removeProperty(GUIDE_COLOR_PROPERTY);
			} else if (guide.style.getPropertyValue(GUIDE_COLOR_PROPERTY) !== color) {
				guide.style.setProperty(GUIDE_COLOR_PROPERTY, color);
			}
		}
	}

	/** The element of the row that the list shows below the row of `element`, if any. */
	private getNextRowElement(element: T): T | undefined {
		const tree = this.getTree();
		if (!tree.hasElement(element)) {
			return undefined;
		}
		// An expanded row is followed by its first child that the filter shows.
		const node = tree.getNode(element);
		if (!node.collapsed) {
			const child = node.children.find(child => child.visible);
			if (child?.element) {
				return child.element;
			}
		}
		// Otherwise by the next shown sibling of the row, or of its closest ancestor that has one.
		for (let current: T | null = element; current !== null;) {
			const parent = tree.getParentElement(current);
			const siblings = tree.getNode(parent).children;
			for (let index = siblings.findIndex(sibling => sibling.element === current) + 1; index > 0 && index < siblings.length; index++) {
				const sibling = siblings[index];
				if (sibling.visible && sibling.element) {
					return sibling.element;
				}
			}
			current = parent;
		}
		return undefined;
	}
}
