/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
	addEdge,
	addNodeAndEdge,
	applyStringEdits,
	changeEdgeOperator,
	editEdgeLabel,
	editNodeLabel,
	parseFlowchart,
	removeEdge,
	removeNode,
	retargetEdge,
	retargetEdgeSource,
} from '../preview-src/markdownEditor/flowchartAst.ts';

const SAMPLE = [
	'flowchart LR',
	'  Source[Markdown Source] --> Parse[Parse AST]',
	'  Parse -->|valid| Render[Render SVG]',
	'  Parse -.->|error| Error[Show Error]',
	'',
].join('\n');

describe('flowchartAst', () => {
	it('parses flowchart nodes, labels, edges, and returns undefined for non-flowcharts', () => {
		const doc = parseFlowchart(SAMPLE);
		assert.ok(doc);
		assert.deepEqual({
			direction: doc.direction,
			nodes: [...doc.nodes.values()].map(n => ({ id: n.id, label: n.label })),
			edges: doc.edges.map(e => ({ index: e.index, from: e.fromId, to: e.toId, op: e.operator, label: e.label, chained: e.isChained })),
			indent: doc.defaultIndent,
		}, {
			direction: 'LR',
			nodes: [
				{ id: 'Source', label: 'Markdown Source' },
				{ id: 'Parse', label: 'Parse AST' },
				{ id: 'Render', label: 'Render SVG' },
				{ id: 'Error', label: 'Show Error' },
			],
			edges: [
				{ index: 0, from: 'Source', to: 'Parse', op: '-->', label: undefined, chained: false },
				{ index: 1, from: 'Parse', to: 'Render', op: '-->', label: 'valid', chained: false },
				{ index: 2, from: 'Parse', to: 'Error', op: '-.->', label: 'error', chained: false },
			],
			indent: '  ',
		});

		assert.equal(parseFlowchart('sequenceDiagram\n  Alice->>Bob: Hi'), undefined);
	});

	it('surgically edits node labels, including quoting special characters and bare nodes', () => {
		const doc = parseFlowchart(SAMPLE)!;
		const updated = applyStringEdits(SAMPLE, editNodeLabel(doc, 'Parse', 'Parse (v2)'));
		assert.equal(updated, SAMPLE.replace('Parse[Parse AST]', 'Parse["Parse (v2)"]'));

		const bare = 'flowchart TD\n  A --> B\n';
		const bareDoc = parseFlowchart(bare)!;
		assert.equal(applyStringEdits(bare, editNodeLabel(bareDoc, 'A', 'Start')), 'flowchart TD\n  A[Start] --> B\n');
	});

	it('adds, edits, and clears edge labels', () => {
		const doc = parseFlowchart(SAMPLE)!;
		assert.equal(
			applyStringEdits(SAMPLE, editEdgeLabel(doc, 0, 'tokens')),
			SAMPLE.replace('--> Parse', '-->|tokens| Parse'),
		);
		assert.equal(
			applyStringEdits(SAMPLE, editEdgeLabel(doc, 1, 'ok')),
			SAMPLE.replace('-->|valid|', '-->|ok|'),
		);
		assert.equal(
			applyStringEdits(SAMPLE, editEdgeLabel(doc, 1, '')),
			SAMPLE.replace('-->|valid|', '-->'),
		);
	});

	it('retargets edges, changes operators, removes edges, and adds edges/nodes', () => {
		const doc = parseFlowchart(SAMPLE)!;
		assert.equal(
			applyStringEdits(SAMPLE, retargetEdge(doc, 1, 'Error')),
			[
				'flowchart LR',
				'  Source[Markdown Source] --> Parse[Parse AST]',
				'  Render[Render SVG]',
				'  Parse -->|valid| Error',
				'  Parse -.->|error| Error[Show Error]',
				'',
			].join('\n'),
		);
		assert.equal(
			applyStringEdits(SAMPLE, retargetEdgeSource(doc, 0, 'Render')),
			[
				'flowchart LR',
				'  Source[Markdown Source]',
				'  Render --> Parse[Parse AST]',
				'  Parse -->|valid| Render[Render SVG]',
				'  Parse -.->|error| Error[Show Error]',
				'',
			].join('\n'),
		);
		assert.equal(
			applyStringEdits(SAMPLE, changeEdgeOperator(doc, 0, '==>')),
			SAMPLE.replace('Source[Markdown Source] --> Parse[Parse AST]', 'Source[Markdown Source] ==> Parse[Parse AST]'),
		);
		// Removing an edge preserves any endpoint node that would otherwise disappear.
		assert.equal(
			applyStringEdits(SAMPLE, removeEdge(doc, 2)),
			[
				'flowchart LR',
				'  Source[Markdown Source] --> Parse[Parse AST]',
				'  Parse -->|valid| Render[Render SVG]',
				'  Error[Show Error]',
				'',
			].join('\n'),
		);
		assert.equal(
			applyStringEdits(SAMPLE, addEdge(doc, 'Render', 'Source', 'edit')),
			SAMPLE + '  Render -->|edit| Source\n',
		);

		const { nodeId, edits } = addNodeAndEdge(doc, 'Render', 'Export');
		assert.equal(nodeId, 'Node1');
		assert.equal(applyStringEdits(SAMPLE, edits), SAMPLE + '  Render --> Node1[Export]\n');
	});

	it('removes a node and its standalone incident edges, preserving neighbors and returning descending edits', () => {
		const doc = parseFlowchart(SAMPLE)!;
		assert.equal(
			applyStringEdits(SAMPLE, removeNode(doc, 'Error')),
			[
				'flowchart LR',
				'  Source[Markdown Source] --> Parse[Parse AST]',
				'  Parse -->|valid| Render[Render SVG]',
				'',
			].join('\n'),
		);

		// Deleting B in A -> B -> C preserves A and C and applies cleanly in sequential array order.
		const abc = [
			'flowchart LR',
			'  A[Alpha] --> B[Beta]',
			'  B --> C[Gamma]',
			'',
		].join('\n');
		const abcDoc = parseFlowchart(abc)!;
		const edits = removeNode(abcDoc, 'B');
		let sequential = abc;
		for (const e of edits) {
			sequential = sequential.slice(0, e.offset) + e.newText + sequential.slice(e.offset + e.length);
		}
		assert.equal(sequential, [
			'flowchart LR',
			'  A[Alpha]',
			'  C[Gamma]',
			'',
		].join('\n'));

		const chained = 'flowchart LR\n  A --> B --> C\n';
		const chainedDoc = parseFlowchart(chained)!;
		assert.equal(chainedDoc.edges.length, 2);
		assert.equal(chainedDoc.edges[0].isChained, true);
		assert.deepEqual(removeEdge(chainedDoc, 0), []);
		assert.deepEqual(removeNode(chainedDoc, 'B'), []);
		assert.deepEqual(retargetEdge(chainedDoc, 0, 'D'), []);
		assert.deepEqual(retargetEdgeSource(chainedDoc, 1, 'D'), []);
	});

	it('handles no-space arrows, last-declaration-wins labels, and declines unsupported/ambiguous syntax', () => {
		const compact = 'flowchart LR\n  my-a-->my-b\n';
		const compactDoc = parseFlowchart(compact);
		assert.ok(compactDoc);
		assert.deepEqual(
			compactDoc.edges.map(e => ({ from: e.fromId, op: e.operator, to: e.toId })),
			[{ from: 'my-a', op: '-->', to: 'my-b' }],
		);

		const relabeled = 'flowchart LR\n  A[Old] --> B\n  A[Current]\n';
		const relabeledDoc = parseFlowchart(relabeled)!;
		assert.equal(relabeledDoc.nodes.get('A')?.label, 'Current');
		assert.equal(
			applyStringEdits(relabeled, editNodeLabel(relabeledDoc, 'A', 'Updated')),
			'flowchart LR\n  A[Old] --> B\n  A[Updated]\n',
		);

		assert.equal(parseFlowchart('flowchart LR\n  A --> B; C --> D\n'), undefined);
		assert.equal(parseFlowchart('flowchart LR\n  A --> B & C\n'), undefined);
		assert.equal(parseFlowchart('flowchart LR\n  A --> B\n  linkStyle 0 stroke:red\n'), undefined);
	});

	it('preserves class suffixes, self-loops, effective last labels, directives, subgraph IDs, and quote/slash labels', () => {
		// Bare endpoint with :::className does not transfer class to new source.
		const styled = 'flowchart LR\n  A:::hot --> B\n  C\n';
		const styledDoc = parseFlowchart(styled)!;
		assert.equal(
			applyStringEdits(styled, retargetEdgeSource(styledDoc, 0, 'C')),
			'flowchart LR\n  A:::hot\n  C --> B\n  C\n',
		);

		// Deleting the only self-loop preserves the node.
		const selfLoop = 'flowchart LR\n  A[Loop] --> A\n';
		const selfLoopDoc = parseFlowchart(selfLoop)!;
		assert.equal(
			applyStringEdits(selfLoop, removeEdge(selfLoopDoc, 0)),
			'flowchart LR\n  A[Loop]\n',
		);

		// Deleting an edge carrying the effective last label preserves Current even when Old survives.
		const multiLabel = 'flowchart LR\n  A[Old] --> B\n  A[Current] --> C\n';
		const multiLabelDoc = parseFlowchart(multiLabel)!;
		assert.equal(
			applyStringEdits(multiLabel, removeEdge(multiLabelDoc, 1)),
			'flowchart LR\n  A[Old] --> B\n  A[Current]\n  C\n',
		);

		// Deleting B from A[Old] --> B / A[Current] --> B preserves Current (not Old).
		const multiNeighbor = 'flowchart LR\n  A[Old] --> B\n  A[Current] --> B\n';
		const multiNeighborDoc = parseFlowchart(multiNeighbor)!;
		assert.equal(
			applyStringEdits(multiNeighbor, removeNode(multiNeighborDoc, 'B')),
			'flowchart LR\n  A[Current]\n',
		);

		// Declines deleting a node referenced by style/class/click directives.
		const withStyle = 'flowchart LR\n  A --> B\n  style B fill:#f9f\n';
		assert.deepEqual(removeNode(parseFlowchart(withStyle)!, 'B'), []);

		// Standalone declaration with trailing semicolon + whitespace is deleted cleanly.
		const semi = 'flowchart LR\n  A[Label];  \n  B[Keep]\n';
		assert.equal(
			applyStringEdits(semi, removeNode(parseFlowchart(semi)!, 'A')),
			'flowchart LR\n  B[Keep]\n',
		);

		// Subgraph IDs are reserved when allocating new nodes.
		const withSub = 'flowchart LR\n  subgraph Node1[Group]\n    A[Start]\n  end\n';
		assert.equal(addNodeAndEdge(parseFlowchart(withSub)!, 'A', 'Next').nodeId, 'Node2');

		// Double quotes round-trip cleanly and leading `/` / `\` are quoted.
		const quoteSrc = 'flowchart LR\n  A[Start] --> B\n';
		const afterQuote = applyStringEdits(quoteSrc, editNodeLabel(parseFlowchart(quoteSrc)!, 'A', 'say "hi"'));
		assert.equal(parseFlowchart(afterQuote)!.nodes.get('A')?.label, 'say "hi"');

		const afterSlash = applyStringEdits(quoteSrc, editNodeLabel(parseFlowchart(quoteSrc)!, 'A', '/api/users'));
		assert.equal(afterSlash, 'flowchart LR\n  A["/api/users"] --> B\n');
	});
});
