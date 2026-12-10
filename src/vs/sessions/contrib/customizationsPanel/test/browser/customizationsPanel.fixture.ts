/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { constObservable } from '../../../../../base/common/observable.js';
import { IListService, ListService } from '../../../../../platform/list/browser/listService.js';
import { ComponentFixtureContext, createEditorServices, defineComponentFixture, defineThemedFixtureGroup, registerWorkbenchServices } from '../../../../../workbench/test/browser/componentFixtures/fixtureUtils.js';
import { ICustomizationsPanelDataSource } from '../../browser/customizationsPanelDataSource.js';
import { CustomizationsPanelWidget } from '../../browser/customizationsPanelWidget.js';
import { CustomizationsPanelMcpServerState, ICustomizationsPanelEnablement, ICustomizationsPanelInput, ICustomizationsPanelMcpServer } from '../../common/customizationsPanelModel.js';

/** Drives the rows of the panel as a user would, which the product reaches only through input. */
class TestCustomizationsPanelWidget extends CustomizationsPanelWidget {

	private findElement(id: string) {
		const nodes = [...this.tree.getNode().children];
		for (let node = nodes.shift(); node; node = nodes.shift()) {
			if (node.element?.id === id) {
				return node.element;
			}
			nodes.push(...node.children);
		}
		throw new Error(`Expected a row with the id ${id}.`);
	}

	expand(id: string): void {
		this.tree.expand(this.findElement(id));
	}

	focusRow(id: string): void {
		this.tree.setFocus([this.findElement(id)]);
		this.tree.domFocus();
	}

	hoverRow(id: string): void {
		const element = this.findElement(id);
		const name = element.type === 'row' ? element.row.name : undefined;
		const row = [...this.tree.getHTMLElement().querySelectorAll<HTMLElement>('.monaco-list-row')]
			.find(candidate => candidate.querySelector('.customizations-panel-row-label')?.textContent === name);
		if (!row) {
			throw new Error(`Expected a rendered row with the id ${id}.`);
		}
		row.classList.add('hovered');
		row.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
	}
}

const on: ICustomizationsPanelEnablement = { user: true, workspace: undefined, workspaceSupported: true };
const off: ICustomizationsPanelEnablement = { user: false, workspace: undefined, workspaceSupported: true };
const offInWorkspace: ICustomizationsPanelEnablement = { user: true, workspace: false, workspaceSupported: true };

function server(id: string, name: string, source: string, state: CustomizationsPanelMcpServerState, enablement = on): ICustomizationsPanelMcpServer {
	return { id: `mcp:${id}`, name, source, state, enablement };
}

const input: ICustomizationsPanelInput = {
	workspaceLabel: 'vscode',
	plugins: [
		{
			id: 'plugin:azure', name: 'Azure Toolkit', source: 'Marketplace', enablement: on, mcpServers: [
				server('azure-resources', 'Azure Resources', 'Marketplace', 'running'),
				server('azure-devops', 'Azure DevOps', 'Marketplace', 'stopped', off),
			],
		},
		{
			id: 'plugin:docs', name: 'docs helper', source: 'Marketplace', enablement: on, mcpServers: [
				server('docs-search', 'Docs Search', 'Marketplace', 'running'),
			],
		},
		{
			id: 'plugin:security', name: 'Security Scanner', source: 'Marketplace', enablement: on, mcpServers: [
				server('semgrep', 'semgrep', 'Marketplace', 'failed'),
			],
		},
	],
	mcpServers: [
		server('filesystem', 'Filesystem', 'User', 'stopped'),
		server('github', 'GitHub', 'User', 'signInRequired'),
		server('jira', 'Jira', 'User', 'signInRequired', off),
		server('linear', 'Linear', 'User', 'running', off),
		server('playwright', 'Playwright', 'User', 'running'),
		server('postgres', 'Postgres', 'Workspace', 'failed'),
		server('sentry', 'Sentry', 'User', 'running', offInWorkspace),
	],
	extensions: [
		{ id: 'extension:github.vscode-pull-request-github', name: 'GitHub Pull Requests', publisher: 'GitHub', enabledTools: 5, totalTools: 5 },
		{ id: 'extension:ms-python.python', name: 'Python', publisher: 'Microsoft', enabledTools: 3, totalTools: 5 },
	],
};

