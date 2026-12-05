/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/** A 0-based byte/code-unit span in the Mermaid source string. */
export interface SourceSpan {
	readonly offset: number;
	readonly length: number;
}

/** A minimal text replacement compatible with `@vscode/web-editors` `stringEdits`. */
export interface StringEdit {
	readonly offset: number;
	readonly length: number;
	readonly newText: string;
}

export type EdgeOperator = '-->' | '---' | '-.->' | '-.-' | '==>' | '===';

export interface FlowchartNodeDecl {
	readonly id: string;
	readonly idSpan: SourceSpan;
	readonly shapeOpen?: string;
	readonly shapeClose?: string;
	/** Span of the inner label text (between shape delimiters, excluding outer quotes if quoted). */
	readonly labelSpan?: SourceSpan;
	/** Span of the raw label content including quotes (between shape delimiters). */
	readonly rawLabelSpan?: SourceSpan;
	readonly label: string;
	readonly fullDeclSpan: SourceSpan;
}

export interface FlowchartNodeAst {
	readonly id: string;
	readonly label: string;
	readonly declarations: readonly FlowchartNodeDecl[];
}

export interface FlowchartEdgeAst {
	/** 0-based edge index matching Mermaid's emitted edge order (`L_<from>_<to>_<index>`). */
	readonly index: number;
	readonly fromId: string;
	readonly toId: string;
	readonly fromSpan: SourceSpan;
	/** Full source node declaration span (e.g. `Source[Markdown Source]`). */
	readonly fromFullDeclSpan: SourceSpan;
	/** True when this edge's source token carries a shape/label declaration. */
	readonly fromCarriesShape: boolean;
	readonly operator: string;
	readonly operatorSpan: SourceSpan;
	readonly toSpan: SourceSpan;
	/** Full target node declaration span (e.g. `Render[Render SVG]`). */
	readonly toFullDeclSpan: SourceSpan;
	/** True when this edge's target token carries a shape/label declaration. */
	readonly toCarriesShape: boolean;
	/**
	 * For `A -->|text| B`: `labelStyle: 'pipe'`, `labelContainerSpan` covers `|text|`, `labelSpan` covers `text`.
	 * For `A -- text --> B`: `labelStyle: 'inline'`, `labelContainerSpan` covers `-- text -->`, `labelSpan` covers `text`.
	 * When absent, the edge has no label.
	 */
	readonly labelStyle?: 'pipe' | 'inline';
	readonly labelSpan?: SourceSpan;
	readonly labelContainerSpan?: SourceSpan;
	readonly label?: string;
	/** Span of the full line (including trailing newline if present) when this edge is the sole edge on its line. */
	readonly lineSpan: SourceSpan;
	/** True when the line contains chained edges (`A --> B --> C`) or `&` fan-out. */
	readonly isChained: boolean;
}

export interface FlowchartDocument {
	readonly source: string;
	readonly direction: 'TB' | 'TD' | 'BT' | 'RL' | 'LR';
	readonly nodes: ReadonlyMap<string, FlowchartNodeAst>;
	readonly edges: readonly FlowchartEdgeAst[];
	readonly defaultIndent: string;
	/** Offset where a new top-level statement can be appended cleanly. */
	readonly appendOffset: number;
}

const HEADER_RE = /^\s*(?:flowchart|graph)(?:\s+(TB|TD|BT|RL|LR))?\s*(?:%%.*)?$/;

const SKIP_LINE_RE = /^\s*(?:$|%%|subgraph\b|end\b|direction\b|classDef\b|class\b|style\b|click\b|accTitle\b|accDescr\b)/;

/** Positional `linkStyle` directives depend on numeric edge indices; decline interactive editing to avoid breaking them. */
const UNSUPPORTED_DIRECTIVE_RE = /^\s*linkStyle\b/;

/** Standard arrow/link operators ordered longest-first (plain strings, avoiding regex literals with HTML comment markers). */
const EDGE_OPERATORS: readonly string[] = [
	'<-->',
	'<==>',
	'<-.->',
	'-.->',
	'-.-',
	'===>',
	'==>',
	'===',
	'--->',
	'-->',
	'---',
	'--o',
	'--x',
	'o--o',
	'x--x',
	'~~~',
];

