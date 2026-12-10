/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { observableValue } from '../../../../../base/common/observable.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { workbenchInstantiationService } from '../../../../../workbench/test/browser/workbenchTestServices.js';
import { ICustomizationsPanelDataSource } from '../../browser/customizationsPanelDataSource.js';
import { CustomizationsPanelWidget } from '../../browser/customizationsPanelWidget.js';
import { ICustomizationsPanelEnablement, ICustomizationsPanelInput } from '../../common/customizationsPanelModel.js';

suite('CustomizationsPanelWidget', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('a server that needs attention keeps its place, with its status and action, until it is turned off', () => {
		const instantiationService = workbenchInstantiationService(undefined, store);
		const calls: string[] = [];
		const createInput = (gitHubOn: boolean): ICustomizationsPanelInput => {
			const enablement = (user: boolean): ICustomizationsPanelEnablement => ({ user, workspace: undefined, workspaceSupported: false });
			return {
				workspaceLabel: undefined,
				plugins: [],
				mcpServers: [
					{ id: 'mcp:filesystem', name: 'Filesystem', source: 'User', state: 'running', enablement: enablement(true) },
					{ id: 'mcp:github', name: 'GitHub', source: 'User', state: 'signInRequired', enablement: enablement(gitHubOn) },
					{ id: 'mcp:slack', name: 'Slack', source: 'User', state: 'failed', enablement: enablement(true) },
				],
				extensions: [],
			};
		};
		const input = observableValue<ICustomizationsPanelInput>('input', createInput(true));
		const dataSource: ICustomizationsPanelDataSource = {
			input,
			setEnabled: async () => { },
			useUserSetting: async () => { },
			signIn: async row => { calls.push(`signIn ${row.name}`); },
			showOutput: async row => { calls.push(`showOutput ${row.name}`); },
			showDetails: async row => { calls.push(`showDetails ${row.name}`); },
			manage: async () => { },
		};
		const container = mainWindow.document.body.appendChild(mainWindow.document.createElement('div'));
		store.add(toDisposable(() => container.remove()));
		const widget = store.add(instantiationService.createInstance(CustomizationsPanelWidget, container, dataSource));
		widget.layout(400, 300);

		const rowElements = () => [...container.querySelectorAll<HTMLElement>('.monaco-list-row')];
		const visible = (element: HTMLElement | null) => !!element && element.style.display !== 'none';
		const read = () => rowElements().map(row => {
			const status = row.querySelector<HTMLElement>('.customizations-panel-row-status');
			const action = row.querySelector<HTMLElement>('.customizations-panel-row-attention-action');
			return [
				row.querySelector('.customizations-panel-row-label')?.textContent,
				visible(status) ? (status!.classList.contains('error') ? 'error' : 'warning') : '-',
				visible(action) ? action!.textContent : '-',
				row.querySelector('[role="switch"]')?.getAttribute('aria-checked'),
			].join(' | ');
		});
		const actionOf = (name: string) => rowElements()
			.find(row => row.querySelector('.customizations-panel-row-label')?.textContent === name)!
			.querySelector<HTMLElement>('.customizations-panel-row-attention-action')!;

		const needsAttention = read();
		actionOf('GitHub').click();
		actionOf('Slack').click();
		const gitHubRow = rowElements()[1];
		input.set(createInput(false), undefined);
		const gitHubOff = read();

		assert.deepStrictEqual({ needsAttention, gitHubOff, keptRow: rowElements()[1] === gitHubRow, calls }, {
			needsAttention: ['Filesystem | - | - | true', 'GitHub | warning | Sign In | true', 'Slack | error | Show Output | true'],
			gitHubOff: ['Filesystem | - | - | true', 'GitHub | - | - | false', 'Slack | error | Show Output | true'],
			keptRow: true,
			calls: ['signIn GitHub', 'showOutput Slack'],
		});
	});

	test('a row change redraws only that row, and an added or removed row keeps the other rows, their artwork and their positions right', () => {
		const instantiationService = workbenchInstantiationService(undefined, store);
		const createInput = (workIqOn: boolean, failing: readonly string[] = []): ICustomizationsPanelInput => {
			const enablement = (user: boolean): ICustomizationsPanelEnablement => ({ user, workspace: undefined, workspaceSupported: false });
			const state = (name: string) => failing.includes(name) ? 'failed' : 'running';
			return {
				workspaceLabel: undefined,
				plugins: [{
					id: 'plugin:hstack', name: 'hstack', source: 'Marketplace', icon: URI.file('/icons/hstack.png'), enablement: enablement(true),
					mcpServers: [{ id: 'mcp:hstack-server', name: 'hstack-server', source: 'hstack', state: 'running', enablement: enablement(true) }],
				}],
				mcpServers: [
					{ id: 'mcp:slack', name: 'Slack', source: 'User', icon: URI.file('/icons/slack.png'), state: state('Slack'), enablement: enablement(true) },
					{ id: 'mcp:workiq', name: 'Work IQ', source: 'User', icon: URI.file('/icons/workiq.png'), state: state('Work IQ'), enablement: enablement(workIqOn) },
				],
				extensions: [],
			};
		};
		const input = observableValue<ICustomizationsPanelInput>('input', createInput(true));
		const dataSource: ICustomizationsPanelDataSource = {
			input,
			setEnabled: async () => { },
			useUserSetting: async () => { },
			signIn: async () => { },
			showOutput: async () => { },
			showDetails: async () => { },
			manage: async () => { },
		};
		const container = mainWindow.document.body.appendChild(mainWindow.document.createElement('div'));
		store.add(toDisposable(() => container.remove()));
		const widget = store.add(instantiationService.createInstance(CustomizationsPanelWidget, container, dataSource));
		widget.layout(400, 300);

		const names = ['hstack', 'Slack', 'Work IQ'];
		const rowOf = (name: string) => [...container.querySelectorAll<HTMLElement>('.monaco-list-row')]
			.find(row => row.querySelector('.customizations-panel-row-label')?.textContent === name)!;
		const readArtwork = () => names.map(name => rowOf(name).querySelector('img'));
		const observer = new MutationObserver(() => { });
		observer.observe(container, { subtree: true, childList: true, attributes: true, attributeOldValue: true, characterData: true });
		const update = (value: ICustomizationsPanelInput) => {
			const artwork = readArtwork();
			input.set(value, undefined);
			// The list rewrites the positions of the rows after a changed one, which leaves them as they were.
			const records = observer.takeRecords().filter(record => record.type !== 'attributes' || (record.target as Element).getAttribute(record.attributeName!) !== record.oldValue);
			const after = readArtwork();
			return {
				redrawnRows: names.filter(name => records.some(record => rowOf(name).contains(record.target))),
				keptArtwork: names.filter((_, index) => !!artwork[index] && artwork[index] === after[index]),
				workIq: `${rowOf('Work IQ').querySelector('.customizations-panel-row-description')?.textContent}, ${rowOf('Work IQ').querySelector('[role="switch"]')?.getAttribute('aria-checked')}`,
			};
		};

		// A switch change makes the data source emit the new state more than once, as the host echoes it.
		const turnedOff = update(createInput(false));
		const echoed = update(createInput(false));

		// A server that fails to start shows it in its own row.
		const slackFailed = update(createInput(false, ['Slack']));
		observer.disconnect();

		// Adding or removing a row changes the positions of the rows that stay, above and below it.
		const change = (value: ICustomizationsPanelInput, staying: readonly string[]) => {
			const rowsBefore = staying.map(rowOf);
			const artworkBefore = staying.map(name => rowOf(name).querySelector('img'));
			input.set(value, undefined);
			return {
				keptRows: staying.filter((name, index) => rowOf(name) === rowsBefore[index]),
				keptArtwork: staying.filter((name, index) => !!artworkBefore[index] && rowOf(name).querySelector('img') === artworkBefore[index]),
				positions: staying.map(name => `${name} ${rowOf(name).getAttribute('aria-posinset')} of ${rowOf(name).getAttribute('aria-setsize')}`),
			};
		};
		const withAzure = (value: ICustomizationsPanelInput): ICustomizationsPanelInput => ({
			...value,
			mcpServers: [...value.mcpServers, { id: 'mcp:azure', name: 'Azure', source: 'User', state: 'running', enablement: { user: true, workspace: undefined, workspaceSupported: false } }],
		});
		const azureAdded = change(withAzure(createInput(false, ['Slack'])), names);
		const slackRemoved = change(withAzure({ ...createInput(false), mcpServers: createInput(false).mcpServers.filter(server => server.name !== 'Slack') }), ['Azure', 'hstack', 'Work IQ']);

		assert.deepStrictEqual({ turnedOff, echoed, slackFailed, azureAdded, slackRemoved }, {
			turnedOff: { redrawnRows: ['Work IQ'], keptArtwork: names, workIq: 'User · Off, false' },
			echoed: { redrawnRows: [], keptArtwork: names, workIq: 'User · Off, false' },
			slackFailed: { redrawnRows: ['Slack'], keptArtwork: names, workIq: 'User · Off, false' },
			azureAdded: { keptRows: names, keptArtwork: names, positions: ['hstack 2 of 4', 'Slack 3 of 4', 'Work IQ 4 of 4'] },
			slackRemoved: { keptRows: ['Azure', 'hstack', 'Work IQ'], keptArtwork: ['hstack', 'Work IQ'], positions: ['Azure 1 of 3', 'hstack 2 of 3', 'Work IQ 3 of 3'] },
		});
	});
});
