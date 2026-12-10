/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { constObservable } from '../../../../../base/common/observable.js';
import { IListService, ListService } from '../../../../../platform/list/browser/listService.js';
import { ComponentFixtureContext, createEditorServices, defineComponentFixture, defineThemedFixtureGroup, registerWorkbenchServices } from '../../../../../workbench/test/browser/componentFixtures/fixtureUtils.js';
import { ICustomizationsPanelDataSource } from '../../browser/customizationsPanelDataSource.js';
import { CustomizationsPanelWidget } from '../../browser/customizationsPanelWidget.js';
import { ICustomizationsPanelInput } from '../../common/customizationsPanelModel.js';

class TestCustomizationsPanelWidget extends CustomizationsPanelWidget {
	focusRow(id: string): void {
		const element = this.tree.getNode().children.find(node => node.element?.id === id)?.element;
		if (!element) {
			throw new Error(`Expected a row with the id ${id}.`);
		}
		this.tree.setFocus([element]);
		this.tree.domFocus();
	}

	hoverRow(name: string): void {
		const row = [...this.tree.getHTMLElement().querySelectorAll<HTMLElement>('.monaco-list-row')]
			.find(candidate => candidate.querySelector('.customizations-panel-row-label')?.textContent === name);
		if (!row) {
			throw new Error(`Expected a rendered row named ${name}.`);
		}
		row.classList.add('hovered');
		row.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
	}
}

const input: ICustomizationsPanelInput = {
	sessionResource: 'agent-host-copilotcli:/session',
	mcpServers: [
		{ id: 'mcp:azure', name: 'Azure Resources', source: 'Azure Toolkit', state: 'running', enabled: true },
		{ id: 'mcp:docs', name: 'Docs Search', source: 'docs helper', state: 'stopped', enabled: false, readOnlyReason: 'Disabled because the docs helper plugin is off' },
		{ id: 'mcp:filesystem', name: 'Filesystem', source: 'User', state: 'stopped', enabled: true },
		{ id: 'mcp:github', name: 'GitHub', source: 'User', state: 'signInRequired', enabled: true },
		{ id: 'mcp:linear', name: 'Linear', source: 'User', state: 'running', enabled: false },
		{ id: 'mcp:playwright', name: 'Playwright', source: 'User', state: 'running', enabled: true },
		{ id: 'mcp:postgres', name: 'Postgres', source: 'Workspace', state: 'failed', enabled: true },
	],
};

const unsupportedAgentInput: ICustomizationsPanelInput = {
	sessionResource: 'local:/session',
	readOnlyReason: 'This agent can\'t turn servers on or off per session',
	mcpServers: [
		{ id: 'mcp:filesystem', name: 'Filesystem', source: 'User', state: 'running', enabled: true },
		{ id: 'mcp:linear', name: 'Linear', source: 'User', state: 'stopped', enabled: false },
		{ id: 'mcp:postgres', name: 'Postgres', source: 'Workspace', state: 'failed', enabled: true },
	],
};

function renderPanel(ctx: ComponentFixtureContext, options: { focused?: string; hovered?: string; width?: number; input?: ICustomizationsPanelInput } = {}): void {
	const width = options.width ?? 360;
	const height = 440;
	ctx.container.style.width = `${width}px`;
	ctx.container.style.height = `${height}px`;
	const instantiationService = createEditorServices(ctx.disposableStore, {
		colorTheme: ctx.theme,
		additionalServices: reg => {
			registerWorkbenchServices(reg);
			reg.define(IListService, ListService);
		},
	});
	const dataSource: ICustomizationsPanelDataSource = {
		input: constObservable(options.input ?? input),
		setEnabled: async () => { },
		signIn: async () => { },
		showOutput: async () => { },
		showDetails: async () => { },
		manage: async () => { },
	};
	const widget = ctx.disposableStore.add(instantiationService.createInstance(TestCustomizationsPanelWidget, ctx.container, dataSource));
	widget.layout(height, width);
	if (options.focused) {
		const focused = options.focused;
		ctx.focus({ focus: () => widget.focusRow(focused) });
	}
	if (options.hovered) {
		widget.hoverRow(options.hovered);
	}
}

export default defineThemedFixtureGroup({ path: 'sessions/customizationsPanel/' }, {
	CustomizationsPanel: defineComponentFixture({
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: [
			'A flat alphabetical list of MCP servers starts at the top without a toolbar, plugin rows, extension rows or expand buttons.',
			'Rows show only their source, with no On demand or Off text; the switches show whether each server is on.',
			'Docs Search has a disabled off switch and a sub-line explaining that the docs helper plugin is off.',
			'GitHub shows a warning icon and Sign In; Postgres shows an error icon and Show Output. Linear is dimmed with its switch off.',
		],
		render: ctx => renderPanel(ctx),
	}),
	CustomizationsPanelUnsupportedAgent: defineComponentFixture({
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: [
			'One muted note above the list says the agent cannot turn servers on or off per session; the rows do not repeat it.',
			'Every switch is disabled. Postgres still shows an error icon and Show Output.',
		],
		render: ctx => renderPanel(ctx, { input: unsupportedAgentInput }),
	}),
	CustomizationsPanelFocusedBlockedServer: defineComponentFixture({
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['Docs Search is keyboard focused, with an off disabled switch and an explanation naming its disabled parent plugin.'],
		render: ctx => renderPanel(ctx, { focused: 'mcp:docs' }),
	}),
	CustomizationsPanelFocusedAttentionRow: defineComponentFixture({
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['GitHub has a focus outline and a More Actions button before its warning icon, Sign In button and switch.'],
		render: ctx => renderPanel(ctx, { focused: 'mcp:github' }),
	}),
	CustomizationsPanelFocusedAndHoveredOffRow: defineComponentFixture({
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['Linear is both keyboard focused and hovered, with a focus outline, More Actions button and off switch.'],
		render: ctx => renderPanel(ctx, { focused: 'mcp:linear', hovered: 'Linear' }),
	}),
	CustomizationsPanelNarrow: defineComponentFixture({
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['At a narrow width, long labels and the disabled-parent explanation truncate with ellipses while switches remain visible.'],
		render: ctx => renderPanel(ctx, { width: 260 }),
	}),
});