/** Hyphen-led operators that terminate a preceding node ID even without whitespace (e.g. `A-->B`). */
const HYPHEN_EDGE_PREFIXES: readonly string[] = [
	'-.->',
	'-.-',
	'--->',
	'-->',
	'---',
	'--o',
	'--x',
	'-. ',
	'-- ',
];

/** Shape delimiter pairs ordered longest-first so `([` matches before `(`. */
const SHAPE_DELIMITERS: readonly (readonly [string, string])[] = [
	['(((', ')))'],
	['([', '])'],
	['[[', ']]'],
	['[(', ')]'],
	['((', '))'],
	['{{', '}}'],
	['[/', '/]'],
	['[\\', '\\]'],
	['[/', '\\]'],
	['[\\', '/]'],
	['[', ']'],
	['(', ')'],
	['{', '}'],
	['>', ']'],
];

/**
 * Parses a Mermaid `flowchart` or `graph` diagram into a span-preserving AST.
 * Returns `undefined` for non-flowchart diagrams (e.g. `sequenceDiagram`, `mindmap`).
 */
export function parseFlowchart(source: string): FlowchartDocument | undefined {
	let offset = 0;

	// Skip optional YAML frontmatter (`---\n...\n---`).
	if (source.startsWith('---')) {
		const fmEnd = source.indexOf('\n---', 3);
		if (fmEnd !== -1) {
			const afterEnd = source.indexOf('\n', fmEnd + 4);
			offset = afterEnd === -1 ? source.length : afterEnd + 1;
		}
	}

	// Find the flowchart/graph header line.
	let direction: FlowchartDocument['direction'] = 'TB';
	let headerFound = false;
	while (offset < source.length) {
		const lineEnd = findLineEnd(source, offset);
		const line = source.slice(offset, lineEnd);
		const nextOffset = advancePastNewline(source, lineEnd);
		const trimmed = line.trim();
		if (!trimmed || trimmed.startsWith('%%')) {
			offset = nextOffset;
			continue;
		}
		const match = HEADER_RE.exec(line);
		if (!match) {
			return undefined;
		}
		direction = (match[1] as FlowchartDocument['direction'] | undefined) ?? 'TB';
		headerFound = true;
		offset = nextOffset;
		break;
	}

	if (!headerFound) {
		return undefined;
	}

	const nodeDecls = new Map<string, FlowchartNodeDecl[]>();
	const edges: FlowchartEdgeAst[] = [];
	const indentCounts = new Map<string, number>();

	const recordNode = (decl: FlowchartNodeDecl) => {
		let list = nodeDecls.get(decl.id);
		if (!list) {
			list = [];
			nodeDecls.set(decl.id, list);
		}
		list.push(decl);
	};

	while (offset < source.length) {
		const lineStart = offset;
		const lineEnd = findLineEnd(source, offset);
		const nextOffset = advancePastNewline(source, lineEnd);
		const line = source.slice(lineStart, lineEnd);
		offset = nextOffset;

		if (UNSUPPORTED_DIRECTIVE_RE.test(line)) {
			return undefined;
		}
		if (SKIP_LINE_RE.test(line)) {
			continue;
		}

		const indentMatch = /^([ \t]+)/.exec(line);
		if (indentMatch) {
			indentCounts.set(indentMatch[1], (indentCounts.get(indentMatch[1]) ?? 0) + 1);
		}

		// Strip trailing `%%` comment (outside quotes).
		const effectiveEnd = findCommentStart(source, lineStart, lineEnd);
		const lineSpan: SourceSpan = { offset: lineStart, length: nextOffset - lineStart };

		if (!parseStatement(source, lineStart, effectiveEnd, lineSpan, recordNode, edges)) {
			return undefined;
		}
	}

	const nodes = new Map<string, FlowchartNodeAst>();
	for (const [id, declarations] of nodeDecls) {
		// Mermaid displays the last labeled declaration for a node.
		const withLabel = findLast(declarations, d => d.labelSpan !== undefined);
		nodes.set(id, {
			id,
			label: withLabel ? withLabel.label : id,
			declarations,
		});
	}

	let defaultIndent = '  ';
	let bestCount = 0;
	for (const [indent, count] of indentCounts) {
		if (count > bestCount) {
			bestCount = count;
			defaultIndent = indent;
		}
	}

	// Append right after the last non-whitespace line (keeping trailing newline neat).
	let appendOffset = source.length;
	while (appendOffset > 0 && (source[appendOffset - 1] === ' ' || source[appendOffset - 1] === '\t')) {
		appendOffset--;
	}

	return {
		source,
		direction,
		nodes,
		edges,
		defaultIndent,
		appendOffset,
	};
}

