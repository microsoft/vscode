/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { CustomizationsPanelMcpServerState, getCustomizationsPanelMenu, getCustomizationsPanelRows, getEnablementWrites, ICustomizationsPanelEnablement, ICustomizationsPanelInput, ICustomizationsPanelMcpServer, ICustomizationsPanelPlugin, ICustomizationsPanelRow } from '../../common/customizationsPanelModel.js';

const USER_ON: ICustomizationsPanelEnablement = { user: true, workspace: undefined, workspaceSupported: true };
const USER_OFF: ICustomizationsPanelEnablement = { user: false, workspace: undefined, workspaceSupported: true };

function server(name: string, state: CustomizationsPanelMcpServerState = 'running', enablement = USER_ON, source = 'User'): ICustomizationsPanelMcpServer {
	return { id: `mcp:${name}`, name, source, enablement, state };
}

function plugin(name: string, mcpServers: ICustomizationsPanelMcpServer[], enablement = USER_ON): ICustomizationsPanelPlugin {
	return { id: `plugin:${name}`, name, source: 'Marketplace', enablement, mcpServers };
}

function input(overrides: Partial<ICustomizationsPanelInput>): ICustomizationsPanelInput {
	return { workspaceLabel: 'vscode', plugins: [], mcpServers: [], extensions: [], ...overrides };
}

interface IRowSummary {
	name: string;
	description: string;
	checked?: boolean | 'mixed';
	attention?: string;
	childAttention?: string;
	childStatus?: string;
	children?: IRowSummary[];
}

function summarize(row: ICustomizationsPanelRow): IRowSummary {
	return {
		name: row.name,
		description: row.description,
		...(row.toggleable ? { checked: row.checked } : {}),
		...(row.attention ? { attention: row.attention } : {}),
		...(row.childAttention ? { childAttention: row.childAttention, childStatus: row.childStatus } : {}),
		...(row.children.length ? { children: row.children.map(summarize) } : {}),
	};
}

function rows(value: ICustomizationsPanelInput) {
	return getCustomizationsPanelRows(value).map(summarize);
}

