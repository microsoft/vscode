/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, EventType } from '../../../../base/browser/dom.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize } from '../../../../nls.js';
import { IGraphNode, ILaneGraph, laneStageSegments, LaneViewState, laneViewState } from '../common/actionPlatformInitiatives.js';
import { ITaskApp } from '../common/actionPlatformTasks.js';
import { laneStatusLabel, stageLabel } from './actionPlatformMissionControlParts.js';

function stateIcon(state: LaneViewState): ThemeIcon {
	switch (state) {
		case 'merged': return Codicon.check;
		case 'running': return ThemeIcon.modify(Codicon.loading, 'spin');
		case 'waiting': return Codicon.circleFilled;
		case 'failed': return Codicon.error;
		case 'blocked': return Codicon.circleLargeOutline;
	}
}

/**
 * Thin progress bar filled to a percentage.
 */
export function renderProgressBar(parent: HTMLElement, percent: number): HTMLElement {
	const bar = append(parent, $('.ap-ini-bar'));

	append(bar, $('.ap-ini-bar-fill')).style.width = `${percent}%`;
	bar.setAttribute('role', 'progressbar');
	bar.setAttribute('aria-valuemin', '0');
	bar.setAttribute('aria-valuemax', '100');
	bar.setAttribute('aria-valuenow', String(percent));

	return bar;
}

/**
 * Icon of the state of a lane inside an initiative.
 */
export function renderLaneState(parent: HTMLElement, state: LaneViewState): HTMLElement {
	const icon = append(parent, $(`span.ap-ini-state.${state}${ThemeIcon.asCSSSelector(stateIcon(state))}`));

	icon.setAttribute('aria-hidden', 'true');

	return icon;
}

/**
 * Bar with one segment per pipeline stage.
 */
export function renderStageSegments(parent: HTMLElement, lane: ITaskApp): HTMLElement {
	const { total, done, active } = laneStageSegments(lane);
	const bar = append(parent, $('.ap-ini-segments'));

	for (let index = 0; index < total; index++) {
		append(bar, $(`span.ap-ini-segment${index < done ? '.done' : index === active ? '.active' : ''}`));
	}

	bar.setAttribute('role', 'img');
	bar.setAttribute('aria-label', localize('actionPlatform.initiative.stages', "{0} of {1} stages done", done, total));

	return bar;
}

export function laneViewLabel(lane: ITaskApp): string {
	switch (laneViewState(lane)) {
		case 'merged': return localize('actionPlatform.initiative.merged', "Merged");
		case 'running': return localize('actionPlatform.initiative.running', "Running");
		case 'waiting': return lane.status === 'done' ? localize('actionPlatform.initiative.review', "Ready for review") : localize('actionPlatform.initiative.waiting', "Waiting");
		case 'blocked': return lane.dependencyWait ? localize('actionPlatform.initiative.blocked', "Blocked") : laneStatusLabel(lane.status);
		case 'failed': return laneStatusLabel(lane.status);
	}
}

const NODE_WIDTH = 176;
const NODE_HEIGHT = 52;
const COLUMN_GAP = 36;
const ROW_GAP = 18;
const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';

function nodeSubtitle(node: IGraphNode, graph: ILaneGraph): string {
	const label = laneViewLabel(node.lane);

	switch (laneViewState(node.lane)) {
		case 'merged': return node.lane.pullRequest ? localize('actionPlatform.initiative.nodeMerged', "{0} \u00b7 #{1}", label, node.lane.pullRequest.number) : label;
		case 'blocked': {
			const dependency = graph.edges.find(edge => edge.to === node)?.from.lane.appName;

			return dependency ? localize('actionPlatform.initiative.nodeBlocked', "{0} \u00b7 waits for {1}", label, dependency) : label;
		}
		default: return localize('actionPlatform.initiative.nodeStage', "{0} \u00b7 {1}", label, stageLabel(node.lane.stage));
	}
}

/**
 * Lanes of an initiative as boxes in columns, joined by the dependencies between them.
 */
export function renderLaneGraph(parent: HTMLElement, graph: ILaneGraph, currentTaskId: string, store: DisposableStore, open: (taskId: string) => void): HTMLElement {
	const columns = Math.max(0, ...graph.nodes.map(node => node.column)) + 1;
	const rows = Math.max(0, ...graph.nodes.map(node => node.row)) + 1;
	const width = columns * NODE_WIDTH + (columns - 1) * COLUMN_GAP;
	const height = rows * NODE_HEIGHT + (rows - 1) * ROW_GAP;
	const x = (node: IGraphNode) => node.column * (NODE_WIDTH + COLUMN_GAP);
	const y = (node: IGraphNode) => node.row * (NODE_HEIGHT + ROW_GAP);
	const canvas = append(parent, $('.ap-ini-graph'));
	const svg = parent.ownerDocument.createElementNS(SVG_NAMESPACE, 'svg');

	canvas.style.width = `${width}px`;
	canvas.style.height = `${height}px`;
	svg.setAttribute('width', String(width));
	svg.setAttribute('height', String(height));
	svg.setAttribute('class', 'ap-ini-edges');
	svg.setAttribute('aria-hidden', 'true');
	canvas.appendChild(svg);

	for (const edge of graph.edges) {
		const startX = x(edge.from) + NODE_WIDTH;
		const startY = y(edge.from) + NODE_HEIGHT / 2;
		const endX = x(edge.to);
		const endY = y(edge.to) + NODE_HEIGHT / 2;
		const middle = startX + COLUMN_GAP / 2;
		const path = parent.ownerDocument.createElementNS(SVG_NAMESPACE, 'path');

		path.setAttribute('d', `M ${startX} ${startY} H ${middle} V ${endY} H ${endX}`);
		path.setAttribute('class', `ap-ini-edge${edge.satisfied ? ' satisfied' : ''}`);
		svg.appendChild(path);
	}

	for (const node of graph.nodes) {
		const element = append(canvas, $(`button.ap-ini-node.${laneViewState(node.lane)}${node.task.id === currentTaskId ? '.current' : ''}`)) as HTMLButtonElement;
		const head = append(element, $('.ap-ini-node-head'));

		element.type = 'button';
		element.style.left = `${x(node)}px`;
		element.style.top = `${y(node)}px`;
		element.title = `${node.task.id} ${node.task.title}`;
		renderLaneState(head, laneViewState(node.lane));
		append(head, $('span.ap-ini-node-name')).textContent = node.lane.appName;
		append(element, $('.ap-ini-node-sub')).textContent = nodeSubtitle(node, graph);
		store.add(addDisposableListener(element, EventType.CLICK, () => open(node.task.id)));
	}

	return canvas;
}