function parseStatement(
	source: string,
	start: number,
	end: number,
	lineSpan: SourceSpan,
	recordNode: (decl: FlowchartNodeDecl) => void,
	edges: FlowchartEdgeAst[],
): boolean {
	let pos = skipSpaces(source, start, end);
	if (pos >= end) {
		return true;
	}

	const firstNode = readNodeDecl(source, pos, end);
	if (!firstNode) {
		return false;
	}
	recordNode(firstNode.decl);
	pos = firstNode.nextPos;

	const lineEdges: FlowchartEdgeAst[] = [];
	let currentFrom = firstNode.decl;

	while (pos < end) {
		pos = skipSpaces(source, pos, end);
		if (pos >= end) {
			break;
		}
		if (source[pos] === ';') {
			// Allow a single trailing semicolon, but decline multi-statement lines (`A --> B; C --> D`).
			const afterSemi = skipSpaces(source, pos + 1, end);
			return afterSemi >= end && finishLineEdges(lineEdges, edges);
		}
		if (source[pos] === '&') {
			// Fan-out syntax (`A --> B & C`) is not expanded; decline interactive binding for the diagram.
			return false;
		}

		const edgeOp = readEdgeOperator(source, pos, end);
		if (!edgeOp) {
			return false;
		}
		pos = skipSpaces(source, edgeOp.nextPos, end);

		const targetNode = readNodeDecl(source, pos, end);
		if (!targetNode) {
			return false;
		}
		recordNode(targetNode.decl);
		pos = targetNode.nextPos;

		lineEdges.push({
			index: edges.length + lineEdges.length,
			fromId: currentFrom.id,
			toId: targetNode.decl.id,
			fromSpan: currentFrom.idSpan,
			fromFullDeclSpan: currentFrom.fullDeclSpan,
			fromCarriesShape: currentFrom.shapeOpen !== undefined,
			operator: edgeOp.operator,
			operatorSpan: edgeOp.operatorSpan,
			toSpan: targetNode.decl.idSpan,
			toFullDeclSpan: targetNode.decl.fullDeclSpan,
			toCarriesShape: targetNode.decl.shapeOpen !== undefined,
			labelStyle: edgeOp.labelStyle,
			labelSpan: edgeOp.labelSpan,
			labelContainerSpan: edgeOp.labelContainerSpan,
			label: edgeOp.label,
			lineSpan,
			isChained: false,
		});

		currentFrom = targetNode.decl;
	}

	return finishLineEdges(lineEdges, edges);
}

function finishLineEdges(lineEdges: readonly FlowchartEdgeAst[], edges: FlowchartEdgeAst[]): boolean {
	const isChained = lineEdges.length > 1;
	for (const edge of lineEdges) {
		edges.push(isChained ? { ...edge, isChained: true } : edge);
	}
	return true;
}

function readNodeDecl(source: string, start: number, end: number): { decl: FlowchartNodeDecl; nextPos: number } | undefined {
	let pos = start;
	if (pos >= end || !isNodeIdStart(source[pos])) {
		return undefined;
	}
	while (pos < end && isNodeIdChar(source[pos])) {
		if (source[pos] === '-' && startsWithHyphenEdgeOperator(source, pos, end)) {
			break;
		}
		pos++;
	}
	const idSpan: SourceSpan = { offset: start, length: pos - start };
	const id = source.slice(start, pos);

	// Check for optional shape + label immediately following the node id.
	for (const [open, close] of SHAPE_DELIMITERS) {
		if (!source.startsWith(open, pos) || pos + open.length > end) {
			continue;
		}
		const contentStart = pos + open.length;
		const closeIdx = findClosingDelimiter(source, contentStart, end, close);
		if (closeIdx === -1) {
			continue;
		}
		const rawLabel = source.slice(contentStart, closeIdx);
		const rawLabelSpan: SourceSpan = { offset: contentStart, length: closeIdx - contentStart };
		const trimmed = rawLabel.trim();
		let label = rawLabel;
		let labelSpan: SourceSpan = rawLabelSpan;
		if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
			const qStart = rawLabel.indexOf('"') + 1;
			const qEnd = rawLabel.lastIndexOf('"');
			label = rawLabel.slice(qStart, qEnd);
			labelSpan = { offset: contentStart + qStart, length: qEnd - qStart };
		}
		const afterClose = closeIdx + close.length;
		// Consume optional `:::className` suffix.
		const fullEnd = skipClassSuffix(source, afterClose, end);
		return {
			decl: {
				id,
				idSpan,
				shapeOpen: open,
				shapeClose: close,
				labelSpan,
				rawLabelSpan,
				label,
				fullDeclSpan: { offset: start, length: fullEnd - start },
			},
			nextPos: fullEnd,
		};
	}

	const fullEnd = skipClassSuffix(source, pos, end);
	return {
		decl: {
			id,
			idSpan,
			label: id,
			fullDeclSpan: { offset: start, length: fullEnd - start },
		},
		nextPos: fullEnd,
	};
}

