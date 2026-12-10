/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { getCustomizationsPanelMenu, getCustomizationsPanelRows, ICustomizationsPanelMcpServer } from '../../common/customizationsPanelModel.js';

function server(name: string, overrides: Partial<ICustomizationsPanelMcpServer> = {}): ICustomizationsPanelMcpServer {
	return { id: `mcp:${name}`, name, source: 'User', enabled: true, state: 'running', ...overrides };
}

function rows(mcpServers: ICustomizationsPanelMcpServer[]) {
	return getCustomizationsPanelRows({ sessionResource: 'agent-host-copilotcli:/session', mcpServers });
}

suite('CustomizationsPanelModel', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('lists plugin-provided and standalone MCP servers together without moving attention rows', () => {
		assert.deepStrictEqual(rows([
			server('Vault', { source: 'Security', state: 'signInRequired' }),
			server('GitHub', { state: 'signInRequired' }),
			server('semgrep', { source: 'Security', state: 'failed' }),
			server('Azure', { state: 'stopped' }),
		]).map(row => ({ name: row.name, description: row.description, enabled: row.enabled, attention: row.attention })), [
			{ name: 'Azure', description: 'User', enabled: true, attention: undefined },
			{ name: 'GitHub', description: 'User', enabled: true, attention: 'signIn' },
			{ name: 'semgrep', description: 'Security', enabled: true, attention: 'failed' },
			{ name: 'Vault', description: 'Security', enabled: true, attention: 'signIn' },
		]);
	});

	test('off and blocked servers need no attention, and blocked rows explain why', () => {
		assert.deepStrictEqual(rows([
			server('GitHub', { state: 'signInRequired', enabled: false }),
			server('semgrep', { source: 'Security', state: 'failed', enabled: false, readOnlyReason: 'Disabled because the Security plugin is off' }),
		]).map(row => ({ description: row.description, enabled: row.enabled, toggleable: row.toggleable, toggleTitle: row.toggleTitle, attention: row.attention })), [
			{ description: 'User', enabled: false, toggleable: true, toggleTitle: 'Turn On for This Session', attention: undefined },
			{ description: 'Security \u00b7 Disabled because the Security plugin is off', enabled: false, toggleable: false, toggleTitle: 'Disabled because the Security plugin is off', attention: undefined },
		]);
	});

	test('a reason that applies to the whole session disables every switch without repeating it in each row', () => {
		assert.deepStrictEqual(getCustomizationsPanelRows({
			sessionResource: 'local:/session',
			readOnlyReason: 'Unsupported',
			mcpServers: [server('Filesystem', { enabled: false }), server('Postgres', { state: 'failed' })],
		}).map(row => ({ description: row.description, toggleable: row.toggleable, toggleTitle: row.toggleTitle, attention: row.attention })), [
			{ description: 'User', toggleable: false, toggleTitle: 'Unsupported', attention: undefined },
			{ description: 'User', toggleable: false, toggleTitle: 'Unsupported', attention: 'failed' },
		]);
	});

	test('menus contain only session enablement, details, attention and management actions', () => {
		const listed = rows([
			server('GitHub', { state: 'signInRequired' }),
			server('Off', { enabled: false }),
			server('Blocked', { enabled: false, readOnlyReason: 'Plugin disabled' }),
		]);
		assert.deepStrictEqual(listed.map(row => ({
			name: row.name,
			groups: getCustomizationsPanelMenu(row).map(group => group.map(item => ({ label: item.label, enabled: item.enabled }))),
		})), [
			{ name: 'Blocked', groups: [[{ label: 'Show Details', enabled: true }], [{ label: 'Turn On for This Session', enabled: false }], [{ label: 'Manage in Customizations...', enabled: true }]] },
			{ name: 'GitHub', groups: [[{ label: 'Show Details', enabled: true }, { label: 'Sign In', enabled: true }], [{ label: 'Turn Off for This Session', enabled: true }], [{ label: 'Manage in Customizations...', enabled: true }]] },
			{ name: 'Off', groups: [[{ label: 'Show Details', enabled: true }], [{ label: 'Turn On for This Session', enabled: true }], [{ label: 'Manage in Customizations...', enabled: true }]] },
		]);
	});
});