suite('CustomizationsPanelModel', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('lists every type in one name-sorted list, where servers that need attention keep their place', () => {
		assert.deepStrictEqual(rows(input({
			plugins: [plugin('Security', [server('semgrep', 'failed', USER_ON, 'Security'), server('Vault', 'signInRequired', USER_ON, 'Security'), server('Audit', 'stopped', USER_ON, 'Security')])],
			mcpServers: [server('GitHub', 'signInRequired'), server('playwright'), server('Azure', 'stopped')],
			extensions: [
				{ id: 'ext:pr', name: 'GitHub Pull Requests', publisher: 'GitHub', enabledTools: 3, totalTools: 5 },
				{ id: 'ext:py', name: 'Python', publisher: 'Microsoft', enabledTools: 4, totalTools: 4 },
			],
		})), [
			{ name: 'Azure', description: 'User \u00b7 On demand', checked: true },
			{ name: 'GitHub', description: 'User', checked: true, attention: 'signIn' },
			{ name: 'GitHub Pull Requests', description: 'GitHub extension \u00b7 3 of 5 tools', checked: 'mixed' },
			{ name: 'playwright', description: 'User', checked: true },
			{ name: 'Python', description: 'Microsoft extension \u00b7 4 tools', checked: true },
			{
				name: 'Security', description: 'Marketplace \u00b7 3 items', checked: true, childAttention: 'failed', childStatus: '2 MCP servers need attention', children: [
					{ name: 'Audit', description: 'Security \u00b7 On demand', checked: true },
					{ name: 'semgrep', description: 'Security', checked: true, attention: 'failed' },
					{ name: 'Vault', description: 'Security', checked: true, attention: 'signIn' },
				]
			},
		]);
	});

	test('a server or plugin that is off needs no attention, and an off plugin turns its servers off and hides their switches', () => {
		assert.deepStrictEqual(rows(input({
			plugins: [plugin('Security', [server('semgrep', 'failed', USER_ON, 'Security')], USER_OFF)],
			mcpServers: [server('GitHub', 'signInRequired', USER_OFF)],
			extensions: [{ id: 'ext:docker', name: 'Docker', publisher: undefined, enabledTools: 0, totalTools: 1 }],
		})), [
			{ name: 'Docker', description: 'Extension \u00b7 1 tool \u00b7 Off', checked: false },
			{ name: 'GitHub', description: 'User \u00b7 Off', checked: false },
			{
				name: 'Security', description: 'Marketplace \u00b7 Off \u00b7 1 item', checked: false, children: [
					{ name: 'semgrep', description: 'Security \u00b7 Off with plugin' },
				]
			},
		]);
	});

	test('managed plugin enablement reflects the policy state and controls its servers', () => {
		const required = {
			...plugin('Required', [server('required-server')], USER_OFF),
			effectiveEnabled: true,
			readOnlyReason: 'Managed by your organization',
		};
		const blocked = {
			...plugin('Blocked', [server('blocked-server')], USER_ON),
			effectiveEnabled: false,
			readOnlyReason: 'Managed by your organization',
		};
		assert.deepStrictEqual(getCustomizationsPanelRows(input({ plugins: [required, blocked] })).map(row => ({
			name: row.name,
			on: row.on,
			checked: row.checked,
			children: row.children.map(child => ({ name: child.name, on: child.on, toggleable: child.toggleable })),
		})), [
			{
				name: 'Blocked',
				on: false,
				checked: false,
				children: [{ name: 'blocked-server', on: false, toggleable: false }],
			},
			{
				name: 'Required',
				on: true,
				checked: true,
				children: [{ name: 'required-server', on: true, toggleable: true }],
			},
		]);
	});

	test('a workspace decision wins and makes the switch save for the workspace, only when the session has a workspace', () => {
		const servers = [
			server('off-here', 'running', { user: true, workspace: false, workspaceSupported: true }),
			server('on-here', 'running', { user: false, workspace: true, workspaceSupported: true }),
			server('user-only', 'running', { user: true, workspace: false, workspaceSupported: false }),
		];
		const project = (workspaceLabel: string | undefined) => getCustomizationsPanelRows(input({ workspaceLabel, mcpServers: servers }))
			.map(row => ({ name: row.name, description: row.description, checked: row.checked, scope: row.scope, toggleTitle: row.toggleTitle }));

		assert.deepStrictEqual({ withWorkspace: project('vscode'), withoutWorkspace: project(undefined) }, {
			withWorkspace: [
				{ name: 'off-here', description: 'User \u00b7 Off in this workspace', checked: false, scope: 'workspace', toggleTitle: 'Turn On in vscode' },
				{ name: 'on-here', description: 'User \u00b7 On in this workspace', checked: true, scope: 'workspace', toggleTitle: 'Turn Off in vscode' },
				{ name: 'user-only', description: 'User', checked: true, scope: 'user', toggleTitle: 'Turn Off Everywhere' },
			],
			withoutWorkspace: [
				{ name: 'off-here', description: 'User', checked: true, scope: 'user', toggleTitle: 'Turn Off Everywhere' },
				{ name: 'on-here', description: 'User \u00b7 Off', checked: false, scope: 'user', toggleTitle: 'Turn On Everywhere' },
				{ name: 'user-only', description: 'User', checked: true, scope: 'user', toggleTitle: 'Turn Off Everywhere' },
			],
		});
	});

	test('toggling saves at one scope and clears a workspace decision that would match the user decision', () => {
		const ws = (user: boolean, workspace: boolean | undefined): ICustomizationsPanelEnablement => ({ user, workspace, workspaceSupported: true });
		assert.deepStrictEqual({
			userOff: getEnablementWrites(ws(true, undefined), 'user', false),
			userOffKeepsDifferentWorkspace: getEnablementWrites(ws(true, true), 'user', false),
			userOnClearsMatchingWorkspace: getEnablementWrites(ws(false, true), 'user', true),
			workspaceOff: getEnablementWrites(ws(true, undefined), 'workspace', false),
			workspaceBackToUser: getEnablementWrites(ws(true, false), 'workspace', true),
			workspaceUnchanged: getEnablementWrites(ws(true, false), 'workspace', false),
		}, {
			userOff: [{ scope: 'user', enabled: false }],
			userOffKeepsDifferentWorkspace: [{ scope: 'user', enabled: false }],
			userOnClearsMatchingWorkspace: [{ scope: 'user', enabled: true }, { scope: 'workspace', enabled: undefined }],
			workspaceOff: [{ scope: 'workspace', enabled: false }],
			workspaceBackToUser: [{ scope: 'workspace', enabled: undefined }],
			workspaceUnchanged: [],
		});
	});

	test('row menus offer workspace items only where the item supports them', () => {
		const overridden: ICustomizationsPanelEnablement = { user: true, workspace: false, workspaceSupported: true };
		const value = input({
			mcpServers: [server('GitHub', 'signInRequired'), server('linear', 'running', overridden)],
			extensions: [{ id: 'ext:pr', name: 'GitHub Pull Requests', publisher: 'GitHub', enabledTools: 3, totalTools: 5 }],
		});
		const listed = getCustomizationsPanelRows(value);
		const menu = (row: ICustomizationsPanelRow) =>
			getCustomizationsPanelMenu(row, value.workspaceLabel).map(group => group.map(item => item.enabled ? item.label : `(${item.label})`));

		assert.deepStrictEqual({
			needsSignIn: menu(listed.find(row => row.name === 'GitHub')!),
			workspaceOverride: menu(listed.find(row => row.name === 'linear')!),
			extension: menu(listed.find(row => row.kind === 'extension')!),
		}, {
			needsSignIn: [['Show Details', 'Sign In'], ['Turn Off in vscode', 'Turn Off Everywhere'], ['Manage in Customizations...']],
			workspaceOverride: [['Show Details'], ['Turn On in vscode', 'Turn Off Everywhere', 'Use User Setting in vscode'], ['Manage in Customizations...']],
			extension: [['Show Details'], ['Turn On Everywhere'], ['Manage in Customizations...']],
		});
	});
});
