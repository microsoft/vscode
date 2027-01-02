/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as DOM from '../../../../../../base/browser/dom.js';
import { IAction } from '../../../../../../base/common/actions.js';
import { DeferredPromise, timeout } from '../../../../../../base/common/async.js';
import { Event } from '../../../../../../base/common/event.js';
import { toDisposable } from '../../../../../../base/common/lifecycle.js';
import { constObservable, observableValue } from '../../../../../../base/common/observable.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { ICommandService } from '../../../../../../platform/commands/common/commands.js';
import { IContextMenuService } from '../../../../../../platform/contextview/browser/contextView.js';
import { ICustomizationMarketplaceService } from '../../../../../../platform/customizationMarketplace/common/customizationMarketplaceService.js';
import { IConfirmation, IDialogService } from '../../../../../../platform/dialogs/common/dialogs.js';
import { IFileService } from '../../../../../../platform/files/common/files.js';
import { IHoverService } from '../../../../../../platform/hover/browser/hover.js';
import { NullHoverService } from '../../../../../../platform/hover/test/browser/nullHoverService.js';
import { INotificationService } from '../../../../../../platform/notification/common/notification.js';
import { workbenchInstantiationService } from '../../../../../test/browser/workbenchTestServices.js';
import { PluginMarketplacesWidget } from '../../../browser/aiCustomization/pluginMarketplacesWidget.js';
import { AICustomizationManagementCommands, AICustomizationManagementSection } from '../../../common/aiCustomizationWorkspaceService.js';
import { ICustomizationHarnessOperations } from '../../../common/customizationHarness/customizationHarness.js';
import { ICustomizationInventory } from '../../../common/customizationHarness/customizationHarnessTypes.js';
import { ICustomizationMarketplace, ICustomizationMarketplaceOperations } from '../../../common/customizationHarness/customizationMarketplaceOperations.js';
import { ICustomizationHarnessService } from '../../../common/customizationHarnessService.js';
import '../../../browser/aiCustomization/media/aiCustomizationManagement.css';

