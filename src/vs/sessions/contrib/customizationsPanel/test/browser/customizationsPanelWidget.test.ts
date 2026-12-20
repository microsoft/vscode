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
import { ICustomizationsPanelInput } from '../../common/customizationsPanelModel.js';

suite('CustomizationsPanelWidget', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('servers that need attention are listed under Needs attention, with their status and action, until they are turned off', () => {
		const instantiationService = workbenchInstantiationService(undefined, store);
		const calls: string[] = [];
		const createInput = (gitHubOn: boolean): ICustomizationsPanelInput => {
			return {
				sessionResource: 'session',
				mcpServers: [
					{ id: 'mcp:filesystem', name: 'Filesystem', source: 'User', state: 'running', enabled: true },
					{ id: 'mcp:github', name: 'GitHub', source: 'User', state: 'signInRequired', enabled: gitHubOn },
					{ id: 'mcp:slack', name: 'Slack', source: 'User', state: 'failed', enabled: true },
				],
			};
		};
		const input = observableValue<ICustomizationsPanelInput>('input', createInput(true));
		const dataSource: ICustomizationsPanelDataSource = {
			input,
			setEnabled: async (row, enabled) => { calls.push(`setEnabled ${row.name} ${enabled}`); },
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
			const header = row.querySelector('.ai-customization-group-header');
			if (header) {
				return `# ${header.querySelector('.group-label')?.textContent} (${header.querySelector('.group-count')?.textContent})`;
			}
			const status = row.querySelector<HTMLElement>('.customizations-panel-row-status');
			const action = row.querySelector<HTMLElement>('.customizations-panel-row-attention-action');
			return [
				row.querySelector('.customizations-panel-row-label')?.textContent,
				visible(status) ? (status!.classList.contains('error') ? 'error' : 'warning') : '-',
				visible(action) ? action!.textContent : '-',
				row.querySelector('[role="switch"]')?.getAttribute('aria-checked'),
				`${row.getAttribute('aria-posinset')} of ${row.getAttribute('aria-setsize')}`,
			].join(' | ');
		});
		const rowOf = (name: string) => rowElements().find(row => row.querySelector('.customizations-panel-row-label')?.textContent === name)!;
		const actionOf = (name: string) => rowOf(name).querySelector<HTMLElement>('.customizations-panel-row-attention-action')!;

		const needsAttention = read();
		actionOf('GitHub').click();
		actionOf('Slack').click();
		// Select GitHub and turn it off with Space; the host then echoes the new state.
		rowOf('GitHub').querySelector<HTMLElement>('.customizations-panel-row-label')!.click();
		container.querySelector('.monaco-list')!.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', keyCode: 32, bubbles: true }));
		input.set(createInput(false), undefined);
		const gitHubOff = read();
		const ariaLabels = rowElements().map(row => row.getAttribute('aria-label'));
		const focused = container.querySelector('.monaco-list-row.focused .customizations-panel-row-label')?.textContent;

		assert.deepStrictEqual({ needsAttention, gitHubOff, ariaLabels, focused, calls }, {
			needsAttention: ['Filesystem | - | - | true | 1 of 1', '# Needs attention (2)', 'GitHub | warning | Sign In | true | 1 of 2', 'Slack | error | Show Output | true | 2 of 2'],
			gitHubOff: ['Filesystem | - | - | true | 1 of 2', 'GitHub | - | - | false | 2 of 2', '# Needs attention (1)', 'Slack | error | Show Output | true | 1 of 1'],
			ariaLabels: ['Filesystem, User, On', 'GitHub, User, Off', 'Needs attention, 1 items. MCP servers that are on, but need you to sign in or couldn\'t start.', 'Slack, User, Couldn\'t start'],
			focused: 'GitHub',
			calls: ['signIn GitHub', 'showOutput Slack', 'showDetails GitHub', 'setEnabled GitHub false'],
		});
	});

	test('a focused, selected row keeps its focus and selection when it moves out of Needs attention past other rows', () => {
		const instantiationService = workbenchInstantiationService(undefined, store);
		const createInput = (bravoOn: boolean): ICustomizationsPanelInput => ({
			sessionResource: 'session',
			mcpServers: [
				{ id: 'mcp:alpha', name: 'Alpha', source: 'User', state: 'running', enabled: true },
				{ id: 'mcp:bravo', name: 'Bravo', source: 'User', state: 'failed', enabled: bravoOn },
				{ id: 'mcp:charlie', name: 'Charlie', source: 'User', state: 'running', enabled: true },
				{ id: 'mcp:slack', name: 'Slack', source: 'User', state: 'failed', enabled: true },
			],
		});
		const input = observableValue<ICustomizationsPanelInput>('input', createInput(true));
		const dataSource: ICustomizationsPanelDataSource = {
			input,
			setEnabled: async () => { },
			signIn: async () => { },
			showOutput: async () => { },
			showDetails: async () => { },
			manage: async () => { },
		};
		const container = mainWindow.document.body.appendChild(mainWindow.document.createElement('div'));
		store.add(toDisposable(() => container.remove()));
		const widget = store.add(instantiationService.createInstance(CustomizationsPanelWidget, container, dataSource));
		widget.layout(400, 300);
		const labelOf = (selector: string) => container.querySelector(`${selector} .customizations-panel-row-label`)?.textContent;

		[...container.querySelectorAll<HTMLElement>('.customizations-panel-row-label')].find(label => label.textContent === 'Bravo')!.click();
		input.set(createInput(false), undefined);

		assert.deepStrictEqual({ focused: labelOf('.monaco-list-row.focused'), selected: labelOf('.monaco-list-row.selected') }, { focused: 'Bravo', selected: 'Bravo' });
	});

	test('the Needs attention heading is a label: arrow keys skip it, and clicking it neither focuses nor selects it', () => {
		class TestWidget extends CustomizationsPanelWidget {
			focusNext(): void { this.tree.focusNext(); }
			focusPrevious(): void { this.tree.focusPrevious(); }
		}
		const instantiationService = workbenchInstantiationService(undefined, store);
		const createInput = (withFilesystem: boolean): ICustomizationsPanelInput => {
			return {
				sessionResource: 'session',
				mcpServers: [
					...(withFilesystem ? [{ id: 'mcp:filesystem', name: 'Filesystem', source: 'User', state: 'running' as const, enabled: true }] : []),
					{ id: 'mcp:github', name: 'GitHub', source: 'User', state: 'signInRequired', enabled: true },
				],
			};
		};
		const input = observableValue<ICustomizationsPanelInput>('input', createInput(true));
		const calls: string[] = [];
		const dataSource: ICustomizationsPanelDataSource = {
			input,
			setEnabled: async () => { },
			signIn: async () => { },
			showOutput: async () => { },
			showDetails: async row => { calls.push(`showDetails ${row.name}`); },
			manage: async () => { },
		};
		const container = mainWindow.document.body.appendChild(mainWindow.document.createElement('div'));
		store.add(toDisposable(() => container.remove()));
		const widget = store.add(instantiationService.createInstance(TestWidget, container, dataSource));
		widget.layout(400, 300);

		const labelOf = (row: Element | null) => !row ? '-' : row.classList.contains('customizations-panel-heading-row') ? 'heading' : row.querySelector('.customizations-panel-row-label')?.textContent;
		const read = () => `focused ${labelOf(container.querySelector('.monaco-list-row.focused'))}, selected ${labelOf(container.querySelector('.monaco-list-row.selected'))}`;
		const clickHeading = () => container.querySelector<HTMLElement>('.customizations-panel-heading-row .group-label')!.click();
		const steps: string[] = [];

		widget.focus();
		steps.push(read());
		widget.focusNext();
		steps.push(read());
		widget.focusPrevious();
		steps.push(read());
		container.querySelector<HTMLElement>('.customizations-panel-row-label')!.click();
		clickHeading();
		steps.push(read());
		// When the heading is first, focusing the list starts at the first server under it.
		input.set(createInput(false), undefined);
		clickHeading();
		steps.push(read());
		widget.focus();
		steps.push(read());

		assert.deepStrictEqual({ steps, calls }, {
			steps: [
				'focused Filesystem, selected -',
				'focused GitHub, selected -',
				'focused Filesystem, selected -',
				'focused Filesystem, selected Filesystem',
				'focused -, selected -',
				'focused GitHub, selected -',
			],
			calls: ['showDetails Filesystem'],
		});
	});

	test('a row change redraws only that row, and an added or removed row keeps the other rows, their artwork and their positions right', () => {
		const instantiationService = workbenchInstantiationService(undefined, store);
		const createInput = (workIqOn: boolean, slackState: 'running' | 'signInRequired' | 'failed' = 'running'): ICustomizationsPanelInput => {
			return {
				sessionResource: 'session',
				mcpServers: [
					{ id: 'mcp:hstack', name: 'hstack', source: 'hstack plugin', icon: URI.file('/icons/hstack.png'), state: 'running', enabled: true },
					{ id: 'mcp:slack', name: 'Slack', source: 'User', icon: URI.file('/icons/slack.png'), state: slackState, enabled: true },
					{ id: 'mcp:workiq', name: 'Work IQ', source: 'User', icon: URI.file('/icons/workiq.png'), state: 'running', enabled: workIqOn },
				],
			};
		};
		const input = observableValue<ICustomizationsPanelInput>('input', createInput(true));
		const dataSource: ICustomizationsPanelDataSource = {
			input,
			setEnabled: async () => { },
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

		// A server that needs attention moves under Needs attention; a later status change there redraws only its row.
		input.set(createInput(false, 'signInRequired'), undefined);
		observer.takeRecords();
		const slackFailed = update(createInput(false, 'failed'));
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
			mcpServers: [...value.mcpServers, { id: 'mcp:azure', name: 'Azure', source: 'User', state: 'running', enabled: true }],
		});
		const azureAdded = change(withAzure(createInput(false, 'failed')), names);
		const slackRemoved = change(withAzure({ ...createInput(false), mcpServers: createInput(false).mcpServers.filter(server => server.name !== 'Slack') }), ['Azure', 'hstack', 'Work IQ']);

		assert.deepStrictEqual({ turnedOff, echoed, slackFailed, azureAdded, slackRemoved }, {
			turnedOff: { redrawnRows: ['Work IQ'], keptArtwork: names, workIq: 'User, false' },
			echoed: { redrawnRows: [], keptArtwork: names, workIq: 'User, false' },
			slackFailed: { redrawnRows: ['Slack'], keptArtwork: names, workIq: 'User, false' },
			azureAdded: { keptRows: names, keptArtwork: names, positions: ['hstack 2 of 3', 'Slack 1 of 1', 'Work IQ 3 of 3'] },
			slackRemoved: { keptRows: ['Azure', 'hstack', 'Work IQ'], keptArtwork: ['hstack', 'Work IQ'], positions: ['Azure 1 of 3', 'hstack 2 of 3', 'Work IQ 3 of 3'] },
		});
	});

	test('blocked servers explain their disabled switches and keyboard and pointer toggles use session state', () => {
		const instantiationService = workbenchInstantiationService(undefined, store);
		const calls: { session: string; enabled: boolean }[] = [];
		const input = observableValue<ICustomizationsPanelInput>('input', {
			sessionResource: 'session',
			mcpServers: [{ id: 'mcp:server', name: 'Server', source: 'Security', state: 'stopped', enabled: false, readOnlyReason: 'Disabled because the Security plugin is off' }],
		});
		const dataSource: ICustomizationsPanelDataSource = {
			input,
			setEnabled: async (row, enabled) => { calls.push({ session: row.sessionResource, enabled }); },
			signIn: async () => { },
			showOutput: async () => { },
			showDetails: async () => { },
			manage: async () => { },
		};
		const container = mainWindow.document.body.appendChild(mainWindow.document.createElement('div'));
		store.add(toDisposable(() => container.remove()));
		const widget = store.add(instantiationService.createInstance(CustomizationsPanelWidget, container, dataSource));
		widget.layout(300, 320);
		widget.focus();
		const pressSpace = () => container.querySelector('.monaco-list')!.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', keyCode: 32, bubbles: true }));
		const read = () => ({
			description: container.querySelector('.customizations-panel-row-description')?.textContent,
			ariaLabel: container.querySelector('[role="switch"]')?.getAttribute('aria-label'),
			disabled: container.querySelector<HTMLButtonElement>('[role="switch"]')?.disabled,
			checked: container.querySelector('[role="switch"]')?.getAttribute('aria-checked'),
		});
		const blocked = read();
		pressSpace();
		container.querySelector<HTMLElement>('[role="switch"]')!.click();
		const blockedCalls = [...calls];
		input.set({ sessionResource: 'session', mcpServers: [{ ...input.get().mcpServers[0], readOnlyReason: undefined }] }, undefined);
		widget.focus();
		pressSpace();
		container.querySelector<HTMLElement>('[role="switch"]')!.click();
		container.querySelector<HTMLElement>('[role="switch"]')!.click();
		const pending = read().checked;
		input.set({ sessionResource: 'session', mcpServers: [{ ...input.get().mcpServers[0], enabled: true }] }, undefined);
		const confirmed = read().checked;
		assert.deepStrictEqual({ blocked, blockedCalls, pending, confirmed, calls }, {
			blocked: { description: 'Security \u00b7 Disabled because the Security plugin is off', ariaLabel: 'Server: Disabled because the Security plugin is off', disabled: true, checked: 'false' },
			blockedCalls: [],
			pending: 'false',
			confirmed: 'true',
			calls: [{ session: 'session', enabled: true }, { session: 'session', enabled: true }, { session: 'session', enabled: true }],
		});
	});

});
