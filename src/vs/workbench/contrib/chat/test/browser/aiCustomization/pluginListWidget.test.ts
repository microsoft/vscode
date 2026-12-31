/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import '../../../../../../base/browser/ui/codicons/codiconStyles.js';
import { $ } from '../../../../../../base/browser/dom.js';
import { IContextMenuDelegate } from '../../../../../../base/browser/contextmenu.js';
import { mainWindow } from '../../../../../../base/browser/window.js';
import { DeferredPromise } from '../../../../../../base/common/async.js';
import { type Action, type IAction } from '../../../../../../base/common/actions.js';
import { DisposableStore, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { constObservable, observableValue } from '../../../../../../base/common/observable.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { CustomizationMarketplaceConfiguration } from '../../../../../../platform/customizationMarketplace/common/customizationMarketplaceSources.js';
import { CustomizationEnablementKind } from '../../../../../../platform/agentHost/common/state/protocol/state.js';
import { getHarnessPluginMetadata, getRemotePluginDisabledLabel, harnessPluginMatchesQuery, harnessPluginToItem, IHarnessPluginItem, isCurrentPluginMarketplaceRequest, partitionHarnessPluginItemsByScope, PluginInstalledItemRenderer, PluginListWidget, PluginMarketplaceItemRenderer, PluginMarketplaceSnapshotModel, PluginRemoteItemRenderer, shouldLoadPluginMarketplaceSnapshot, shouldShowLegacyPluginMarketplace, shouldShowPluginTree } from '../../../browser/aiCustomization/pluginListWidget.js';
import { getHarnessPluginEnablementActions, IHarnessMarketplacePluginItem, installHarnessMarketplacePlugin, PluginDetailInput } from '../../../browser/aiCustomization/customizationHarnessPlugins.js';
import { ICustomizationEnablement, ICustomizationInventory } from '../../../common/customizationHarness/customizationHarnessTypes.js';
import { CustomizationPluginInstallSource, ICustomizationPlugin, ICustomizationPluginOperations } from '../../../common/customizationHarness/customizationPluginOperations.js';
import { IWorkspaceContextService, WorkbenchState } from '../../../../../../platform/workspace/common/workspace.js';
import { AICustomizationScope, AICustomizationScopes, AICustomizationSources } from '../../../common/aiCustomizationWorkspaceService.js';
import { ICustomizationHarnessService, ICustomizationItem, ICustomizationPluginUpdateResult } from '../../../common/customizationHarnessService.js';
import { ILabelService } from '../../../../../../platform/label/common/label.js';
import { IHoverService } from '../../../../../../platform/hover/browser/hover.js';
import { TestNotificationService } from '../../../../../../platform/notification/test/common/testNotificationService.js';
import { testIWorkspace } from '../../../../../../platform/workspace/test/common/testWorkspace.js';
import { IContextMenuService } from '../../../../../../platform/contextview/browser/contextView.js';
import { IPluginUpdatesService, IPluginUpdatesState } from '../../../browser/aiCustomization/pluginUpdatesService.js';
import { UpdateAgentPluginsCommandId } from '../../../browser/chat.js';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { CustomizationMarketplaceMediaType, ICustomizationMarketplaceSourceQuery } from '../../../../../../platform/customizationMarketplace/common/customizationMarketplaceService.js';
import { ICustomizationHarnessOperations } from '../../../common/customizationHarness/customizationHarness.js';
import { ICustomizationMarketplace, ICustomizationMarketplaceOperations, ICustomizationMarketplacePluginEntry } from '../../../common/customizationHarness/customizationMarketplaceOperations.js';

suite('pluginListWidget', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const harnessService = { activeSessionResource: constObservable(URI.parse('test-session:/active')), getDescriptorForSession: () => undefined };
	const hoverService = new class extends mock<IHoverService>() {
		override setupDelayedHover() { return toDisposable(() => { }); }
		override setupDelayedHoverAtMouse() { return toDisposable(() => { }); }
		override setupManagedHover() {
			return { show() { }, hide() { }, update() { }, dispose() { } };
		}
	}();

	test('checks and applies updates from a Team plugin menu and reports its result', async () => {
		const session = harnessService.activeSessionResource.get();
		const base = createHarnessItem('azure', { contentUri: URI.from({ scheme: 'agent-host', path: '/plugins/azure' }), teamProvided: true });
		const item: IHarnessPluginItem = { ...base, plugin: { ...base.plugin, marketplaceId: 'org' } };
		const managed: IHarnessPluginItem = { ...item, plugin: { ...item.plugin, enablement: { ...item.plugin.enablement, organizationRequiredEnabled: true } } };
		const notifications: string[] = [];
		const notificationService = new class extends TestNotificationService {
			override info(message: string) { notifications.push(`info: ${message}`); return super.info(message); }
			override warn(message: string) { notifications.push(`warn: ${message}`); return super.warn(message); }
			override error(message: string) { notifications.push(`error: ${message}`); return super.error(message); }
		}();
		const provider = new class extends mock<NonNullable<IPluginUpdatesState['provider']>>() { }();
		const state = observableValue<IPluginUpdatesState>('updates', {
			provider, sessionResource: session, checks: [], loading: false,
			marketplaces: [{ name: 'org', source: 'org/plugins', available: true, isDefault: false, managed: false, team: true }],
		});
		const calls: ({ name: string; marketplace: string } | undefined)[] = [];
		const results: (readonly ICustomizationPluginUpdateResult[] | Error)[] = [
			[{ name: 'azure', marketplace: 'org', success: true, changed: false }],
			[{ name: 'azure', marketplace: 'org', success: true, changed: true }],
			new Error('Chat is not active.'),
		];
		const pluginUpdatesService = new class extends mock<IPluginUpdatesService>() {
			override readonly state = state;
			override readonly updating = constObservable(false);
			override async checkAndApply(plugin?: { name: string; marketplace: string }) {
				calls.push(plugin);
				const result = results.shift()!;
				if (result instanceof Error) {
					throw result;
				}
				return result;
			}
		}();
		const getMenu = (supported: boolean, target = item): IAction[] => {
			const widget = Object.assign(Object.create(PluginListWidget.prototype), {
				harnessService: { ...harnessService, getDescriptorForSession: () => supported ? { pluginUpdateProvider: provider } : undefined },
				pluginOperations: constObservable(undefined), notificationService, pluginUpdatesService,
			});
			return widget.getInstalledPluginActions(target, store.add(new DisposableStore()));
		};
		const action = getMenu(true).find(candidate => candidate.id === 'agentPlugin.checkAndApplyUpdates');
		assert.ok(action?.enabled);
		const organizationManaged = getMenu(true, managed).some(candidate => candidate.id === action.id);
		await action.run();
		await action.run();
		await action.run();
		const manual = state.get();
		state.set({ ...manual, marketplaces: manual.marketplaces!.map(marketplace => ({ ...marketplace, autoUpdate: true })) }, undefined);
		const automatic = getMenu(true).some(candidate => candidate.id === action.id);
		assert.deepStrictEqual({
			unsupported: getMenu(false).some(candidate => candidate.id === action.id),
			automatic, organizationManaged, calls, notifications,
		}, {
			unsupported: false, automatic: false, organizationManaged: false,
			calls: [0, 1, 2].map(() => ({ name: 'azure', marketplace: 'org' })),
			notifications: [
				'info: No plugin updates to apply.',
				'info: Updated plugins: azure',
				'error: Could not update plugins: Chat is not active.',
			],
		});
	});

	test('shows the bulk update icon before Add on the User header even without VS Code-managed plugins', () => {
		const provider = new class extends mock<NonNullable<IPluginUpdatesState['provider']>>() { }();
		const calls: string[] = [];
		const widget = Object.assign(Object.create(PluginListWidget.prototype), {
			harnessService: { ...harnessService, getDescriptorForSession: () => ({ pluginUpdateProvider: provider }) },
			workspaceContextService: { getWorkspace: () => ({ folders: [] }) },
			renderPluginUpdateAction: () => calls.push('update'),
			renderPluginAddAction: () => calls.push('add'),
		});
		widget.renderPluginTreeGroupActions({ group: 'user' }, $('div'), store.add(new DisposableStore()));
		assert.deepStrictEqual(calls, ['update', 'add']);
	});

	test('the bulk icon runs the Update Plugins command and stays disabled while timed-out work continues', async () => {
		const provider = new class extends mock<NonNullable<IPluginUpdatesState['provider']>>() { }();
		const calls: string[] = [];
		const updating = observableValue('updating', false);
		const widget = Object.assign(Object.create(PluginListWidget.prototype), {
			harnessService: { ...harnessService, getDescriptorForSession: () => ({ pluginUpdateProvider: provider }) },
			updateCommandRunning: observableValue('commandRunning', false),
			pluginUpdatesService: { updating, state: constObservable({ loading: false }) },
			commandService: { executeCommand: async (id: string) => { calls.push(id); } },
		});
		const run = async () => {
			const button = { enabled: true };
			const update = widget.runUpdatePluginsAction(button);
			const wasRunning = widget.updateCommandRunning.get();
			await update;
			return { wasRunning, running: widget.updateCommandRunning.get(), enabled: button.enabled };
		};
		const completed = await run();
		// The command returns after its foreground timeout while the SDK update continues.
		updating.set(true, undefined);
		const timedOut = await run();
		assert.deepStrictEqual({ calls, completed, timedOut }, {
			calls: [UpdateAgentPluginsCommandId, UpdateAgentPluginsCommandId],
			completed: { wasRunning: true, running: false, enabled: true },
			timedOut: { wasRunning: true, running: false, enabled: false },
		});
	});

	test('animates only the inner bulk update icon and disables the button in both windows', () => {
		const provider = new class extends mock<NonNullable<IPluginUpdatesState['provider']>>() { }();
		const snapshots = [false, true].map(isSessionsWindow => {
			const updating = observableValue('updating', false);
			const commandRunning = observableValue('commandRunning', false);
			const widget = Object.assign(Object.create(PluginListWidget.prototype), {
				harnessService: { ...harnessService, getDescriptorForSession: () => ({ pluginUpdateProvider: provider }) },
				workspaceService: { isSessionsWindow },
				updateCommandRunning: commandRunning,
				pluginUpdatesService: { updating, state: constObservable({ loading: false }) },
			});
			const container = mainWindow.document.body.appendChild($('div'));
			store.add(toDisposable(() => container.remove()));
			widget.renderPluginUpdateAction(container, store.add(new DisposableStore()));
			const button = container.querySelector('.plugin-update-button')!;
			const readButton = () => ({
				label: button.getAttribute('aria-label'),
				disabled: button.getAttribute('aria-disabled'),
				animation: mainWindow.getComputedStyle(button).animationName,
				icons: Array.from(container.querySelectorAll('.codicon'), icon => ({
					insideButton: icon.parentElement === button,
					refresh: icon.classList.contains('codicon-refresh'),
					animation: mainWindow.getComputedStyle(icon).animationName,
				})),
			});
			const ready = readButton();
			commandRunning.set(true, undefined);
			const commandBusy = readButton();
			updating.set(true, undefined);
			commandRunning.set(false, undefined);
			const updateBusy = readButton();
			updating.set(false, undefined);
			return { ready, commandBusy, updateBusy, completed: readButton() };
		});
		const ready = {
			label: 'Update Plugins', disabled: 'false', animation: 'none',
			icons: [{ insideButton: true, refresh: true, animation: 'none' }],
		};
		const busy = {
			label: 'Update Plugins', disabled: 'true', animation: 'none',
			icons: [{ insideButton: true, refresh: false, animation: 'codicon-spin' }],
		};
		const expected = { ready, commandBusy: busy, updateBusy: busy, completed: ready };
		assert.deepStrictEqual(snapshots, [expected, expected]);
	});

	function createHarnessItem(name: string, options: { readonly enablement?: Partial<ICustomizationEnablement>; readonly contentUri?: URI; readonly scope?: AICustomizationScope; readonly removable?: boolean; readonly teamProvided?: boolean } = {}): IHarnessPluginItem {
		const contentUri = options.contentUri ?? URI.file(`/plugins/${name}`);
		return {
			plugin: {
				id: contentUri.toString(), label: name, scope: options.scope ?? AICustomizationScopes.user, contentUri,
				enablement: { effective: true, global: true, workspace: null, ...options.enablement },
				removable: options.removable ?? true,
				...(options.teamProvided !== undefined ? { teamProvided: options.teamProvided } : {}),
			},
			name, description: '', location: '/plugins',
		};
	}

	const teamMarketplace: ICustomizationMarketplace = { id: 'team', label: 'Team', source: 'owner/team', isDefault: false, managed: false, available: true };

	/** A plugin of the Team marketplace named `plugin` there, which the marketplace lists as `displayName`. */
	function createMarketplacePluginItem(displayName: string, plugin = displayName): IHarnessMarketplacePluginItem {
		return {
			marketplace: teamMarketplace,
			entry: {
				identifier: displayName, displayName, description: '', mediaType: CustomizationMarketplaceMediaType.CopilotPlugin, tags: [], capabilities: [], representativeQueries: [],
				installation: { kind: 'providerPlugin', name: plugin, marketplace: teamMarketplace.id },
			},
			pluginName: plugin,
			harnessOperations: new class extends mock<ICustomizationHarnessOperations>() { }(),
		};
	}

	test('a harness plugin switch changes the level that decides its activation, and its scope action moves that decision', async () => {
		const calls: unknown[][] = [];
		const operations: Pick<ICustomizationPluginOperations, 'enablementScopes' | 'setEnabled'> = {
			enablementScopes: ['global', 'workspace'],
			setEnabled: async (...args) => { calls.push(args); },
		};
		const global = createHarnessItem('global');
		const override = createHarnessItem('override', { enablement: { effective: false, workspace: false } });
		const locked = createHarnessItem('locked', { enablement: { lockedReason: 'Managed', organizationRequiredEnabled: true } });
		// The harness reports no workspace level when the session or window has no workspace.
		const withoutWorkspace = createHarnessItem('without-workspace', { enablement: { workspace: undefined } });
		const describe = (item: IHarnessPluginItem) => getHarnessPluginEnablementActions(item.plugin, operations)
			.map(action => `${action.label} (${action.scope}${action.checked === undefined ? '' : action.checked ? ', on' : ', off'}${action.enabled ? '' : ', locked'})`);
		for (const item of [global, override]) {
			for (const action of getHarnessPluginEnablementActions(item.plugin, operations)) {
				await action.run();
			}
		}

		assert.deepStrictEqual({ global: describe(global), override: describe(override), locked: describe(locked), withoutWorkspace: describe(withoutWorkspace), calls }, {
			global: ['Disable Globally (global, on)', 'Manage Enablement for This Workspace (workspace)'],
			override: ['Enable for Workspace (workspace, off)', 'Use Global Enablement (global)'],
			locked: ['Disable Globally (global, on, locked)', 'Manage Enablement for This Workspace (workspace, locked)'],
			withoutWorkspace: ['Disable Globally (global, on)'],
			// Moving the decision to the workspace keeps the plugin's current activation.
			calls: [[global.plugin.id, 'global', false], [global.plugin.id, 'workspace', true], [override.plugin.id, 'workspace', true], [override.plugin.id, 'workspace', null]],
		});
	});

	test('a harness plugin menu opens a local plugin\'s folder, uninstalls through the harness, and explains a plugin the organization requires', async () => {
		const uninstalled: string[] = [];
		const widget = Object.assign(Object.create(PluginListWidget.prototype), {
			harnessService,
			instantiationService: store.add(new TestInstantiationService()),
			pluginOperations: constObservable(new class extends mock<ICustomizationPluginOperations>() {
				override readonly enablementScopes = ['global'] as const;
				override async uninstall(id: string) { uninstalled.push(id); }
			}()),
			workspaceContextService: new class extends mock<IWorkspaceContextService>() {
				override getWorkbenchState() { return WorkbenchState.EMPTY; }
			}(),
		});
		const removable = createHarnessItem('removable');
		const required = createHarnessItem('required', { removable: false, enablement: { lockedReason: 'Managed', organizationRequiredEnabled: true } });
		const onAgentHost = createHarnessItem('on-agent-host', { contentUri: URI.from({ scheme: 'vscode-agent-host', authority: 'host', path: '/plugins/on-agent-host' }) });
		const describe = (item: IHarnessPluginItem) => (widget.getInstalledPluginActions(item, store.add(new DisposableStore())) as Action[])
			.filter(action => action.label).map(action => `${action.label}${action.enabled ? '' : ` (disabled: ${action.tooltip})`}`);
		const menus = { removable: describe(removable), required: describe(required), onAgentHost: describe(onAgentHost) };
		await (widget.getInstalledPluginActions(removable, store.add(new DisposableStore())) as Action[]).find(action => action.label === 'Uninstall')!.run();

		assert.deepStrictEqual({ menus, uninstalled }, {
			menus: {
				removable: ['Disable Globally', 'Open Plugin Folder', 'Open README', 'Uninstall'],
				required: ['Disable Globally (disabled: Managed by your organization. It is always enabled and can\'t be disabled.)', 'Open Plugin Folder', 'Open README', 'Uninstall (disabled: This plugin is managed by your organization.)'],
				// Only a plugin whose content is on this machine has a folder to open.
				onAgentHost: ['Disable Globally', 'Uninstall'],
			},
			uninstalled: [removable.plugin.id],
		});
	});

	test('lists the harness\'s installed plugins, the plugins VS Code provides to the session, and the session\'s other plugins once', async () => {
		const installed = [createHarnessItem('beta').plugin, createHarnessItem('alpha', { enablement: { effective: false }, teamProvided: true }).plugin];
		const sessionPlugin = (name: string, uri: URI, overrides: Partial<ICustomizationItem> = {}): ICustomizationItem => ({
			uri, type: 'plugin', name, source: AICustomizationSources.plugin, extensionId: undefined, pluginUri: undefined, ...overrides,
		});
		const widget = Object.assign(Object.create(PluginListWidget.prototype), {
			harnessService: { ...harnessService, getActiveDescriptor: () => ({ itemProvider: {} }) },
			pluginOperations: constObservable(new class extends mock<ICustomizationPluginOperations>() {
				override readonly plugins = constObservable({ resolved: true, items: installed });
			}()),
			itemsModel: {
				getActiveItemSource: () => ({
					fetchProviderItems: async () => [
						// The harness reports its installed plugins as session plugins too.
						sessionPlugin('alpha', URI.file('/plugins/alpha')),
						sessionPlugin('host-only', URI.file('/host/plugins/host-only')),
						sessionPlugin('from-vscode', URI.file('/client/plugins/from-vscode'), { delivery: 'syncedFromClient' }),
					],
				}),
			},
			labelService: new class extends mock<ILabelService>() {
				override getUriLabel(uri: URI): string { return uri.path; }
			}(),
			_onDidChangeItemCount: { fire: () => { } },
			renderPluginHome: () => { },
			searchQuery: '', browseMode: false, filterGeneration: 0,
		});
		await widget.filterPlugins();
		const { host, client } = widget.getSessionPluginEntries();

		assert.deepStrictEqual({
			installed: widget.installedItems.map((item: IHarnessPluginItem) => item.name),
			host: host.map((item: ICustomizationItem) => item.name),
			client: client.map((item: ICustomizationItem) => item.name),
			itemCount: widget.itemCount,
		}, {
			installed: ['alpha', 'beta'], host: ['host-only'], client: ['from-vscode'], itemCount: 4,
		});
	});

	test('opens the detail page of every installed plugin with the harness\'s plugin and operations', () => {
		const onAgentHost = createHarnessItem('on-agent-host', { contentUri: URI.from({ scheme: 'vscode-agent-host', authority: 'host', path: '/plugins/on-agent-host' }) });
		const operations = new class extends mock<ICustomizationPluginOperations>() {
			override readonly plugins = constObservable({ resolved: true, items: [onAgentHost.plugin] });
		}();
		const opened: PluginDetailInput[] = [];
		const widget = Object.assign(Object.create(PluginListWidget.prototype), {
			pluginOperations: constObservable(operations),
			_onDidSelectPlugin: { fire: (input: PluginDetailInput) => opened.push(input) },
		});

		widget.openPluginEntry({ type: 'plugin-item', item: onAgentHost });
		const byUri = widget.getInstalledPluginDetailInput(onAgentHost.plugin.contentUri);

		assert.deepStrictEqual({ opened, byUri, unknown: widget.getInstalledPluginDetailInput(URI.file('/plugins/unknown')) }, {
			opened: [{ plugin: onAgentHost.plugin, operations }],
			byUri: { plugin: onAgentHost.plugin, operations },
			unknown: undefined,
		});
	});

	test('available marketplace plugins leave out those the harness lists as installed from them', () => {
		const operations = new class extends mock<ICustomizationPluginOperations>() {
			override readonly plugins = constObservable({
				resolved: true, items: [
					{ ...createHarnessItem('installed').plugin, marketplaceId: 'team', marketplacePlugin: 'installed' },
					{ ...createHarnessItem('other-marketplace').plugin, marketplaceId: 'other', marketplacePlugin: 'available' },
				]
			});
		}();
		const widget = Object.assign(Object.create(PluginListWidget.prototype), { pluginOperations: constObservable(operations) });

		assert.deepStrictEqual(widget.getUninstalledMarketplaceItems([createMarketplacePluginItem('installed'), createMarketplacePluginItem('available')]).map((item: IHarnessMarketplacePluginItem) => item.pluginName), ['available']);
	});

	test('Browse lists the plugins of the harness\'s available marketplaces through its query and installs them through its plugin operations', async () => {
		const queries: unknown[][] = [];
		const installs: unknown[] = [];
		const marketplaces = new class extends mock<ICustomizationMarketplaceOperations>() {
			override readonly marketplaces = constObservable({ resolved: true, items: [teamMarketplace, { ...teamMarketplace, id: 'offline', available: false }, { ...teamMarketplace, id: 'second' }] });
			override async query(marketplaceId: string, query: ICustomizationMarketplaceSourceQuery) {
				queries.push([marketplaceId, query.query, query.pageSize, query.cursor]);
				if (marketplaceId === 'second') {
					throw new Error('Cannot read the marketplace');
				}
				return query.cursor
					? { items: [createMarketplacePluginItem('linter', 'lint').entry], nextCursor: undefined }
					: { items: [createMarketplacePluginItem('reviewer').entry], nextCursor: 'next' };
			}
		}();
		const plugins = new class extends mock<ICustomizationPluginOperations>() {
			override async install(source: CustomizationPluginInstallSource) {
				installs.push(source);
				return undefined;
			}
		}();
		const harnessOperations: ICustomizationHarnessOperations = { sessionResource: URI.parse('test-session:/active'), marketplaces: constObservable(marketplaces), plugins: constObservable(plugins), mcpServers: constObservable(undefined), catalog: constObservable(undefined) };
		const widget = Object.assign(Object.create(PluginListWidget.prototype), { harnessOperations: constObservable(harnessOperations) });

		const items: IHarnessMarketplacePluginItem[] = await widget.getMarketplacePlugins('re', CancellationToken.None);
		await installHarnessMarketplacePlugin(items[1]);

		assert.deepStrictEqual({
			queries,
			items: items.map(item => ({ marketplace: item.marketplace.id, plugin: item.pluginName, name: item.entry.displayName, sameOperations: item.harnessOperations === harnessOperations })),
			installs,
		}, {
			// The harness chooses the page size.
			queries: [['team', 're', undefined, undefined], ['second', 're', undefined, undefined], ['team', 're', undefined, 'next']],
			items: [
				{ marketplace: 'team', plugin: 'reviewer', name: 'reviewer', sameOperations: true },
				{ marketplace: 'team', plugin: 'lint', name: 'linter', sameOperations: true },
			],
			installs: [{ kind: 'marketplace', marketplaceId: 'team', plugin: 'lint' }],
		});
	});

	test('installed rows show the harness\'s activation, organization, and team state', () => {
		const renderer = new PluginInstalledItemRenderer(new class extends mock<ICustomizationHarnessService>() { }(), hoverService, () => { }, false);
		const row = $('div');
		const template = renderer.renderTemplate(row);
		store.add(toDisposable(() => renderer.disposeTemplate(template)));
		const render = (item: IHarnessPluginItem) => {
			renderer.renderElement({ type: 'plugin-item', item }, 0, template);
			return {
				disabled: row.classList.contains('disabled'),
				managed: row.querySelector<HTMLElement>('.organization-managed-tag')!.style.display !== 'none',
				team: row.querySelector<HTMLElement>('.team-provided-tag')!.style.display !== 'none',
			};
		};

		assert.deepStrictEqual([
			render(createHarnessItem('enabled')),
			render(createHarnessItem('disabled', { enablement: { effective: false } })),
			render(createHarnessItem('team', { teamProvided: true })),
			// An organization requirement replaces the Team provenance.
			render(createHarnessItem('required', { teamProvided: true, enablement: { organizationRequiredEnabled: true } })),
		], [
			{ disabled: false, managed: false, team: false },
			{ disabled: true, managed: false, team: false },
			{ disabled: false, managed: false, team: true },
			{ disabled: false, managed: true, team: false },
		]);
	});

	test('marketplace rows show who recommends a plugin and the organization\'s control, and the organization can block installing it', () => {
		const renderer = new PluginMarketplaceItemRenderer(() => false, async () => { }, new TestNotificationService(), hoverService);
		const row = $('div');
		const template = renderer.renderTemplate(row);
		store.add(toDisposable(() => renderer.disposeTemplate(template)));
		const render = (entry: Partial<ICustomizationMarketplacePluginEntry>) => {
			const item = createMarketplacePluginItem('plugin');
			renderer.renderElement({ type: 'marketplace-item', item: { ...item, entry: { ...item.entry, ...entry } } }, 0, template);
			return {
				recommended: row.querySelector<HTMLElement>('.plugin-recommended-badge')!.style.display !== 'none',
				managed: row.querySelector<HTMLElement>('.organization-managed-tag')!.style.display !== 'none',
				installable: template.installButton.enabled,
			};
		};

		// The rows reuse one template, so each one must reset what the previous one showed.
		assert.deepStrictEqual([
			render({ recommendation: { source: 'workspace' } }),
			render({ recommendation: { source: 'organization', reason: 'Used by the team' }, organizationRequiredEnabled: true }),
			render({ organizationRequiredEnabled: false }),
			render({}),
		], [
			{ recommended: true, managed: false, installable: true },
			{ recommended: true, managed: true, installable: true },
			{ recommended: false, managed: true, installable: false },
			{ recommended: false, managed: false, installable: true },
		]);
	});

	test('This Workspace badge opens the existing scope action without changing scope until confirmed', async () => {
		let menu: IContextMenuDelegate | undefined;
		let calls = 0;
		const widget: { renderRemotePluginToggle(item: ICustomizationItem, actions: HTMLElement, disposables: DisposableStore): HTMLElement | undefined } = Object.assign(Object.create(PluginListWidget.prototype), {
			harnessService,
			filterPlugins: async () => { },
			notificationService: new TestNotificationService(),
			hoverService: new class extends mock<IHoverService>() {
				override setupDelayedHover() { return toDisposable(() => { }); }
			}(),
			contextMenuService: new class extends mock<IContextMenuService>() {
				override showContextMenu(delegate: IContextMenuDelegate): void { menu = delegate; }
			}(),
		});
		const item: ICustomizationItem = {
			uri: URI.file('/plugins/native'), type: 'plugin', name: 'Native', source: AICustomizationSources.plugin,
			extensionId: undefined, pluginUri: undefined,
			actions: [
				{ id: 'toggle', label: 'Disable for Workspace', checked: true, scope: 'workspace', run: () => { throw new Error('Badge must not toggle activation'); } },
				{ id: 'scope', label: 'Use Global Enablement', scope: 'global', run: () => { calls++; } },
			],
		};
		const actions = $('div');
		widget.renderRemotePluginToggle(item, actions, store.add(new DisposableStore()));
		const badge = actions.querySelector<HTMLElement>('.plugin-scope-badge')!;
		badge.click();
		const opened = { calls, expanded: badge.getAttribute('aria-expanded'), choices: menu!.getActions().map(action => action.label) };
		menu!.onHide?.(true);
		const cancelled = { calls, expanded: badge.getAttribute('aria-expanded') };
		badge.dispatchEvent(new mainWindow.KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }));
		await menu!.getActions()[0].run();
		menu!.onHide?.(false);
		assert.deepStrictEqual({
			role: badge.getAttribute('role'), popup: badge.getAttribute('aria-haspopup'), label: badge.getAttribute('aria-label'),
			opened, cancelled, confirmed: calls,
		}, {
			role: 'button', popup: 'menu', label: 'Manage enablement scope for Native. Current scope: this workspace.',
			opened: { calls: 0, expanded: 'true', choices: ['Use Global Enablement'] },
			cancelled: { calls: 0, expanded: 'false' }, confirmed: 1,
		});
	});

	for (const fail of [false, true]) {
		test(`scope changes show inline progress until ${fail ? 'failure' : 'authoritative refresh completes'}`, async () => {
			const request = new DeferredPromise<void>();
			const refreshStarted = new DeferredPromise<void>();
			const refresh = new DeferredPromise<void>();
			const errors: string[] = [];
			const widget = Object.assign(Object.create(PluginListWidget.prototype), {
				harnessService,
				hoverService: new class extends mock<IHoverService>() {
					override setupDelayedHover() { return toDisposable(() => { }); }
				}(),
				notificationService: new class extends TestNotificationService {
					override error(error: string | Error) { errors.push(String(error)); return super.error(error); }
				}(),
				filterPlugins: () => { refreshStarted.complete(); return refresh.p; },
			});
			const item: ICustomizationItem = {
				uri: URI.file('/plugins/native'), type: 'plugin', name: 'Native', source: AICustomizationSources.plugin,
				extensionId: undefined, pluginUri: undefined,
				actions: [
					{ id: 'toggle', label: 'Disable for Workspace', checked: true, scope: 'workspace', run: () => { throw new Error('Pending activation must not run'); } },
					{ id: 'scope', label: 'Use Global Enablement', scope: 'global', run: () => request.p },
				],
			};
			const actions = $('div');
			widget.renderRemotePluginToggle(item, actions, store.add(new DisposableStore()));
			const menuActions = store.add(new DisposableStore());
			const [staleToggle, scopeAction] = widget.getRemotePluginActions(item).map((action: Action) => menuActions.add(action));
			const operation = scopeAction.run();
			const snapshot = (container: HTMLElement) => ({
				busy: container.getAttribute('aria-busy'),
				progress: container.querySelector<HTMLElement>('.plugin-scope-progress')!.style.display !== 'none',
				switchDisabled: container.querySelector<HTMLButtonElement>('[role="switch"]')!.disabled,
				badgeDisabled: container.querySelector('.plugin-scope-badge')!.getAttribute('aria-disabled') === 'true',
			});
			const started = snapshot(actions);
			await assert.rejects(() => staleToggle.run(), /cannot be changed right now/);
			const duringRerender = $('div');
			widget.renderRemotePluginToggle({ ...item }, duringRerender, store.add(new DisposableStore()));
			const rerendered = snapshot(duringRerender);
			const disabledActions = widget.getRemotePluginActions(item).map((action: Action) => {
				menuActions.add(action);
				return action.enabled;
			});
			if (fail) {
				request.error(new Error('runtime refused'));
			} else {
				request.complete();
				await refreshStarted.p;
			}
			const untilSettled = snapshot(actions);
			refresh.complete();
			await operation;
			const busy = { busy: 'true', progress: true, switchDisabled: true, badgeDisabled: true };
			assert.deepStrictEqual({
				started, rerendered, disabledActions, untilSettled, completed: snapshot(actions), errors,
			}, {
				started: busy, rerendered: busy, disabledActions: [false, false], untilSettled: busy,
				completed: { busy: 'false', progress: false, switchDisabled: false, badgeDisabled: false },
				errors: fail ? ['Unable to change plugin scope: runtime refused'] : [],
			});
		});
	}

	test('renders unavailable plugin enablement as a disabled switch with an accessible explanation', () => {
		const widget: { renderRemotePluginToggle(item: ICustomizationItem, actions: HTMLElement, disposables: DisposableStore): HTMLElement | undefined } = Object.assign(Object.create(PluginListWidget.prototype), {
			harnessService,
			hoverService: new class extends mock<IHoverService>() {
				override setupDelayedHover() { return toDisposable(() => { }); }
			}(),
			notificationService: new TestNotificationService(),
		});
		let calls = 0;
		const reason = 'Plugin enablement is unavailable until this chat\'s session is ready.';
		const item: ICustomizationItem = {
			uri: URI.file('/plugins/native'), type: 'plugin', name: 'Native', source: AICustomizationSources.plugin,
			extensionId: undefined, pluginUri: undefined,
			actions: [{ id: 'toggle', label: 'Enable Globally', enabled: false, checked: false, tooltip: reason, run: () => { calls++; } }],
		};
		const pending = widget.renderRemotePluginToggle(item, $('div'), store.add(new DisposableStore()))!.querySelector('button')!;
		pending.click();
		const pendingCalls = calls;
		const ready = widget.renderRemotePluginToggle({
			...item, actions: [{ ...item.actions![0], enabled: true, tooltip: undefined }],
		}, $('div'), store.add(new DisposableStore()))!.querySelector('button')!;
		ready.click();
		assert.deepStrictEqual({
			pending: { disabled: pending.disabled, label: pending.getAttribute('aria-label'), checked: pending.getAttribute('aria-checked'), calls: pendingCalls },
			ready: { checked: ready.getAttribute('aria-checked'), calls },
		}, {
			pending: { disabled: true, label: `Plugin enablement for Native. ${reason}`, checked: 'false', calls: 0 },
			ready: { checked: 'true', calls: 1 },
		});
	});

	test('plugin activation, organization badges, and enablement locks are independent when rows are reused', () => {
		const hoverService = new class extends mock<IHoverService>() {
			override setupDelayedHover() { return toDisposable(() => { }); }
			override setupManagedHover() {
				return { show() { }, hide() { }, update() { }, dispose() { } };
			}
		}();
		const widget = Object.assign(Object.create(PluginListWidget.prototype), {
			harnessService, hoverService,
			notificationService: new TestNotificationService(),
		});
		const renderer = new PluginRemoteItemRenderer(
			(item, actions, disposables) => widget.renderRemoteListActions(item, actions, disposables),
			hoverService,
		);
		const row = $('div');
		const template = renderer.renderTemplate(row);
		store.add(toDisposable(() => renderer.disposeTemplate(template)));
		const item: ICustomizationItem = {
			uri: URI.file('/plugins/native'), type: 'plugin', name: 'Native', source: AICustomizationSources.plugin,
			extensionId: undefined, pluginUri: undefined,
		};
		const states: readonly Partial<ICustomizationItem>[] = [
			{ enabled: true, teamProvided: true, organizationControl: { requiredEnabled: true } },
			{ enabled: false, teamProvided: true, organizationControl: { requiredEnabled: false } },
			{ enabled: false, organizationControl: { requiredEnabled: true } },
			{ enabled: true, organizationControl: {} },
			{ enabled: false },
			{ enabled: true, organizationControl: {}, actions: [{ id: 'toggle', label: 'Toggle', checked: true, enabled: false, tooltip: 'Not supported', run: () => { } }] },
			{ enabled: true, teamProvided: true },
			{ enabled: false, teamProvided: true },
		];
		assert.deepStrictEqual(states.map(state => {
			renderer.renderElement({
				type: 'remote-item',
				item: {
					...item,
					actions: [{ id: 'toggle', label: 'Toggle', checked: state.enabled !== true, run: () => { } }],
					...state,
				},
			}, 0, template);
			const toggle = row.querySelector<HTMLButtonElement>('[role="switch"]')!;
			return {
				rowDisabled: row.classList.contains('disabled'),
				badgeVisible: row.querySelector<HTMLElement>('.organization-managed-tag')!.style.display !== 'none',
				teamBadgeVisible: row.querySelector<HTMLElement>('.team-provided-tag')!.style.display !== 'none',
				checked: toggle.getAttribute('aria-checked'),
				locked: toggle.disabled,
				label: toggle.getAttribute('aria-label'),
			};
		}), [
			{ rowDisabled: false, badgeVisible: true, teamBadgeVisible: false, checked: 'true', locked: true, label: 'Plugin enablement for Native. Managed by your organization. It is always enabled and can\'t be disabled.' },
			{ rowDisabled: true, badgeVisible: true, teamBadgeVisible: false, checked: 'false', locked: true, label: 'Plugin enablement for Native. Managed by your organization. It is disabled and can\'t be enabled.' },
			{ rowDisabled: true, badgeVisible: true, teamBadgeVisible: false, checked: 'false', locked: true, label: 'Plugin enablement for Native. Managed by your organization. It is always enabled and can\'t be disabled.' },
			{ rowDisabled: false, badgeVisible: true, teamBadgeVisible: false, checked: 'true', locked: false, label: 'Plugin enablement for Native. Toggle' },
			{ rowDisabled: true, badgeVisible: false, teamBadgeVisible: false, checked: 'false', locked: false, label: 'Plugin enablement for Native. Toggle' },
			{ rowDisabled: false, badgeVisible: true, teamBadgeVisible: false, checked: 'true', locked: true, label: 'Plugin enablement for Native. Not supported' },
			{ rowDisabled: false, badgeVisible: false, teamBadgeVisible: true, checked: 'true', locked: false, label: 'Plugin enablement for Native. Toggle' },
			{ rowDisabled: true, badgeVisible: false, teamBadgeVisible: true, checked: 'false', locked: false, label: 'Plugin enablement for Native. Toggle' },
		]);
	});

	test('organization locks prevent switch and scope changes without blocking other actions', async () => {
		const calls: string[] = [];
		const widget = Object.assign(Object.create(PluginListWidget.prototype), {
			harnessService,
			hoverService: new class extends mock<IHoverService>() {
				override setupDelayedHover() { return toDisposable(() => { }); }
			}(),
		});
		const item: ICustomizationItem = {
			uri: URI.file('/plugins/native'), type: 'plugin', name: 'Native', source: AICustomizationSources.plugin,
			extensionId: undefined, pluginUri: undefined, enabled: true, organizationControl: { requiredEnabled: true },
			actions: [
				{ id: 'toggle', label: 'Disable for Workspace', checked: true, scope: 'workspace', run: () => { calls.push('toggle'); } },
				{ id: 'scope', label: 'Use Global Enablement', scope: 'global', run: () => { calls.push('scope'); } },
				{ id: 'open', label: 'Open Plugin Folder', run: () => { calls.push('open'); } },
			],
		};
		const controls = $('div');
		widget.renderRemotePluginToggle(item, controls, store.add(new DisposableStore()));
		const toggle = controls.querySelector<HTMLButtonElement>('[role="switch"]')!;
		toggle.click();
		toggle.dispatchEvent(new mainWindow.KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true }));
		const actions: Action[] = widget.getRemotePluginActions(item);
		actions.forEach(action => store.add(action));
		for (const action of actions.slice(0, 2)) {
			await assert.rejects(async () => action.run(), /Managed by your organization/);
		}
		await actions[2].run();
		assert.deepStrictEqual({
			checked: toggle.getAttribute('aria-checked'),
			locked: toggle.disabled,
			scopeLocked: controls.querySelector('.plugin-scope-badge')!.getAttribute('aria-disabled'),
			menuEnabled: actions.map(action => action.enabled),
			calls,
		}, {
			checked: 'true', locked: true, scopeLocked: 'true', menuEnabled: [false, false, true], calls: ['open'],
		});
	});

	test('plugin switches omit routine status but preserve loading and problem icons', () => {
		const hoverService = new class extends mock<IHoverService>() {
			override setupDelayedHover() { return toDisposable(() => { }); }
			override setupManagedHover() {
				return { show() { }, hide() { }, update() { }, dispose() { } };
			}
		}();
		const widget = Object.assign(Object.create(PluginListWidget.prototype), {
			harnessService, hoverService,
			notificationService: new TestNotificationService(),
		});
		const renderer = new PluginRemoteItemRenderer(
			(item, actions, disposables) => widget.renderRemoteListActions(item, actions, disposables),
			hoverService,
		);
		const row = $('div');
		const template = renderer.renderTemplate(row);
		store.add(toDisposable(() => renderer.disposeTemplate(template)));
		const item: ICustomizationItem = {
			uri: URI.file('/plugins/native'), type: 'plugin', name: 'Native', source: AICustomizationSources.plugin,
			extensionId: undefined, pluginUri: undefined,
		};
		const states: readonly Partial<ICustomizationItem>[] = [
			{ enabled: true, status: 'loaded' },
			{ enabled: false, status: 'loaded' },
			{ status: 'loading' },
			{ enabled: false, status: 'degraded' },
			{ enabled: false, status: 'error' },
			{ enabled: false, status: 'error', statusMessage: 'Plugin could not be loaded' },
		];
		assert.deepStrictEqual(states.map(state => {
			const entry = {
				type: 'remote-item' as const,
				item: {
					...item, ...state,
					actions: [{ id: 'toggle', label: 'Toggle Globally', checked: state.enabled === true, run: () => { } }],
				},
			};
			renderer.renderElement(entry, 0, template);
			const status = row.querySelector<HTMLElement>('.plugin-list-item-status-icon')!;
			return {
				label: widget.getPluginEntryAriaLabel(entry),
				icon: ['loading', 'warning', 'error'].find(kind => status.classList.contains(kind)),
				hidden: status.style.display === 'none',
				checked: row.querySelector('[role="switch"]')!.getAttribute('aria-checked'),
			};
		}), [
			{ label: 'Native. Agent host', icon: undefined, hidden: true, checked: 'true' },
			{ label: 'Native. Agent host', icon: undefined, hidden: true, checked: 'false' },
			{ label: 'Native. Agent host. Status: Loading', icon: 'loading', hidden: false, checked: 'false' },
			{ label: 'Native. Agent host. Status: Warning', icon: 'warning', hidden: false, checked: 'false' },
			{ label: 'Native. Agent host. Status: Error', icon: 'error', hidden: false, checked: 'false' },
			{ label: 'Native. Agent host. Status: Plugin could not be loaded', icon: 'error', hidden: false, checked: 'false' },
		]);
	});

	test('renders host-published disabled reasons', () => {
		assert.deepStrictEqual([
			getRemotePluginDisabledLabel({ disabledReason: { source: 'scope', scope: CustomizationEnablementKind.Global } }),
			getRemotePluginDisabledLabel({ disabledReason: { source: 'scope', scope: CustomizationEnablementKind.Workspace } }),
			getRemotePluginDisabledLabel({ disabledReason: { source: 'scope', scope: CustomizationEnablementKind.Session } }),
		], [
			'Disabled',
			'Disabled (Workspace)',
			'Disabled (Session)',
		]);
	});

	test('partitions installed plugins by the level that decides their activation', () => {
		const result = partitionHarnessPluginItemsByScope([
			createHarnessItem('global'),
			createHarnessItem('workspace-override', { enablement: { workspace: false } }),
			createHarnessItem('workspace-scoped', { scope: AICustomizationScopes.workspace }),
			createHarnessItem('builtin', { scope: AICustomizationScopes.application }),
		]);

		assert.deepStrictEqual({
			user: result.user.map(item => item.name),
			workspace: result.workspace.map(item => item.name),
			builtin: result.builtin.map(item => item.name),
		}, {
			user: ['global'],
			workspace: ['workspace-override', 'workspace-scoped'],
			builtin: ['builtin'],
		});
	});

	test('updates Browse results without querying the marketplaces or showing them as loading again when the installed plugins change, but not across harnesses', async () => {
		const shown: string[] = [];
		const queries: string[] = [];
		const createMarketplaceOperations = (id: string, plugins: readonly string[]) => new class extends mock<ICustomizationMarketplaceOperations>() {
			override readonly marketplaces = constObservable<ICustomizationInventory<ICustomizationMarketplace>>({ resolved: true, items: [{ id, label: id, source: `${id}/plugins`, isDefault: false, managed: false, available: true }] });
			override async query(marketplaceId: string) {
				queries.push(marketplaceId);
				return { items: plugins.map(name => ({ identifier: name, displayName: name, description: '', mediaType: CustomizationMarketplaceMediaType.CopilotPlugin, tags: [], capabilities: [], representativeQueries: [] })) };
			}
		}();
		const marketplaceOperations = createMarketplaceOperations('team', ['docs', 'lint']);
		const installed = observableValue<ICustomizationInventory<ICustomizationPlugin>>('plugins', { resolved: true, items: [] });
		const pluginOperations = new class extends mock<ICustomizationPluginOperations>() {
			override readonly plugins = installed;
		}();
		const widget = Object.assign(Object.create(PluginListWidget.prototype), {
			configurationService: new TestConfigurationService({ [CustomizationMarketplaceConfiguration.MarketplaceEnabled]: false }),
			searchQuery: '',
			browseMode: true,
			emptyText: { textContent: '' },
			emptySubtext: { textContent: '' },
			showEmptySurface: () => shown.push('loading'),
			harnessOperations: observableValue('harnessOperations', { marketplaces: constObservable(marketplaceOperations), plugins: constObservable(pluginOperations) }),
			pluginOperations: constObservable(pluginOperations),
			updateMarketplaceList: () => shown.push(`results ${widget.marketplaceItems.map((item: IHarnessMarketplacePluginItem) => item.pluginName).join(', ')}`),
		});
		const queryMarketplace = Reflect.get(PluginListWidget.prototype, 'queryMarketplace') as (this: object, options?: { readonly quiet?: boolean }) => Promise<void>;

		await queryMarketplace.call(widget);
		installed.set({ resolved: true, items: [{ id: 'docs@team', label: 'docs', scope: AICustomizationScopes.user, marketplaceId: 'team', marketplacePlugin: 'docs', enablement: { effective: true, global: true }, removable: true }] }, undefined);
		await queryMarketplace.call(widget, { quiet: true });
		// Another session's harness lists other marketplaces.
		widget.harnessOperations.set({ marketplaces: constObservable(createMarketplaceOperations('other', ['format'])), plugins: constObservable(pluginOperations) }, undefined);
		await queryMarketplace.call(widget, { quiet: true });
		widget.marketplaceCts?.dispose();

		assert.deepStrictEqual({ shown, queries }, { shown: ['loading', 'results docs, lint', 'results lint', 'results format'], queries: ['team', 'other'] });
	});

	test('keeps collapsed groups collapsed when the plugin list changes', () => {
		const createItem = (name: string, workspace: boolean | null) => createHarnessItem(name, { enablement: { workspace } });

		type TreeNode = { readonly element: { readonly type: string; readonly label?: string }; readonly collapsed?: unknown; readonly children?: readonly unknown[] };
		const renders: (readonly TreeNode[] | undefined)[] = [];
		const widget = Object.assign(Object.create(PluginListWidget.prototype), {
			list: { setChildren: (_input: null, children?: readonly TreeNode[]) => renders.push(children) },
			installedItems: [createItem('workspace-one', true), createItem('user-one', null)],
			remoteItems: [],
			pluginOperations: constObservable(undefined),
			marketplaceItems: [],
			marketplaceSnapshot: new PluginMarketplaceSnapshotModel(),
			searchQuery: '',
			browseMode: false,
			collapsedGroups: new Set<string>(['user']),
			configurationService: new TestConfigurationService({ [CustomizationMarketplaceConfiguration.MarketplaceEnabled]: true }),
			updateToolbarActions: () => { },
			updatePluginTreeEmptyState: () => { },
			workspaceContextService: new class extends mock<IWorkspaceContextService>() {
				override getWorkspace() { return testIWorkspace({ id: 'test', folders: [] }); }
			}(),
		});
		const renderPluginTree = Reflect.get(PluginListWidget.prototype, 'renderPluginTree') as (this: object) => void;
		const describeRenders = () => renders.splice(0).map(children => children?.map(child => `${child.element.label} (${child.children?.length}) ${child.collapsed ? 'collapsed' : 'expanded'}`));

		renderPluginTree.call(widget);
		const initial = describeRenders();
		widget.installedItems = [...widget.installedItems, createItem('user-two', null)];
		renderPluginTree.call(widget);
		const afterPluginAdded = describeRenders();
		widget.searchQuery = 'one';
		renderPluginTree.call(widget);
		const whileSearching = describeRenders();
		widget.searchQuery = '';
		widget.browseMode = true;
		renderPluginTree.call(widget);
		const whileBrowsing = describeRenders();

		assert.deepStrictEqual({ initial, afterPluginAdded, whileSearching, whileBrowsing }, {
			initial: [['Workspace (1) expanded', 'User (1) collapsed']],
			afterPluginAdded: [['Workspace (1) expanded', 'User (2) collapsed']],
			whileSearching: [['Workspace (1) expanded', 'User (2) expanded']],
			whileBrowsing: [['Workspace (1) expanded', 'User (2) expanded']],
		});
	});

	test('renders Workspace before User even when User has no plugins', () => {
		const createItem = (name: string, workspace: boolean | null) => createHarnessItem(name, { enablement: { workspace } });

		const renderGroupLabels = (installedItems: readonly IHarnessPluginItem[], remoteItems: readonly ICustomizationItem[] = []): readonly string[] => {
			type TreeNode = { readonly element: { readonly type: string; readonly label?: string; readonly item?: { readonly name: string } }; readonly children?: readonly TreeNode[] };
			let renderedChildren: readonly TreeNode[] = [];
			const widget = Object.assign(Object.create(PluginListWidget.prototype), {
				list: {
					setChildren: (_input: null, children?: readonly TreeNode[]) => {
						renderedChildren = children ?? [];
					},
				},
				installedItems,
				remoteItems,
				pluginOperations: constObservable(undefined),
				marketplaceItems: [],
				marketplaceSnapshot: new PluginMarketplaceSnapshotModel(),
				searchQuery: '',
				browseMode: false,
				collapsedGroups: new Set<string>(),
				configurationService: new TestConfigurationService({
					[CustomizationMarketplaceConfiguration.MarketplaceEnabled]: true,
				}),
				updateToolbarActions: () => { },
				updatePluginTreeEmptyState: () => { },
				workspaceContextService: new class extends mock<IWorkspaceContextService>() {
					override getWorkspace() {
						const uri = URI.file('/workspace');
						return testIWorkspace({ id: 'test', folders: [{ uri, name: 'Workspace', index: 0, toResource: (path: string) => URI.joinPath(uri, path) }] });
					}
				}(),
			});
			const renderPluginTree = Reflect.get(PluginListWidget.prototype, 'renderPluginTree') as (this: object) => void;
			renderPluginTree.call(widget);
			return renderedChildren
				.filter(child => child.element.type === 'group-header')
				.map(child => child.element.label ?? '');
		};
		const workspace = createItem('workspace', true);

		assert.deepStrictEqual({
			bothGroupsPopulated: renderGroupLabels([
				workspace,
				createItem('user', null),
			]),
			userEmpty: renderGroupLabels([workspace]),
			hostPlugin: renderGroupLabels([], [{
				uri: URI.file('/plugins/host-plugin'),
				type: 'plugin',
				name: 'host-plugin',
				source: AICustomizationSources.plugin,
				extensionId: undefined,
				pluginUri: undefined,
			}]),
		}, {
			bothGroupsPopulated: ['Workspace', 'User'],
			userEmpty: ['Workspace', 'User'],
			hostPlugin: ['Workspace', 'User'],
		});
	});

	test('host plugin accessibility labels do not imply a remote connection', () => {
		const widget: { getPluginEntryAriaLabel(element: { type: 'remote-item'; item: ICustomizationItem }): string } = Object.create(PluginListWidget.prototype);
		const item: ICustomizationItem = {
			uri: URI.file('/plugins/host-plugin'),
			type: 'plugin',
			name: 'host-plugin',
			source: AICustomizationSources.plugin,
			extensionId: undefined,
			pluginUri: undefined,
		};
		assert.deepStrictEqual([
			widget.getPluginEntryAriaLabel({ type: 'remote-item', item }),
			widget.getPluginEntryAriaLabel({ type: 'remote-item', item: { ...item, status: 'loaded' } }),
			widget.getPluginEntryAriaLabel({ type: 'remote-item', item: { ...item, status: 'error', statusMessage: 'Invalid plugin manifest' } }),
			widget.getPluginEntryAriaLabel({ type: 'remote-item', item: { ...item, origin: { kind: 'account', label: 'contoso' } } }),
			widget.getPluginEntryAriaLabel({
				type: 'remote-item',
				item: { ...item, status: 'loading', actions: [{ id: 'toggle', label: 'Enable Globally', checked: false, enabled: false, tooltip: 'Plugin enablement is unavailable until this chat\'s session is ready.', run: () => { } }] },
			}),
			widget.getPluginEntryAriaLabel({ type: 'remote-item', item: { ...item, teamProvided: true } }),
			widget.getPluginEntryAriaLabel({ type: 'remote-item', item: { ...item, teamProvided: true, organizationControl: {} } }),
			widget.getPluginEntryAriaLabel({ type: 'remote-item', item: { ...item, delivery: 'syncedFromClient' } }),
		], [
			'host-plugin. Agent host',
			'host-plugin. Agent host. Status: Loaded',
			'host-plugin. Agent host. Status: Error: Invalid plugin manifest',
			'host-plugin. Organization: contoso. Agent host',
			'host-plugin. Agent host. Status: Loading. Plugin enablement is unavailable until this chat\'s session is ready.',
			'host-plugin. Agent host. Assigned by your GitHub Team. You can still enable or disable it.',
			'host-plugin. Agent host. Managed by your organization.',
			'host-plugin. VS Code',
		]);
	});

	test('splits workspace plugin sections in multi-root workspaces', () => {
		const firstUri = URI.file('/workspace/first');
		const secondUri = URI.file('/workspace/second');
		const createItem = (name: string, uri: URI) => createHarnessItem(name, { contentUri: uri, enablement: { workspace: true } });

		type TreeNode = { readonly element: { readonly type: string; readonly label?: string; readonly item?: { readonly name: string } }; readonly children?: readonly TreeNode[] };
		let renderedChildren: readonly TreeNode[] = [];
		const folders = [
			{ uri: firstUri, name: 'First', index: 0, toResource: (path: string) => URI.joinPath(firstUri, path) },
			{ uri: secondUri, name: 'Second', index: 1, toResource: (path: string) => URI.joinPath(secondUri, path) },
		];
		const widget = Object.assign(Object.create(PluginListWidget.prototype), {
			list: { setChildren: (_input: null, children?: readonly TreeNode[]) => renderedChildren = children ?? [] },
			installedItems: [
				createItem('first', URI.joinPath(firstUri, '.github/plugins/first')),
				createItem('second', URI.joinPath(secondUri, '.github/plugins/second')),
				// A plugin the harness reports without a content location belongs to no folder.
				{ ...createItem('no-location', URI.file('/unused')), plugin: { ...createItem('no-location', URI.file('/unused')).plugin, contentUri: undefined } },
			],
			remoteItems: [],
			pluginOperations: constObservable(undefined),
			marketplaceItems: [],
			marketplaceSnapshot: new PluginMarketplaceSnapshotModel(),
			searchQuery: '',
			browseMode: false,
			collapsedGroups: new Set<string>(),
			configurationService: new TestConfigurationService({ [CustomizationMarketplaceConfiguration.MarketplaceEnabled]: true }),
			updateToolbarActions: () => { },
			updatePluginTreeEmptyState: () => { },
			workspaceContextService: new class extends mock<IWorkspaceContextService>() {
				override getWorkspace() { return testIWorkspace({ id: 'test', folders }); }
				override getWorkspaceFolder(resource: URI) {
					return folders.find(folder => resource.path.startsWith(folder.uri.path)) ?? null;
				}
			}(),
		});

		(Reflect.get(PluginListWidget.prototype, 'renderPluginTree') as (this: object) => void).call(widget);

		assert.deepStrictEqual(renderedChildren.map(child => [child.element.label, ...(child.children ?? []).map(entry => entry.element.item?.name)]), [
			['Workspace · First', 'first'],
			['Workspace · Second', 'second'],
			['Workspace', 'no-location'],
			['User'],
		]);
	});

	test('reveals, selects, and focuses an installed plugin by URI', async () => {
		const targetUri = URI.file('/plugins/security');
		const targetEntry = {
			type: 'plugin-item' as const,
			item: {
				plugin: { contentUri: targetUri },
			},
		};
		const calls: string[] = [];
		const widget = Object.assign(Object.create(PluginListWidget.prototype), {
			browseMode: false,
			searchQuery: '',
			filterPlugins: async () => { },
			currentTreeGroups: [{
				element: { type: 'group-header' },
				children: [targetEntry],
			}],
			list: {
				reveal: (entry: object) => calls.push(entry === targetEntry ? 'reveal' : 'reveal-other'),
				setFocus: (entries: readonly object[]) => calls.push(entries[0] === targetEntry ? 'focus' : 'focus-other'),
				setSelection: (entries: readonly object[]) => calls.push(entries[0] === targetEntry ? 'select' : 'select-other'),
				domFocus: () => calls.push('dom-focus'),
			},
		}) as PluginListWidget;

		assert.deepStrictEqual({
			revealed: await widget.revealAndSelectItemByUri(targetUri),
			calls,
		}, {
			revealed: true,
			calls: ['reveal', 'focus', 'select', 'dom-focus'],
		});
	});

	test('installed metadata summarizes what the harness reports the plugin contains', () => {
		const plugin = (contents?: ICustomizationPlugin['contents']): ICustomizationPlugin => ({ ...createHarnessItem('example').plugin, contents });
		const none = { agents: [], skills: [], commands: [], instructions: [], hooks: [], mcpServers: [], automations: [] };

		assert.deepStrictEqual([
			getHarnessPluginMetadata(plugin({ ...none, commands: [{ name: 'test' }], skills: [{ name: 'one' }, { name: 'two' }] })),
			getHarnessPluginMetadata(plugin({ ...none, hooks: [{ name: 'sessionStart', commandCount: 3 }], mcpServers: [{ name: 'server' }] })),
			// Automations run outside of chat, so the summary leaves them out.
			getHarnessPluginMetadata(plugin({ ...none, automations: [{ name: 'nightly' }], agents: [{ name: 'reviewer' }] })),
			getHarnessPluginMetadata(plugin(none)),
			// Unknown until the harness has read the plugin's content.
			getHarnessPluginMetadata(plugin(undefined)),
		], ['2 skills • 1 command', '1 MCP server • 1 hook', '1 agent', '', '']);
	});

	test('shows installed plugin locations in place of marketplace descriptions', () => {
		const labelService = new class extends mock<ILabelService>() {
			override getUriLabel(uri: URI): string {
				return uri.path.replace('/home/dev', '~');
			}
		}();
		const createPlugin = (uri: URI, description?: string): ICustomizationPlugin => ({
			id: uri.toString(), label: uri.path.substring(uri.path.lastIndexOf('/') + 1), scope: AICustomizationScopes.user, contentUri: uri,
			enablement: { effective: true, global: true }, removable: true, ...(description ? { description } : {}),
		});
		const items = [
			harnessPluginToItem(createPlugin(URI.file('/home/dev/.copilot/installed-plugins/local/example')), labelService),
			harnessPluginToItem(createPlugin(URI.file('/home/dev/.vscode/agent-plugins/github.com/example/figma'), 'Design system workflows\nSecond line'), labelService),
		];

		assert.deepStrictEqual(items.map(item => ({
			name: item.name,
			location: item.location,
			matchesLocation: harnessPluginMatchesQuery(item, 'agent-plugins'),
			matchesSpacedLocation: harnessPluginMatchesQuery(item, 'agent plugins'),
			matchesDescription: harnessPluginMatchesQuery(item, 'design system'),
			matchesDashedDescription: harnessPluginMatchesQuery(item, 'design-system'),
		})), [
			{ name: 'example', location: '~/.copilot/installed-plugins/local', matchesLocation: false, matchesSpacedLocation: false, matchesDescription: false, matchesDashedDescription: false },
			{ name: 'figma', location: '~/.vscode/agent-plugins/github.com/example', matchesLocation: true, matchesSpacedLocation: true, matchesDescription: true, matchesDashedDescription: true },
		]);
	});

	test('treats an empty marketplace snapshot as loaded', () => {
		const snapshot = new PluginMarketplaceSnapshotModel();

		const firstLoadStarted = snapshot.beginLoading();
		snapshot.complete([]);
		const duplicateLoadStarted = snapshot.beginLoading();

		assert.deepStrictEqual({
			firstLoadStarted,
			state: snapshot.state,
			items: snapshot.items,
			duplicateLoadStarted,
		}, {
			firstLoadStarted: true,
			state: 'loaded',
			items: [],
			duplicateLoadStarted: false,
		});
	});

	test('loads marketplace snapshots only for visible plugin sections', () => {
		assert.deepStrictEqual([
			shouldLoadPluginMarketplaceSnapshot(false, 'uninitialized', true),
			shouldLoadPluginMarketplaceSnapshot(true, 'uninitialized', true),
			shouldLoadPluginMarketplaceSnapshot(true, 'loaded', true),
			shouldLoadPluginMarketplaceSnapshot(true, 'uninitialized', false),
		], [false, true, false, false]);
	});

	test('legacy Available retains its marketplaces until Marketplace visibility is enabled', () => {
		const cases = [
			{ marketplace: false, available: true },
			{ marketplace: true, available: false },
		];
		assert.deepStrictEqual(cases.map(({ marketplace }) =>
			shouldShowLegacyPluginMarketplace(new TestConfigurationService({
				[CustomizationMarketplaceConfiguration.MarketplaceEnabled]: marketplace,
			}))), cases.map(({ available }) => available));
	});

	test('keeps empty group headers visible until search filtering starts', () => {
		assert.deepStrictEqual([
			shouldShowPluginTree('', 0),
			shouldShowPluginTree('  ', 0),
			shouldShowPluginTree('agent', 0),
			shouldShowPluginTree('agent', 1),
		], [true, true, false, true]);
	});

	test('accepts marketplace results only for the initiating search', () => {
		assert.deepStrictEqual([
			isCurrentPluginMarketplaceRequest('agent', 'agent', false, false, true, false),
			isCurrentPluginMarketplaceRequest('agent', '', false, false, true, false),
			isCurrentPluginMarketplaceRequest('agent', 'agent', false, true, true, false),
			isCurrentPluginMarketplaceRequest('agent', 'agent', false, false, false, false),
			isCurrentPluginMarketplaceRequest('agent', 'agent', false, false, true, true),
		], [true, false, false, false, false]);
	});
});