interface IRenderOptions {
	readonly expanded?: readonly string[];
	readonly hovered?: string;
	readonly focused?: string;
}

function renderPanel(ctx: ComponentFixtureContext, options: IRenderOptions = {}): void {
	const width = 360;
	const height = 640;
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
		input: constObservable(input),
		setEnabled: async () => { },
		useUserSetting: async () => { },
		signIn: async () => { },
		showOutput: async () => { },
		showDetails: async () => { },
		manage: async () => { },
	};
	const widget = ctx.disposableStore.add(instantiationService.createInstance(TestCustomizationsPanelWidget, ctx.container, dataSource));
	widget.layout(height, width);
	for (const id of options.expanded ?? ['plugin:azure']) {
		widget.expand(id);
	}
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
			'One list with no group headers names Azure Toolkit, docs helper, Filesystem, GitHub, GitHub Pull Requests, Jira, Linear, Playwright, Postgres, Python, Security Scanner and Sentry in that order, each with a switch at the end.',
			'GitHub ends with a warning icon, a secondary "Sign In" button and its switch. Postgres ends with an error icon, a secondary "Show Output" button and its switch. Neither row shows status text. Jira, which also needs sign-in but is off, is dimmed and shows neither an icon nor a button.',
			'Azure Toolkit is expanded: Azure DevOps and Azure Resources are indented under it on single-line rows with their own switches, and Azure DevOps is off and dimmed. docs helper and Security Scanner are collapsed, and Security Scanner shows an error icon before its switch, with no button.',
			'Sub-lines read "Marketplace · 2 items" for Azure Toolkit, "User · On demand" for Filesystem, "User" for GitHub, "GitHub extension · 5 tools" for GitHub Pull Requests, "User · Off" for Linear, "Microsoft extension · 3 of 5 tools" for Python, and "User · Off in this workspace" for Sentry. No row says whether it is a plugin, MCP server or extension.',
			'Python\'s switch is partly on. Jira, Linear and Sentry are dimmed with their switches off. No row shows a chevron or a "..." button.',
		],
		render: ctx => renderPanel(ctx),
	}),
	CustomizationsPanelHoveredCollapsedPlugin: defineComponentFixture({
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['The hovered docs helper row has a hover background and shows a down chevron and a "..." button before its switch. No other row shows a chevron or a "..." button.'],
		render: ctx => renderPanel(ctx, { hovered: 'plugin:docs' }),
	}),
	CustomizationsPanelHoveredExpandedPlugin: defineComponentFixture({
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['The hovered, expanded Azure Toolkit row shows an up chevron and a "..." button before its switch. Its child rows show neither.'],
		render: ctx => renderPanel(ctx, { hovered: 'plugin:azure' }),
	}),
	CustomizationsPanelExpandedPluginNeedingAttention: defineComponentFixture({
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['Security Scanner is expanded and no longer shows an error icon itself. Its indented semgrep row ends with an error icon, a secondary "Show Output" button and its switch, all fitting within the single-line child row.'],
		render: ctx => renderPanel(ctx, { expanded: ['plugin:azure', 'plugin:security'] }),
	}),
	CustomizationsPanelFocusedAttentionRow: defineComponentFixture({
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['The keyboard-focused GitHub row has a focus outline and shows a "..." button before its warning icon, Sign In button and switch.'],
		render: ctx => renderPanel(ctx, { focused: 'mcp:github' }),
	}),
	CustomizationsPanelFocusedAndHoveredOffRow: defineComponentFixture({
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['The Linear row, which is off, is both keyboard focused and hovered: it has a focus outline and shows a "..." button before its switch, which stays off. Its name and icon stay dimmed.'],
		render: ctx => renderPanel(ctx, { focused: 'mcp:linear', hovered: 'mcp:linear' }),
	}),
});