interface ParsedEdgeOp {
	readonly operator: string;
	readonly operatorSpan: SourceSpan;
	readonly labelStyle?: 'pipe' | 'inline';
	readonly labelSpan?: SourceSpan;
	readonly labelContainerSpan?: SourceSpan;
	readonly label?: string;
	readonly nextPos: number;
}

function readEdgeOperator(source: string, start: number, end: number): ParsedEdgeOp | undefined {
	const slice = source.slice(start, end);

	// 1. Inline label forms: `-- text -->`, `-- text ---`, `-. text .->`, `== text ==>`
	const inlineForms: readonly { open: string; close: string; canonicalOp: EdgeOperator }[] = [
		{ open: '-- ', close: ' -->', canonicalOp: '-->' },
		{ open: '-- ', close: ' ---', canonicalOp: '---' },
		{ open: '-. ', close: ' .->', canonicalOp: '-.->' },
		{ open: '== ', close: ' ==>', canonicalOp: '==>' },
	];
	for (const { open, close, canonicalOp } of inlineForms) {
		if (!slice.startsWith(open)) {
			continue;
		}
		const closeIdx = slice.indexOf(close, open.length);
		if (closeIdx > open.length) {
			const raw = slice.slice(open.length, closeIdx);
			const trimmed = raw.trim();
			if (trimmed.length > 0) {
				const leadWs = raw.indexOf(trimmed);
				const fullLen = closeIdx + close.length;
				return {
					operator: canonicalOp,
					operatorSpan: { offset: start, length: fullLen },
					labelStyle: 'inline',
					labelSpan: { offset: start + open.length + leadWs, length: trimmed.length },
					labelContainerSpan: { offset: start, length: fullLen },
					label: unquote(trimmed),
					nextPos: start + fullLen,
				};
			}
		}
	}

	// 2. Standard arrow/link operators, longest first.
	const opText = EDGE_OPERATORS.find(op => slice.startsWith(op));
	if (!opText) {
		return undefined;
	}
	const operatorSpan: SourceSpan = { offset: start, length: opText.length };
	const pos = start + opText.length;

	// Check for optional `|label|` immediately after operator (allowing optional whitespace).
	const afterOpSpaces = skipSpaces(source, pos, end);
	if (afterOpSpaces < end && source[afterOpSpaces] === '|') {
		const pipeClose = findClosingPipe(source, afterOpSpaces + 1, end);
		if (pipeClose !== -1) {
			const rawLabel = source.slice(afterOpSpaces + 1, pipeClose);
			return {
				operator: opText,
				operatorSpan,
				labelStyle: 'pipe',
				labelSpan: { offset: afterOpSpaces + 1, length: rawLabel.length },
				labelContainerSpan: { offset: afterOpSpaces, length: pipeClose + 1 - afterOpSpaces },
				label: unquote(rawLabel.trim()),
				nextPos: pipeClose + 1,
			};
		}
	}

	return {
		operator: opText,
		operatorSpan,
		nextPos: pos,
	};
}

/**
 * Generates minimal edits to update a node's display label.
 * If the node already has a shape declaration (`A[Old]`), replaces its last labeled declaration in place
 * (matching Mermaid's last-declaration-wins rendering).
 * If it is a bare node (`A`), turns its first occurrence into `A[New Label]`.
 */