suite('PluginMarketplacesWidget', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const session = URI.parse('test:/session');
	const marketplace = (id: string, overrides: Partial<ICustomizationMarketplace> = {}): ICustomizationMarketplace => ({
		id, label: id, source: `owner/${id}`, isDefault: false, managed: false, available: true, ...overrides,
	});

	/** Marketplace operations whose inventory a test changes, recording the operations the page runs. */
	class TestMarketplaceOperations extends mock<ICustomizationMarketplaceOperations>() {
		readonly calls: unknown[][] = [];
		override readonly marketplaces = observableValue<ICustomizationInventory<ICustomizationMarketplace>>('marketplaces', { resolved: true, items: [] });
		refreshResult: (marketplaceId?: string) => { marketplaceId: string; error?: string }[] = marketplaceId => marketplaceId ? [{ marketplaceId }] : [];
		removeResult: (force: boolean) => { removed: boolean; dependentPlugins?: string[] } = () => ({ removed: true });

		constructor(marketplaces: readonly ICustomizationMarketplace[] = []) {
			super();
			this.marketplaces.set({ resolved: true, items: marketplaces }, undefined);
		}
		override async refresh(marketplaceId?: string) {
			this.calls.push(['refresh', marketplaceId]);
			return this.refreshResult(marketplaceId);
		}
		override async remove(marketplaceId: string, options?: { readonly force?: boolean }) {
			this.calls.push(['remove', marketplaceId, options]);
			return this.removeResult(!!options?.force);
		}
	}

	function toHarnessOperations(marketplaces: ICustomizationMarketplaceOperations | undefined): ICustomizationHarnessOperations {
		return { sessionResource: session, marketplaces: constObservable(marketplaces), plugins: constObservable(undefined), mcpServers: constObservable(undefined), catalog: constObservable(undefined) };
	}

	async function createFixture(operations: ICustomizationMarketplaceOperations | undefined, options: { existingFolders?: readonly URI[] } = {}) {
		const instantiationService = workbenchInstantiationService({}, store);
		const commands: { id: string; args: unknown[] }[] = [];
		const errors: string[] = [];
		const infos: string[] = [];
		const confirmations: IConfirmation[] = [];
		const state = { confirm: true, back: 0 };
		let actions: readonly IAction[] = [];
		const activeOperations = observableValue<ICustomizationHarnessOperations | undefined>('activeOperations', toHarnessOperations(operations));
		instantiationService.stub(ICustomizationHarnessService, new class extends mock<ICustomizationHarnessService>() {
			override readonly activeSessionResource = constObservable(session);
			override readonly activeOperations = activeOperations;
		}());
		instantiationService.stub(ICustomizationMarketplaceService, new class extends mock<ICustomizationMarketplaceService>() {
			override readonly onDidChangeSources = Event.None;
			override getPluginMarketplaceSourceId(_sessionResource: URI, marketplace: ICustomizationMarketplace) {
				// The test's GitHub Feed includes the superseded marketplace.
				return marketplace.source.endsWith('superseded') ? undefined : `source.${marketplace.id}`;
			}
		}());
		instantiationService.stub(IHoverService, NullHoverService);
		instantiationService.stub(IFileService, new class extends mock<IFileService>() {
			override async exists(resource: URI) { return options.existingFolders?.some(folder => folder.toString() === resource.toString()) ?? false; }
		}());
		instantiationService.stub(ICommandService, new class extends mock<ICommandService>() {
			override async executeCommand<T>(id: string, ...args: unknown[]): Promise<T | undefined> {
				commands.push({ id, args });
				return undefined;
			}
		}());
		instantiationService.stub(INotificationService, new class extends mock<INotificationService>() {
			override error(error: string | Error): void { errors.push(String(error)); }
			override info(message: string): void { infos.push(message); }
		}());
		instantiationService.stub(IDialogService, new class extends mock<IDialogService>() {
			override async confirm(confirmation: IConfirmation) {
				confirmations.push(confirmation);
				return { confirmed: state.confirm };
			}
		}());
		instantiationService.stub(IContextMenuService, new class extends mock<IContextMenuService>() {
			override showContextMenu(delegate: Parameters<IContextMenuService['showContextMenu']>[0]): void {
				actions = delegate.getActions!();
				store.add(toDisposable(() => delegate.onHide?.(false)));
			}
		}());
		const container = DOM.append(DOM.getActiveDocument().body, DOM.$('.ai-customization-management-editor'));
		store.add(toDisposable(() => container.remove()));
		const widget = store.add(instantiationService.createInstance(PluginMarketplacesWidget, () => { state.back++; }));
		container.appendChild(widget.element);
		widget.layout(500, 700);
		widget.setVisible(true);
		const menu = (index = 0) => {
			const row = widget.element.querySelectorAll('.marketplace-list-item')[index];
			assert.ok(row, 'Expected a rendered marketplace row');
			row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, button: 2 }));
			return actions;
		};
		const run = (id: string, index = 0) => menu(index).find(action => action.id === id)!.run();
		const search = (value: string) => {
			const input = widget.element.querySelector('input')!;
			input.value = value;
			input.dispatchEvent(new InputEvent('input', { bubbles: true }));
		};
		const message = () => {
			const element = widget.element.querySelector<HTMLElement>('.marketplaces-message')!;
			const retry = widget.element.querySelector<HTMLElement>('.marketplaces-message + .monaco-button')!;
			return { text: element.textContent, visible: element.style.display !== 'none', retry: retry.style.display !== 'none' };
		};
		return { widget, commands, errors, infos, confirmations, state, menu, run, search, message, activeOperations };
	}

	test('aligns marketplace status messages with the search field at wide and narrow widths', async () => {
		const operations = new TestMarketplaceOperations();
		const fixture = await createFixture(operations);
		const container = DOM.append(fixture.widget.element.parentElement!, DOM.$('.plugin-content-container'));
		container.style.setProperty('--vscode-spacing-size400', '20px');
		container.style.setProperty('--vscode-spacing-size120', '12px');
		container.style.setProperty('--vscode-spacing-sizeNone', '0px');
		container.style.border = '0';
		container.appendChild(fixture.widget.element);
		const search = fixture.widget.element.querySelector<HTMLElement>('.list-search-and-button-container')!;
		const message = fixture.widget.element.querySelector<HTMLElement>('.marketplaces-message')!;
		const measure = () => {
			const searchBounds = search.getBoundingClientRect();
			const messageBounds = message.getBoundingClientRect();
			return {
				text: message.textContent,
				aligned: messageBounds.left + parseFloat(DOM.getWindow(message).getComputedStyle(message).paddingLeft) === searchBounds.left,
				width: messageBounds.width,
				searchWidth: searchBounds.width,
			};
		};
		const results = [];
		for (const width of [1200, 400]) {
			container.style.width = `${width}px`;
			fixture.search('');
			results.push(measure());
			fixture.search('missing');
			results.push(measure());
			operations.marketplaces.set({ resolved: true, items: [], error: 'Offline' }, undefined);
			results.push(measure());
			operations.marketplaces.set({ resolved: true, items: [] }, undefined);
		}
		assert.deepStrictEqual(results, [840, 360].flatMap(width => [
			{ text: 'No plugin marketplaces configured.', aligned: true, width, searchWidth: width },
			{ text: 'No matching marketplaces.', aligned: true, width, searchWidth: width },
			{ text: 'Failed to load marketplaces: Offline', aligned: true, width, searchWidth: width },
		]));
	});

	test('lists the harness\'s marketplaces with their provenance, searching with shared separator matching, and only lets the user remove their own', async () => {
		const fixture = await createFixture(new TestMarketplaceOperations([
			marketplace('team-plugins', { teamProvided: true, contentUri: URI.file('/cache/team-plugins') }),
			marketplace('enterprise', { managed: true }),
			marketplace('default', { isDefault: true }),
			marketplace('offline', { available: false }),
			marketplace('project', { workspaceProvided: true, contentUri: URI.from({ scheme: 'vscode-agent-host', authority: 'host', path: '/cache/project' }) }),
		]));
		const menus = [0, 1, 2, 3, 4].map(index => fixture.menu(index).filter(action => action.id !== 'vs.actions.separator').map(action => [action.id, action.enabled]));
		const content = fixture.widget.getAccessibilityContent();
		fixture.search('team plugins');
		assert.deepStrictEqual({
			menus,
			content,
			names: [...fixture.widget.element.querySelectorAll('.marketplace-list-item-name')].map(element => element.textContent),
		}, {
			menus: [
				[['browse', true], ['refresh', true], ['openFolder', true], ['remove', true]],
				[['browse', true], ['refresh', true]],
				[['browse', true], ['refresh', true]],
				[['browse', false], ['refresh', false], ['remove', true]],
				[['browse', true], ['refresh', true]],
			],
			content: [
				'Marketplaces',
				'team-plugins. owner/team-plugins. Managed by GitHub Team',
				'enterprise. owner/enterprise. Managed by Organization',
				'default. owner/default. Default',
				'offline. owner/offline. Unavailable',
				'project. owner/project. Workspace',
			].join('\n\n'),
			names: ['team-plugins'],
		});
	});

	test('browses and refreshes the selected marketplace and confirms removing it with its dependent plugins', async () => {
		const operations = new TestMarketplaceOperations([marketplace('team-plugins')]);
		operations.removeResult = force => force ? { removed: true } : { removed: false, dependentPlugins: ['example'] };
		const fixture = await createFixture(operations);
		await fixture.run('browse');
		await fixture.run('refresh');
		await fixture.run('remove');
		assert.deepStrictEqual({
			commands: fixture.commands,
			calls: operations.calls,
			confirmation: fixture.confirmations.map(value => [value.message, value.detail]),
			errors: fixture.errors,
		}, {
			commands: [{ id: AICustomizationManagementCommands.OpenMarketplace, args: [{ section: AICustomizationManagementSection.Plugins, searchQuery: '', sourceId: 'source.team-plugins' }] }],
			calls: [['refresh', 'team-plugins'], ['remove', 'team-plugins', undefined], ['remove', 'team-plugins', { force: true }]],
			confirmation: [['Remove marketplace \'team-plugins\' and uninstall its plugins?', 'The following plugins depend on this marketplace and will be uninstalled:\n\nexample']],
			errors: [],
		});
	});

	test('does not force removal after cancellation and reports the marketplace\'s refresh error', async () => {
		const operations = new TestMarketplaceOperations([marketplace('team')]);
		operations.removeResult = () => ({ removed: false, dependentPlugins: ['example'] });
		operations.refreshResult = marketplaceId => [{ marketplaceId: marketplaceId!, error: 'Offline' }];
		const fixture = await createFixture(operations);
		fixture.state.confirm = false;
		await fixture.run('remove');
		await fixture.run('refresh');
		assert.deepStrictEqual({ calls: operations.calls, errors: fixture.errors }, {
			calls: [['remove', 'team', undefined], ['refresh', 'team']],
			errors: ['Offline'],
		});
	});

	test('opens a downloaded marketplace\'s folder and explains one that isn\'t downloaded yet', async () => {
		const downloaded = URI.file('/cache/downloaded');
		const fixture = await createFixture(new TestMarketplaceOperations([
			marketplace('downloaded', { contentUri: downloaded }),
			marketplace('pending', { contentUri: URI.file('/cache/pending') }),
		]), { existingFolders: [downloaded] });
		await fixture.run('openFolder', 0);
		await fixture.run('openFolder', 1);
		assert.deepStrictEqual({ commands: fixture.commands, infos: fixture.infos }, {
			commands: [{ id: 'revealFileInOS', args: [downloaded] }],
			infos: ['This marketplace has not been downloaded yet.'],
		});
	});

	test('explains that the session\'s agent has no marketplaces and follows when it gets them', async () => {
		const fixture = await createFixture(undefined);
		const unavailable = fixture.message();
		fixture.activeOperations.set(toHarnessOperations(new TestMarketplaceOperations([marketplace('team')])), undefined);
		assert.deepStrictEqual({ unavailable, content: fixture.widget.getAccessibilityContent() }, {
			unavailable: { text: 'Plugin marketplaces aren\'t available for this session\'s agent.', visible: true, retry: false },
			content: 'Marketplaces\n\nteam. owner/team',
		});
	});

	test('shows loading and load errors, retries by refreshing, and ignores actions of a previous session\'s marketplaces', async () => {
		const previous = new TestMarketplaceOperations([marketplace('previous')]);
		const fixture = await createFixture(previous);
		const staleRemove = fixture.menu().find(action => action.id === 'remove')!;
		const current = new TestMarketplaceOperations();
		current.marketplaces.set({ resolved: false, items: [] }, undefined);
		fixture.activeOperations.set(toHarnessOperations(current), undefined);
		const loading = fixture.message();
		await staleRemove.run();
		current.marketplaces.set({ resolved: false, items: [], error: 'Cannot list' }, undefined);
		const failed = fixture.message();
		fixture.widget.element.querySelector<HTMLElement>('.marketplaces-message + .monaco-button')!.click();
		await Promise.resolve();
		current.marketplaces.set({ resolved: true, items: [marketplace('retried')] }, undefined);
		assert.deepStrictEqual({ loading, failed, calls: [previous.calls, current.calls], retried: fixture.widget.getAccessibilityContent(), message: fixture.message() }, {
			loading: { text: 'Loading marketplaces...', visible: true, retry: false },
			failed: { text: 'Failed to load marketplaces: Cannot list', visible: true, retry: true },
			calls: [[], [['refresh', undefined]]],
			retried: 'Marketplaces\n\nretried. owner/retried',
			message: { text: '', visible: false, retry: false },
		});
	});

	test('toggles auto-update for user marketplaces and shows managed marketplaces as admin-controlled', async () => {
		const toggled = new DeferredPromise<[string, boolean]>();
		const operations = new TestMarketplaceOperations([
			marketplace('team', { autoUpdate: false }),
			marketplace('enterprise', { managed: true }),
			marketplace('admin-on', { managed: true, autoUpdate: true, autoUpdateManaged: true }),
			marketplace('admin-off', { autoUpdate: false, autoUpdateManaged: true }),
			marketplace('default', { isDefault: true, autoUpdate: true }),
		]);
		operations.setAutoUpdate = async (marketplaceId, enabled) => { toggled.complete([marketplaceId, enabled]); };
		const fixture = await createFixture(operations);
		const rows = [...fixture.widget.element.querySelectorAll<HTMLElement>('.marketplace-list-item')];
		const describe = (row: HTMLElement) => {
			const toggle = row.querySelector<HTMLElement>('.monaco-switch');
			return {
				label: row.querySelector('.marketplace-list-item-auto-update-label')?.textContent,
				managed: !!row.querySelector('.marketplace-list-item-auto-update .codicon-briefcase'),
				toggle: toggle ? [toggle.getAttribute('aria-label'), toggle.getAttribute('aria-checked')] : undefined,
			};
		};
		const before = rows.map(describe);
		rows[0].querySelector<HTMLElement>('.monaco-switch')!.click();

		assert.deepStrictEqual({ before, adminLabel: fixture.widget.getAccessibilityContent().split('\n\n')[4], toggled: await toggled.p, errors: fixture.errors }, {
			before: [
				{ label: 'Auto Update', managed: false, toggle: ['Auto update plugins from team', 'false'] },
				{ label: undefined, managed: false, toggle: undefined },
				{ label: 'Auto Update On', managed: true, toggle: undefined },
				{ label: 'Auto Update Off', managed: true, toggle: undefined },
				{ label: undefined, managed: false, toggle: undefined },
			],
			adminLabel: 'admin-off. owner/admin-off. Auto update off, managed by your admin',
			toggled: ['team', true],
			errors: [],
		});
	});

	for (const outcome of ['success', 'failure', 'external focus'] as const) {
		test(`preserves marketplace switch focus after ${outcome} without stealing focus`, async () => {
			const pending = new DeferredPromise<void>();
			const operations = new TestMarketplaceOperations([marketplace('mine', { autoUpdate: false })]);
			operations.setAutoUpdate = async () => {
				await pending.p;
				if (outcome === 'failure') {
					throw new Error('Offline');
				}
				operations.marketplaces.set({ resolved: true, items: [marketplace('mine', { autoUpdate: true })] }, undefined);
			};
			const fixture = await createFixture(operations);
			const toggle = () => fixture.widget.element.querySelector<HTMLButtonElement>('.monaco-switch')!;
			toggle().focus();
			toggle().click();
			const whilePending = {
				disabled: toggle().disabled,
				rowFocused: fixture.widget.element.querySelector('.monaco-list') === DOM.getActiveElement(),
			};
			if (outcome === 'external focus') {
				fixture.widget.focus();
			}
			pending.complete();
			await timeout(0);
			assert.deepStrictEqual({
				whilePending,
				disabled: toggle().disabled,
				focused: DOM.getActiveElement() === (outcome === 'external focus' ? fixture.widget.element.querySelector('input') : toggle()),
				checked: toggle().getAttribute('aria-checked'),
				errors: fixture.errors,
			}, {
				whilePending: { disabled: true, rowFocused: true },
				disabled: false,
				focused: true,
				checked: outcome === 'failure' ? 'false' : 'true',
				errors: outcome === 'failure' ? ['Offline'] : [],
			});
		});
	}

	test('leaves out marketplaces that another Discover source includes and returns to Plugins with Escape', async () => {
		const fixture = await createFixture(new TestMarketplaceOperations([marketplace('awesome-copilot', { source: 'github/superseded' }), marketplace('team')]));
		fixture.widget.focus();
		fixture.widget.element.querySelector('input')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
		assert.deepStrictEqual({ content: fixture.widget.getAccessibilityContent(), back: fixture.state.back }, {
			content: 'Marketplaces\n\nteam. owner/team', back: 1,
		});
	});
});