export function editNodeLabel(doc: FlowchartDocument, nodeId: string, newLabel: string): readonly StringEdit[] {
	const node = doc.nodes.get(nodeId);
	if (!node || node.declarations.length === 0) {
		return [];
	}

	const formatted = formatNodeLabel(newLabel);
	const withShape = findLast(node.declarations, d => d.rawLabelSpan !== undefined);
	if (withShape?.rawLabelSpan) {
		return [{
			offset: withShape.rawLabelSpan.offset,
			length: withShape.rawLabelSpan.length,
			newText: formatted,
		}];
	}

	const first = node.declarations[0];
	return [{
		offset: first.idSpan.offset + first.idSpan.length,
		length: 0,
		newText: `[${formatted}]`,
	}];
}

/**
 * Generates minimal edits to add, update, or clear an edge's label.
 */
export function editEdgeLabel(doc: FlowchartDocument, edgeIndex: number, newLabel: string): readonly StringEdit[] {
	const edge = doc.edges[edgeIndex];
	if (!edge) {
		return [];
	}

	const trimmed = newLabel.trim();
	const formatted = formatEdgeLabel(trimmed);

	if (edge.labelStyle === 'pipe' && edge.labelContainerSpan && edge.labelSpan) {
		if (!trimmed) {
			return [{
				offset: edge.labelContainerSpan.offset,
				length: edge.labelContainerSpan.length,
				newText: '',
			}];
		}
		return [{
			offset: edge.labelSpan.offset,
			length: edge.labelSpan.length,
			newText: formatted,
		}];
	}

	if (edge.labelStyle === 'inline' && edge.labelContainerSpan && edge.labelSpan) {
		if (!trimmed) {
			return [{
				offset: edge.labelContainerSpan.offset,
				length: edge.labelContainerSpan.length,
				newText: edge.operator,
			}];
		}
		return [{
			offset: edge.labelSpan.offset,
			length: edge.labelSpan.length,
			newText: formatted,
		}];
	}

	if (!trimmed) {
		return [];
	}

	return [{
		offset: edge.operatorSpan.offset + edge.operatorSpan.length,
		length: 0,
		newText: `|${formatted}|`,
	}];
}

/**
 * Retargets an existing edge's destination node in place.
 * Refuses chained edges (`A --> B --> C`) so retargeting one edge cannot mutate an adjacent edge.
 * Preserves the old target node as a standalone declaration right before the edge if removing
 * it from this edge would drop the node or its only shape/label declaration.
 */
export function retargetEdge(doc: FlowchartDocument, edgeIndex: number, newTargetId: string): readonly StringEdit[] {
	const edge = doc.edges[edgeIndex];
	if (!edge || edge.isChained || edge.toId === newTargetId) {
		return [];
	}

	return retargetEdgeEndpoint(doc, edge, edge.toId, edge.toSpan, edge.toFullDeclSpan, edge.toCarriesShape, newTargetId);
}

/**
 * Retargets an existing edge's source node in place.
 * Refuses chained edges (`A --> B --> C`) so retargeting one edge cannot mutate an adjacent edge.
 * Preserves the old source node as a standalone declaration right before the edge if removing
 * it from this edge would drop the node or its only shape/label declaration.
 */
export function retargetEdgeSource(doc: FlowchartDocument, edgeIndex: number, newSourceId: string): readonly StringEdit[] {
	const edge = doc.edges[edgeIndex];
	if (!edge || edge.isChained || edge.fromId === newSourceId) {
		return [];
	}

	return retargetEdgeEndpoint(doc, edge, edge.fromId, edge.fromSpan, edge.fromFullDeclSpan, edge.fromCarriesShape, newSourceId);
}

function retargetEdgeEndpoint(
	doc: FlowchartDocument,
	edge: FlowchartEdgeAst,
	oldNodeId: string,
	idSpan: SourceSpan,
	fullDeclSpan: SourceSpan,
	carriesShape: boolean,
	newNodeId: string,
): readonly StringEdit[] {
	const replaceSpan = carriesShape ? fullDeclSpan : idSpan;
	const edits: StringEdit[] = [{
		offset: replaceSpan.offset,
		length: replaceSpan.length,
		newText: newNodeId,
	}];

	const preserved = getPreservedNodeDeclaration(doc, oldNodeId, fullDeclSpan, carriesShape);
	if (preserved !== undefined) {
		const indent = getLineIndent(doc.source, edge.lineSpan.offset) || doc.defaultIndent;
		edits.push({
			offset: edge.lineSpan.offset,
			length: 0,
			newText: `${indent}${preserved}\n`,
		});
	}
	return edits;
}

/**
 * Changes an edge's operator (e.g. `-->` to `-.->` or `==>`).
 */
export function changeEdgeOperator(doc: FlowchartDocument, edgeIndex: number, newOperator: EdgeOperator): readonly StringEdit[] {
	const edge = doc.edges[edgeIndex];
	if (!edge || edge.operator === newOperator) {
		return [];
	}

	if (edge.labelStyle === 'inline' && edge.labelContainerSpan && edge.label !== undefined) {
		const formatted = formatEdgeLabel(edge.label);
		return [{
			offset: edge.labelContainerSpan.offset,
			length: edge.labelContainerSpan.length,
			newText: `${newOperator}|${formatted}|`,
		}];
	}

	return [{
		offset: edge.operatorSpan.offset,
		length: edge.operatorSpan.length,
		newText: newOperator,
	}];
}

/**
 * Removes an edge statement without losing its endpoint nodes: if either endpoint has no other
 * occurrence in the diagram (or this edge carried its only shape/label declaration), that node
 * is preserved as a standalone declaration line.
 * Only removes standalone (non-chained) edges so chained syntax is never corrupted.
 */
export function removeEdge(doc: FlowchartDocument, edgeIndex: number): readonly StringEdit[] {
	const edge = doc.edges[edgeIndex];
	if (!edge || edge.isChained) {
		return [];
	}

	const indent = getLineIndent(doc.source, edge.lineSpan.offset) || doc.defaultIndent;
	const preservedLines: string[] = [];

	const fromPreserved = getPreservedNodeDeclaration(doc, edge.fromId, edge.fromFullDeclSpan, edge.fromCarriesShape);
	if (fromPreserved !== undefined) {
		preservedLines.push(`${indent}${fromPreserved}\n`);
	}

	if (edge.toId !== edge.fromId) {
		const toPreserved = getPreservedNodeDeclaration(doc, edge.toId, edge.toFullDeclSpan, edge.toCarriesShape);
		if (toPreserved !== undefined) {
			preservedLines.push(`${indent}${toPreserved}\n`);
		}
	}

	return [{
		offset: edge.lineSpan.offset,
		length: edge.lineSpan.length,
		newText: preservedLines.join(''),
	}];
}

function getPreservedNodeDeclaration(
	doc: FlowchartDocument,
	nodeId: string,
	fullDeclSpan: SourceSpan,
	carriesShape: boolean,
): string | undefined {
	const node = doc.nodes.get(nodeId);
	const totalDecls = node?.declarations.length ?? 0;
	const shapeDecls = node?.declarations.filter(d => d.shapeOpen !== undefined).length ?? 0;
	if (totalDecls <= 1 || (carriesShape && shapeDecls <= 1)) {
		return doc.source.slice(fullDeclSpan.offset, fullDeclSpan.offset + fullDeclSpan.length);
	}
	return undefined;
}

function getLineIndent(source: string, lineStart: number): string {
	let pos = lineStart;
	while (pos < source.length && (source[pos] === ' ' || source[pos] === '\t')) {
		pos++;
	}
	return source.slice(lineStart, pos);
}

/**
 * Removes a node and all standalone incident edges, preserving any neighboring endpoint nodes
 * that would otherwise lose their last occurrence or their only shape/label declaration.
 * If the node appears inside a chained edge (`A --> B --> C`), returns no edits so chained syntax is never corrupted.
 */
export function removeNode(doc: FlowchartDocument, nodeId: string): readonly StringEdit[] {
	const node = doc.nodes.get(nodeId);
	if (!node) {
		return [];
	}

	const incidentEdges = doc.edges.filter(e => e.fromId === nodeId || e.toId === nodeId);
	if (incidentEdges.some(e => e.isChained)) {
		return [];
	}

	const removedOffsets = new Set<number>();
	const lineEdits = new Map<number, StringEdit>();

	for (const edge of incidentEdges) {
		removedOffsets.add(edge.lineSpan.offset);
	}

	// Count how many declarations (and shape declarations) each neighbor node loses across all removed edge lines.
	const lostDecls = new Map<string, number>();
	const lostShapes = new Map<string, number>();
	const countNeighbor = (id: string, carriesShape: boolean) => {
		if (id === nodeId) { return; }
		lostDecls.set(id, (lostDecls.get(id) ?? 0) + 1);
		if (carriesShape) {
			lostShapes.set(id, (lostShapes.get(id) ?? 0) + 1);
		}
	};
	for (const edge of incidentEdges) {
		countNeighbor(edge.fromId, edge.fromCarriesShape);
		countNeighbor(edge.toId, edge.toCarriesShape);
	}

	const preservedNeighbors = new Set<string>();
	for (const edge of incidentEdges) {
		const indent = getLineIndent(doc.source, edge.lineSpan.offset) || doc.defaultIndent;
		const replacementLines: string[] = [];
		const tryPreserveNeighbor = (id: string, declSpan: SourceSpan, carriesShape: boolean) => {
			if (id === nodeId || preservedNeighbors.has(id)) {
				return;
			}
			const neighbor = doc.nodes.get(id);
			const totalDecls = neighbor?.declarations.length ?? 0;
			const shapeDecls = neighbor?.declarations.filter(d => d.shapeOpen !== undefined).length ?? 0;
			const remainingDecls = totalDecls - (lostDecls.get(id) ?? 0);
			const remainingShapes = shapeDecls - (lostShapes.get(id) ?? 0);
			const mustPreserve = remainingDecls <= 0 || (shapeDecls > 0 && remainingShapes <= 0);
			if (!mustPreserve) {
				return;
			}
			// If the neighbor has a shape declaration on one of the removed edges, wait for that occurrence so we keep its label.
			if (shapeDecls > 0 && !carriesShape && (lostShapes.get(id) ?? 0) > 0) {
				return;
			}
			preservedNeighbors.add(id);
			const declText = doc.source.slice(declSpan.offset, declSpan.offset + declSpan.length);
			replacementLines.push(`${indent}${declText}\n`);
		};

		tryPreserveNeighbor(edge.fromId, edge.fromFullDeclSpan, edge.fromCarriesShape);
		tryPreserveNeighbor(edge.toId, edge.toFullDeclSpan, edge.toCarriesShape);

		lineEdits.set(edge.lineSpan.offset, {
			offset: edge.lineSpan.offset,
			length: edge.lineSpan.length,
			newText: replacementLines.join(''),
		});
	}

	// Also remove any standalone node declaration lines (`  A[Label]\n`) for this node.
	for (const decl of node.declarations) {
		let lineStart = decl.fullDeclSpan.offset;
		while (lineStart > 0 && doc.source[lineStart - 1] !== '\n') {
			lineStart--;
		}
		if (removedOffsets.has(lineStart)) {
			continue;
		}
		let lineEnd = decl.fullDeclSpan.offset + decl.fullDeclSpan.length;
		while (lineEnd < doc.source.length && doc.source[lineEnd] !== '\n' && doc.source[lineEnd] !== '\r') {
			lineEnd++;
		}
		const before = doc.source.slice(lineStart, decl.fullDeclSpan.offset).trim();
		const after = doc.source.slice(decl.fullDeclSpan.offset + decl.fullDeclSpan.length, lineEnd).replace(/%%.*$/, '').replace(/;$/, '').trim();
		if (before === '' && after === '') {
			const nextOffset = advancePastNewline(doc.source, lineEnd);
			lineEdits.set(lineStart, { offset: lineStart, length: nextOffset - lineStart, newText: '' });
		}
	}

	// Return sorted descending by offset so sequential array-order application (as in `@vscode/web-editors`) is exact.
	return [...lineEdits.values()].sort((a, b) => b.offset - a.offset);
}

/**
 * Appends a new edge between two existing nodes, matching the diagram's indentation.
 */
export function addEdge(doc: FlowchartDocument, fromId: string, toId: string, label?: string): readonly StringEdit[] {
	const prefix = doc.appendOffset > 0 && doc.source[doc.appendOffset - 1] !== '\n' ? '\n' : '';
	const labelPart = label?.trim() ? `|${formatEdgeLabel(label.trim())}|` : '';
	return [{
		offset: doc.appendOffset,
		length: 0,
		newText: `${prefix}${doc.defaultIndent}${fromId} -->${labelPart} ${toId}\n`,
	}];
}

/**
 * Appends a new node connected from an existing node and returns the edits + generated node ID.
 */
export function addNodeAndEdge(
	doc: FlowchartDocument,
	fromId: string,
	label: string,
): { readonly nodeId: string; readonly edits: readonly StringEdit[] } {
	const nodeId = allocateNodeId(doc);
	const prefix = doc.appendOffset > 0 && doc.source[doc.appendOffset - 1] !== '\n' ? '\n' : '';
	const formatted = formatNodeLabel(label);
	return {
		nodeId,
		edits: [{
			offset: doc.appendOffset,
			length: 0,
			newText: `${prefix}${doc.defaultIndent}${fromId} --> ${nodeId}[${formatted}]\n`,
		}],
	};
}

/** Applies a set of non-overlapping `StringEdit`s to a string (useful in tests & fixtures). */
export function applyStringEdits(text: string, edits: readonly StringEdit[]): string {
	const sorted = [...edits].sort((a, b) => b.offset - a.offset);
	let result = text;
	for (const edit of sorted) {
		result = result.slice(0, edit.offset) + edit.newText + result.slice(edit.offset + edit.length);
	}
	return result;
}

function allocateNodeId(doc: FlowchartDocument): string {
	let n = 1;
	while (doc.nodes.has(`Node${n}`)) {
		n++;
	}
	return `Node${n}`;
}

function formatNodeLabel(label: string): string {
	const sanitized = label.replace(/"/g, '&quot;');
	if (/[\[\](){}|<>;"`#]/.test(label)) {
		return `"${sanitized}"`;
	}
	return sanitized;
}

function formatEdgeLabel(label: string): string {
	const sanitized = label.replace(/"/g, '&quot;');
	if (/[|\[\](){}<>;]/.test(label)) {
		return `"${sanitized}"`;
	}
	return sanitized;
}

function unquote(value: string): string {
	if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
		return value.slice(1, -1);
	}
	return value;
}

function findLineEnd(source: string, start: number): number {
	let i = start;
	while (i < source.length && source[i] !== '\n' && source[i] !== '\r') {
		i++;
	}
	return i;
}

function advancePastNewline(source: string, lineEnd: number): number {
	if (source[lineEnd] === '\r' && source[lineEnd + 1] === '\n') {
		return lineEnd + 2;
	}
	if (source[lineEnd] === '\n' || source[lineEnd] === '\r') {
		return lineEnd + 1;
	}
	return lineEnd;
}

function findCommentStart(source: string, start: number, end: number): number {
	let inQuote = false;
	for (let i = start; i < end; i++) {
		if (source[i] === '"') {
			inQuote = !inQuote;
		} else if (!inQuote && source[i] === '%' && source[i + 1] === '%') {
			return i;
		}
	}
	return end;
}

function skipSpaces(source: string, pos: number, end: number): number {
	while (pos < end && (source[pos] === ' ' || source[pos] === '\t')) {
		pos++;
	}
	return pos;
}

function isNodeIdStart(ch: string): boolean {
	return /[A-Za-z0-9_]/.test(ch);
}

function isNodeIdChar(ch: string): boolean {
	return /[A-Za-z0-9_.-]/.test(ch);
}

function startsWithHyphenEdgeOperator(source: string, pos: number, end: number): boolean {
	const remaining = source.slice(pos, end);
	return HYPHEN_EDGE_PREFIXES.some(prefix => remaining.startsWith(prefix));
}

function findLast<T>(items: readonly T[], predicate: (item: T) => boolean): T | undefined {
	for (let i = items.length - 1; i >= 0; i--) {
		if (predicate(items[i])) {
			return items[i];
		}
	}
	return undefined;
}

function findClosingDelimiter(source: string, start: number, end: number, close: string): number {
	let inQuote = false;
	for (let i = start; i <= end - close.length; i++) {
		if (source[i] === '"') {
			inQuote = !inQuote;
		} else if (!inQuote && source.startsWith(close, i)) {
			return i;
		}
	}
	return -1;
}

function findClosingPipe(source: string, start: number, end: number): number {
	let inQuote = false;
	for (let i = start; i < end; i++) {
		if (source[i] === '"') {
			inQuote = !inQuote;
		} else if (!inQuote && source[i] === '|') {
			return i;
		}
	}
	return -1;
}

function skipClassSuffix(source: string, pos: number, end: number): number {
	if (source.startsWith(':::', pos)) {
		pos += 3;
		while (pos < end && /[A-Za-z0-9_-]/.test(source[pos])) {
			pos++;
		}
	}
	return pos;
}
