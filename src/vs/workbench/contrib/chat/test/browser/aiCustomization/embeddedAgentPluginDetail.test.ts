/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $ } from '../../../../../../base/browser/dom.js';
import { DeferredPromise, timeout } from '../../../../../../base/common/async.js';
import { VSBuffer, bufferToStream } from '../../../../../../base/common/buffer.js';
import { Event } from '../../../../../../base/common/event.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../../base/common/cancellation.js';
import { constObservable, IObservable, observableValue } from '../../../../../../base/common/observable.js';
import { URI } from '../../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IRequestContext } from '../../../../../../base/parts/request/common/request.js';
import { FileOperationError, FileOperationResult, IFileContent, IFileService } from '../../../../../../platform/files/common/files.js';
import { IRequestService } from '../../../../../../platform/request/common/request.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { EmbeddedAgentPluginDetail, getInstalledPluginStatusLabel, loadPluginReadme, PluginReadmeRenderGuard, resolveInstalledPluginSkillLink } from '../../../browser/aiCustomization/embeddedAgentPluginDetail.js';
import { IHarnessMarketplacePluginItem, waitForInstalledPlugin } from '../../../browser/aiCustomization/customizationHarnessPlugins.js';
import { CustomizationMarketplaceMediaType, ICustomizationMarketplaceSourceQuery } from '../../../../../../platform/customizationMarketplace/common/customizationMarketplaceService.js';
import { dirname } from '../../../../../../base/common/resources.js';
import { NullHoverService } from '../../../../../../platform/hover/test/browser/nullHoverService.js';
import { IHoverService } from '../../../../../../platform/hover/browser/hover.js';
import { ILabelService } from '../../../../../../platform/label/common/label.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IMarkdownRendererService } from '../../../../../../platform/markdown/browser/markdownRenderer.js';
import { INotificationService } from '../../../../../../platform/notification/common/notification.js';
import { TestNotificationService } from '../../../../../../platform/notification/test/common/testNotificationService.js';
import { AICustomizationScopes } from '../../../common/aiCustomizationWorkspaceService.js';
import { ICustomizationEnablement, ICustomizationInventory } from '../../../common/customizationHarness/customizationHarnessTypes.js';
import { ICustomizationMarketplace, ICustomizationMarketplaceOperations, ICustomizationMarketplacePluginEntry } from '../../../common/customizationHarness/customizationMarketplaceOperations.js';
import { CustomizationPluginInstallSource, ICustomizationPlugin, ICustomizationPluginContents, ICustomizationPluginOperations } from '../../../common/customizationHarness/customizationPluginOperations.js';
import { ICustomizationHarnessOperations } from '../../../common/customizationHarness/customizationHarness.js';
import { ICustomizationHarnessService } from '../../../common/customizationHarnessService.js';

class StatusRequestService extends mock<IRequestService>() {
	override readonly onDidCompleteRequest = Event.None;
	readonly requests: string[] = [];

	constructor(
		private readonly statusCode: number,
		private readonly body: string,
	) {
		super();
	}

	override async request(options: { readonly url?: string }): Promise<IRequestContext> {
		this.requests.push(options.url ?? '');
		return {
			res: { statusCode: this.statusCode, headers: {} },
			stream: bufferToStream(VSBuffer.fromString(this.body)),
		};
	}
}

function toHarnessOperations(groups: Partial<Pick<ICustomizationHarnessOperations, 'marketplaces' | 'plugins'>>): ICustomizationHarnessOperations {
	return { sessionResource: URI.parse('session:/one'), plugins: constObservable(undefined), marketplaces: constObservable(undefined), mcpServers: constObservable(undefined), catalog: constObservable(undefined), ...groups };
}

const marketplace: ICustomizationMarketplace = { id: 'owner/repo', label: 'Owner Plugins', source: 'owner/repo', isDefault: false, managed: false, available: true };

function createMarketplaceItem(readmeUri: URI | undefined, harnessOperations = toHarnessOperations({})): IHarnessMarketplacePluginItem {
	return {
		marketplace,
		entry: {
			identifier: 'example',
			displayName: 'example',
			description: 'Example plugin',
			mediaType: CustomizationMarketplaceMediaType.CopilotPlugin,
			tags: [],
			capabilities: [],
			representativeQueries: [],
			version: '1.2.3',
			repository: URI.parse('https://github.com/octo-org/example'),
			...(readmeUri ? { readmeUri } : {}),
			installation: { kind: 'configuredPlugin', name: 'example', marketplace: marketplace.label, marketplaceId: marketplace.id },
		},
		pluginName: 'example',
		harnessOperations,
	};
}

function createHarnessPlugin(overrides: Partial<ICustomizationPlugin> = {}): ICustomizationPlugin {
	return {
		id: 'example',
		label: 'example',
		scope: AICustomizationScopes.user,
		contentUri: URI.file('/plugins/example'),
		enablement: { effective: true, global: true },
		removable: true,
		...overrides,
	};
}

function createPluginOperations(plugins: IObservable<ICustomizationInventory<ICustomizationPlugin>>): ICustomizationPluginOperations {
	return new class extends mock<ICustomizationPluginOperations>() {
		override readonly plugins = plugins;
	}();
}

/** The Contains section: each group's title with its items' names and descriptions. */
function getContainsSection(container: HTMLElement) {
	const text = (element: Element | null) => element?.textContent ?? undefined;
	return [...container.querySelectorAll('.plugin-detail-contribution-section')].map(section => ({
		title: text(section.querySelector('.plugin-detail-contribution-title-label')),
		items: [...section.querySelectorAll('.plugin-detail-contribution-row')].map(row => [text(row.querySelector('.plugin-detail-contribution-name')), text(row.querySelector('.plugin-detail-contribution-description'))].filter(part => part !== undefined).join(': ')),
	}));
}

suite('embeddedAgentPluginDetail', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const fileService = new class extends mock<IFileService>() { }();

	test('invalidates overlapping renders for the same plugin', () => {
		const guard = new PluginReadmeRenderGuard();
		const first = guard.begin();
		const second = guard.begin();

		assert.deepStrictEqual({
			firstCurrent: guard.isCurrent(first),
			secondCurrent: guard.isCurrent(second),
		}, {
			firstCurrent: false,
			secondCurrent: true,
		});
	});

	/** Shows the detail page while `activeOperations` are the active harness's operations, and reads what the page shows. */
	function createDetail(activeOperations: IObservable<ICustomizationHarnessOperations | undefined>, readFile: (uri: URI) => Promise<IFileContent> = async () => { throw new FileOperationError('Not found', FileOperationResult.FILE_NOT_FOUND); }) {
		const instantiationService = disposables.add(new TestInstantiationService());
		instantiationService.stub(ICustomizationHarnessService, { activeOperations });
		instantiationService.stub(IHoverService, NullHoverService);
		instantiationService.stub(INotificationService, new TestNotificationService());
		instantiationService.stub(ILabelService, { getUriLabel: (uri: URI) => uri.path });
		instantiationService.stub(IFileService, { readFile });
		instantiationService.stub(IMarkdownRendererService, {
			render: markdown => {
				const element = $('div');
				element.textContent = markdown.value;
				return { element, dispose: () => { } };
			},
		});
		const container = $('div');
		const detail = disposables.add(instantiationService.createInstance(EmbeddedAgentPluginDetail, container));
		const text = (element: Element | null | undefined) => element?.textContent ?? undefined;
		const isShown = (element: HTMLElement) => element.style.display !== 'none';
		const button = (label: string) => [...container.querySelectorAll<HTMLElement>('.embedded-detail-title-actions .monaco-button')].find(candidate => candidate.textContent === label)!;
		const factRows = () => [...container.querySelectorAll<HTMLElement>('.embedded-detail-fact-row')].filter(isShown);
		const snapshot = () => ({
			name: text(container.querySelector('.embedded-detail-name')),
			status: [...container.querySelectorAll<HTMLElement>('.embedded-detail-status-badge')].filter(isShown).map(badge => badge.textContent),
			description: text(container.querySelector('.embedded-detail-description')),
			actions: [...container.querySelectorAll<HTMLElement>('.embedded-detail-title-actions .monaco-button')].map(action => action.textContent),
			facts: factRows().map(row => `${text(row.querySelector('.embedded-detail-fact-label'))}: ${text(row.querySelector('.embedded-detail-fact-value'))}`),
			factLinks: factRows().flatMap(row => [...row.querySelectorAll<HTMLAnchorElement>('a.embedded-detail-fact-link')].map(link => link.href)),
			locationActions: container.querySelectorAll('.embedded-detail-copy-button').length,
			contains: getContainsSection(container),
			links: [...container.querySelectorAll('.plugin-detail-contribution-link')].map(link => link.textContent),
			readme: text(container.querySelector('.plugin-detail-readme-content')),
		});
		return { container, detail, snapshot, button };
	}

	test('waits until the harness lists a plugin that matches', async () => {
		const inventory = observableValue<ICustomizationInventory<ICustomizationPlugin>>('plugins', { resolved: true, items: [] });
		const operations = createPluginOperations(inventory);
		const result = waitForInstalledPlugin(constObservable(operations), candidate => candidate.marketplacePlugin === 'example', CancellationToken.None);
		const plugin = createHarnessPlugin({ marketplaceId: marketplace.id, marketplacePlugin: 'example' });

		inventory.set({ resolved: true, items: [createHarnessPlugin({ id: 'other', contentUri: URI.file('/plugins/other') }), plugin] }, undefined);
		const installed = await result;

		assert.deepStrictEqual({ plugin: installed?.plugin, sameOperations: installed?.operations === operations }, { plugin, sameOperations: true });
	});

	test('stops waiting for the installed plugin when cancelled', async () => {
		const operations = createPluginOperations(constObservable({ resolved: true, items: [] }));
		const cts = disposables.add(new CancellationTokenSource());
		const result = waitForInstalledPlugin(constObservable(operations), () => true, cts.token);

		cts.cancel();

		assert.strictEqual(await result, undefined);
	});

	test('shows a marketplace plugin as its harness listed it, installs it through that harness, and switches to the plugin once the harness lists it', async () => {
		const inventory = observableValue<ICustomizationInventory<ICustomizationPlugin>>('plugins', { resolved: true, items: [] });
		const calls: string[] = [];
		const pluginOperations = new class extends mock<ICustomizationPluginOperations>() {
			override readonly plugins = inventory;
			override readonly enablementScopes = ['global'] as const;
			override async install(source: CustomizationPluginInstallSource) {
				calls.push(`install ${JSON.stringify(source)}`);
				return undefined;
			}
		}();
		const marketplaceOperations = new class extends mock<ICustomizationMarketplaceOperations>() {
			override readonly marketplaces = constObservable({ resolved: true, items: [marketplace] });
			override async resolvePluginContents(marketplaceId: string, plugin: string) {
				calls.push(`resolvePluginContents ${marketplaceId} ${plugin}`);
				return { agents: [], skills: [{ name: 'deploy', description: 'Deploys safely' }], commands: [], instructions: [], hooks: [], mcpServers: [], automations: [] };
			}
		}();
		const harnessOperations = toHarnessOperations({ plugins: constObservable(pluginOperations), marketplaces: constObservable(marketplaceOperations) });
		const { detail, snapshot, button } = createDetail(constObservable(harnessOperations));

		detail.setInput(createMarketplaceItem(undefined, harnessOperations));
		await timeout(0);
		const shown = snapshot();
		button('Install').click();
		await timeout(0);
		const installing = snapshot().actions;
		// The harness doesn't report the ID of the installed plugin, so the page finds it by its marketplace and name.
		inventory.set({ resolved: true, items: [createHarnessPlugin({ id: 'installed', version: '1.2.3', marketplaceId: marketplace.id, marketplacePlugin: 'example' })] }, undefined);
		await timeout(0);

		assert.deepStrictEqual({ shown, installing, installed: snapshot(), calls }, {
			shown: {
				name: 'example', status: [], description: 'Example plugin', actions: ['Install'],
				facts: ['Version: 1.2.3', 'Marketplace: Owner Plugins', 'Repository: octo-org/example'],
				factLinks: ['https://github.com/owner/repo', 'https://github.com/octo-org/example'],
				locationActions: 0, contains: [{ title: 'Skills', items: ['deploy'] }], links: [], readme: 'No README was provided for this plugin.',
			},
			installing: ['Installing...'],
			installed: {
				name: 'example', status: [], description: '', actions: ['Disable Globally', 'Uninstall'],
				facts: ['Version: 1.2.3', 'Marketplace: Owner Plugins', 'Location: /plugins/example'],
				factLinks: ['https://github.com/owner/repo'],
				locationActions: 2, contains: [], links: [], readme: 'No README was provided for this plugin.',
			},
			calls: [
				`resolvePluginContents ${marketplace.id} example`,
				`install ${JSON.stringify({ kind: 'marketplace', marketplaceId: marketplace.id, plugin: 'example' })}`,
			],
		});
	});

	test('shows no Contains section for a marketplace plugin whose harness can\'t read it before installing', async () => {
		const harnessOperations = toHarnessOperations({
			marketplaces: constObservable(new class extends mock<ICustomizationMarketplaceOperations>() {
				override readonly marketplaces = constObservable({ resolved: true, items: [marketplace] });
			}()),
		});
		const { detail, snapshot } = createDetail(constObservable(harnessOperations));

		detail.setInput(createMarketplaceItem(undefined, harnessOperations));
		await timeout(0);

		assert.deepStrictEqual(snapshot().contains, []);
	});

	test('shows who recommends a marketplace plugin and the organization\'s control, and doesn\'t offer installing a plugin the organization doesn\'t allow', async () => {
		const calls: string[] = [];
		const pluginOperations = new class extends mock<ICustomizationPluginOperations>() {
			override readonly plugins = constObservable({ resolved: true, items: [] });
			override async install() {
				calls.push('install');
				return undefined;
			}
		}();
		const harnessOperations = toHarnessOperations({ plugins: constObservable(pluginOperations) });
		const { container, detail, button } = createDetail(constObservable(harnessOperations));
		const item = createMarketplaceItem(undefined, harnessOperations);
		const header = () => {
			const recommended = container.querySelector<HTMLElement>('.plugin-recommended-badge')!;
			return {
				recommended: recommended.style.display !== 'none' ? { label: recommended.getAttribute('aria-label'), role: recommended.getAttribute('role'), tabIndex: recommended.tabIndex } : undefined,
				managed: container.querySelector<HTMLElement>('.organization-managed-tag')!.style.display !== 'none',
			};
		};

		detail.setInput({ ...item, entry: { ...item.entry, recommendation: { source: 'organization', reason: 'Used by the team' }, organizationRequiredEnabled: true } });
		await timeout(0);
		const recommended = header();
		detail.setInput({ ...item, entry: { ...item.entry, organizationRequiredEnabled: false } });
		await timeout(0);
		const blocked = header();
		const install = button('Install');
		install.click();
		await timeout(0);

		assert.deepStrictEqual({ recommended, blocked, disabled: install.getAttribute('aria-disabled'), ariaLabel: install.getAttribute('aria-label'), calls }, {
			recommended: { recommended: { label: 'Recommended by your organization: Used by the team', role: 'button', tabIndex: 0 }, managed: true },
			blocked: { recommended: undefined, managed: true },
			disabled: 'true',
			ariaLabel: 'Install example. Your organization doesn\'t allow installing this plugin.',
			calls: [],
		});
	});

	test('shows what the harness lists for a marketplace plugin when it reports a new marketplace inventory, and becomes unavailable when it no longer lists the marketplace', async () => {
		const marketplaces = observableValue<ICustomizationInventory<ICustomizationMarketplace>>('marketplaces', { resolved: true, items: [marketplace] });
		let listed: ICustomizationMarketplacePluginEntry | undefined;
		const queries: string[] = [];
		const marketplaceOperations = new class extends mock<ICustomizationMarketplaceOperations>() {
			override readonly marketplaces = marketplaces;
			override async query(marketplaceId: string, query: ICustomizationMarketplaceSourceQuery) {
				queries.push(`${marketplaceId} ${query.query}`);
				return { items: listed ? [listed] : [] };
			}
		}();
		const harnessOperations = toHarnessOperations({ marketplaces: constObservable(marketplaceOperations) });
		const { container, detail } = createDetail(constObservable(harnessOperations));
		let unavailable = 0;
		disposables.add(detail.onDidBecomeUnavailable(() => unavailable++));
		const badge = () => {
			const element = container.querySelector<HTMLElement>('.plugin-recommended-badge')!;
			return element.style.display !== 'none' ? element.getAttribute('aria-label') : undefined;
		};
		const item = createMarketplaceItem(undefined, harnessOperations);
		const recommended: IHarnessMarketplacePluginItem = { ...item, entry: { ...item.entry, recommendation: { source: 'workspace' } } };

		listed = recommended.entry;
		detail.setInput(recommended);
		await timeout(0);
		const before = badge();
		// The workspace no longer recommends the plugin.
		listed = item.entry;
		marketplaces.set({ resolved: true, items: [marketplace] }, undefined);
		await timeout(0);
		const after = badge();
		marketplaces.set({ resolved: true, items: [] }, undefined);
		await timeout(0);

		assert.deepStrictEqual({ before, after, queries, unavailable }, {
			before: 'Recommended for this workspace',
			after: undefined,
			queries: [`${marketplace.id} example`],
			unavailable: 1,
		});
	});

	test('shows an installed plugin\'s marketplace as its harness lists it, and its repository', async () => {
		const marketplaces = observableValue<ICustomizationInventory<ICustomizationMarketplace>>('marketplaces', { resolved: false, items: [] });
		const plugin = createHarnessPlugin({ marketplaceId: marketplace.id, marketplacePlugin: 'example', repositoryUri: URI.parse('https://github.com/octo-org/example') });
		const pluginOperations = new class extends mock<ICustomizationPluginOperations>() {
			override readonly plugins = constObservable({ resolved: true, items: [plugin] });
			override readonly enablementScopes = ['global'] as const;
		}();
		const marketplaceOperations = new class extends mock<ICustomizationMarketplaceOperations>() {
			override readonly marketplaces = marketplaces;
		}();
		const { detail, snapshot } = createDetail(constObservable(toHarnessOperations({ plugins: constObservable(pluginOperations), marketplaces: constObservable(marketplaceOperations) })));

		detail.setInput({ plugin, operations: pluginOperations });
		const provenance = () => ({ facts: snapshot().facts, factLinks: snapshot().factLinks });
		const unlisted = provenance();
		marketplaces.set({ resolved: true, items: [marketplace] }, undefined);

		assert.deepStrictEqual({ unlisted, listed: provenance() }, {
			unlisted: {
				facts: ['Marketplace: owner/repo', 'Repository: octo-org/example', 'Location: /plugins/example'],
				factLinks: ['https://github.com/octo-org/example'],
			},
			listed: {
				facts: ['Marketplace: Owner Plugins', 'Repository: octo-org/example', 'Location: /plugins/example'],
				factLinks: ['https://github.com/owner/repo', 'https://github.com/octo-org/example'],
			},
		});
	});

	test('renders an installed plugin from what its harness reports, and changes it through the harness', async () => {
		// The client reads an Agent Host plugin's content in the host's URI space.
		const contentUri = URI.from({ scheme: 'vscode-agent-host', authority: 'host', path: '/plugins/docs' });
		const skillUri = URI.joinPath(contentUri, 'skills/review/SKILL.md');
		const plugin = createHarnessPlugin({
			id: 'docs@awesome',
			label: 'docs',
			description: 'Documentation helpers',
			version: '1.2.0',
			contentUri,
			contents: {
				agents: [],
				skills: [{ name: 'review', uri: skillUri }],
				commands: [{ name: 'release', description: 'Cuts a release' }],
				instructions: [],
				// The harness reports hook files, and reads their events and the automations for the detail page.
				hooks: [{ name: 'hooks.json' }],
				mcpServers: [],
				automations: [],
			},
		});
		const inventory = observableValue<ICustomizationInventory<ICustomizationPlugin>>('plugins', { resolved: true, items: [plugin] });
		const calls: string[] = [];
		const contentDetails = new DeferredPromise<Pick<ICustomizationPluginContents, 'hooks' | 'automations'> | undefined>();
		const operations = new class extends mock<ICustomizationPluginOperations>() {
			override readonly plugins = inventory;
			override readonly enablementScopes = ['global'] as const;
			override resolveContentDetails(pluginId: string) {
				calls.push(`resolveContentDetails ${pluginId}`);
				return contentDetails.p;
			}
			override async setEnabled(pluginId: string, scope: string, enabled: boolean | null) {
				calls.push(`setEnabled ${pluginId} ${scope} ${enabled}`);
				inventory.set({ resolved: true, items: [{ ...plugin, enablement: { effective: false, global: false } }] }, undefined);
			}
			override async uninstall(pluginId: string) {
				calls.push(`uninstall ${pluginId}`);
				// The harness stops listing the plugin before the uninstall completes.
				inventory.set({ resolved: true, items: [] }, undefined);
			}
		}();
		const readmeReads: string[] = [];
		const activeOperations = observableValue<ICustomizationHarnessOperations | undefined>('activeOperations', toHarnessOperations({ plugins: constObservable(operations) }));
		const { detail, snapshot, button } = createDetail(activeOperations, async uri => {
			readmeReads.push(uri.toString());
			return new class extends mock<IFileContent>() { override readonly value = VSBuffer.fromString('# Docs'); }();
		});
		let uninstalled = 0;
		disposables.add(detail.onDidUninstall(() => uninstalled++));
		let unavailable = 0;
		disposables.add(detail.onDidBecomeUnavailable(() => unavailable++));

		detail.setInput({ plugin, operations });
		await timeout(0);
		const beforeContentDetails = snapshot().contains;
		await contentDetails.complete({ hooks: [{ name: 'sessionStart', commandCount: 2 }], automations: [{ name: 'Nightly triage', description: 'Triages new issues' }] });
		await timeout(0);
		const enabled = snapshot();
		button('Disable Globally').click();
		await timeout(0);
		const disabled = snapshot();
		button('Uninstall').click();
		await timeout(0);
		const unavailableAfterUninstall = unavailable;
		const readmeReadsBeforeRemoval = [...readmeReads];
		// The plugin is uninstalled elsewhere while its page is shown.
		inventory.set({ resolved: true, items: [plugin] }, undefined);
		detail.setInput({ plugin, operations });
		inventory.set({ resolved: true, items: [] }, undefined);
		const unavailableAfterRemoval = unavailable;
		// Another session's harness releases the operations the page shows.
		activeOperations.set(toHarnessOperations({ plugins: constObservable(new class extends mock<ICustomizationPluginOperations>() { override readonly plugins = inventory; }()) }), undefined);

		const contains = [
			{ title: 'Skills', items: ['review'] },
			{ title: 'Commands', items: ['release: Cuts a release'] },
			{ title: 'Hooks', items: ['sessionStart: 2 commands'] },
			{ title: 'Automations', items: ['Nightly triage: Triages new issues'] },
		];
		assert.deepStrictEqual({ beforeContentDetails, enabled, disabled, calls, uninstalled, unavailable: [unavailableAfterUninstall, unavailableAfterRemoval, unavailable], readmeReads: readmeReadsBeforeRemoval }, {
			beforeContentDetails: [contains[0], contains[1], { title: 'Hooks', items: ['hooks.json'] }],
			enabled: {
				name: 'docs', status: [], description: 'Documentation helpers', actions: ['Disable Globally', 'Uninstall'],
				facts: ['Version: 1.2.0', 'Location: /plugins/docs'], factLinks: [], locationActions: 0, contains, links: ['review'], readme: '# Docs',
			},
			disabled: {
				name: 'docs', status: ['Disabled'], description: 'Documentation helpers', actions: ['Enable Globally', 'Uninstall'],
				facts: ['Version: 1.2.0', 'Location: /plugins/docs'], factLinks: [], locationActions: 0, contains, links: [], readme: '# Docs',
			},
			calls: ['resolveContentDetails docs@awesome', 'setEnabled docs@awesome global false', 'uninstall docs@awesome', 'resolveContentDetails docs@awesome'],
			uninstalled: 1,
			unavailable: [0, 1, 2],
			// Enablement changes keep the README that was read from the plugin's content folder.
			readmeReads: [URI.joinPath(contentUri, 'README.md').toString()],
		});
	});

	test('shows what it read of an installed plugin\'s hooks and automations, and reads them again when the plugin\'s content changes', async () => {
		// An Agent Host harness doesn't know what a plugin contains until the plugin's session publishes it.
		const plugin = createHarnessPlugin({ id: 'docs@awesome', version: '1.0.0' });
		const inventory = observableValue<ICustomizationInventory<ICustomizationPlugin>>('plugins', { resolved: true, items: [plugin] });
		const reads: (string | undefined)[] = [];
		const operations = new class extends mock<ICustomizationPluginOperations>() {
			override readonly plugins = inventory;
			override readonly enablementScopes = ['global'] as const;
			override async resolveContentDetails() {
				const version = inventory.get().items[0].version;
				reads.push(version);
				return { hooks: [{ name: `sessionStart ${version}`, commandCount: 1 }], automations: [] };
			}
		}();
		const { container, detail } = createDetail(constObservable(toHarnessOperations({ plugins: constObservable(operations) })));
		const update = async (changes: Partial<ICustomizationPlugin>) => {
			inventory.set({ resolved: true, items: [{ ...inventory.get().items[0], ...changes }] }, undefined);
			await timeout(0);
			return getContainsSection(container);
		};

		detail.setInput({ plugin, operations });
		await timeout(0);
		const beforeContentsReported = getContainsSection(container);
		const afterContentsReported = await update({ contents: { agents: [], skills: [{ name: 'review' }], commands: [], instructions: [], hooks: [{ name: 'hooks.json' }], mcpServers: [], automations: [] } });
		const afterEnablementChange = await update({ enablement: { effective: false, global: false } });
		const afterUpdate = await update({ version: '2.0.0' });

		assert.deepStrictEqual({ beforeContentsReported, afterContentsReported, afterEnablementChange, afterUpdate, reads }, {
			beforeContentsReported: [{ title: 'Hooks', items: ['sessionStart 1.0.0: 1 commands'] }],
			afterContentsReported: [{ title: 'Skills', items: ['review'] }, { title: 'Hooks', items: ['sessionStart 1.0.0: 1 commands'] }],
			afterEnablementChange: [{ title: 'Skills', items: ['review'] }, { title: 'Hooks', items: ['sessionStart 1.0.0: 1 commands'] }],
			afterUpdate: [{ title: 'Skills', items: ['review'] }, { title: 'Hooks', items: ['sessionStart 2.0.0: 1 commands'] }],
			reads: ['1.0.0', '2.0.0'],
		});
	});

	test('uses the source README URI as the Markdown base URI', async () => {
		const requestService = new StatusRequestService(200, '[Guide](./docs/guide.md)');
		const readme = await loadPluginReadme(
			createMarketplaceItem(URI.parse('https://github.com/owner/repo/blob/main/plugins/example/README.md')),
			fileService,
			requestService,
		);

		assert.deepStrictEqual({
			content: readme?.content,
			baseUri: readme?.baseUri.toString(),
			requests: requestService.requests,
		}, {
			content: '[Guide](./docs/guide.md)',
			baseUri: 'https://github.com/owner/repo/blob/main/plugins/example/README.md',
			requests: ['https://raw.githubusercontent.com/owner/repo/main/plugins/example/README.md'],
		});
	});

	test('resolves an active installed plugin\'s README skill links to the skill file', () => {
		const pluginUri = URI.file('/plugins/example');
		const skillUri = URI.joinPath(pluginUri, 'skills', 'review', 'SKILL.md');
		const plugin = createHarnessPlugin({
			contentUri: pluginUri,
			contents: { agents: [], skills: [{ name: 'review', uri: skillUri }], commands: [], instructions: [], hooks: [], mcpServers: [], automations: [] },
		});

		assert.deepStrictEqual({
			directory: resolveInstalledPluginSkillLink(plugin, dirname(skillUri).toString())?.toString(),
			file: resolveInstalledPluginSkillLink(plugin, skillUri.toString())?.toString(),
			unrelated: resolveInstalledPluginSkillLink(plugin, URI.joinPath(pluginUri, 'docs', 'guide.md').toString())?.toString(),
			notInstalled: resolveInstalledPluginSkillLink(undefined, skillUri.toString())?.toString(),
			inactive: resolveInstalledPluginSkillLink({ ...plugin, enablement: { effective: false, global: true, organizationRequiredEnabled: false } }, skillUri.toString())?.toString(),
			contentsUnknown: resolveInstalledPluginSkillLink({ ...plugin, contents: undefined }, skillUri.toString())?.toString(),
		}, {
			directory: skillUri.toString(),
			file: skillUri.toString(),
			unrelated: undefined,
			notInstalled: undefined,
			inactive: undefined,
			contentsUnknown: undefined,
		});
	});

	test('shows no status for an installed plugin that is active in the session, whatever its global setting', () => {
		const status = (enablement: ICustomizationEnablement) => getInstalledPluginStatusLabel(createHarnessPlugin({ enablement }));

		assert.deepStrictEqual({
			active: status({ effective: true, global: true }),
			// A GitHub Team assignment turns the plugin on for the session without changing the global setting.
			activeButDisabledGlobally: status({ effective: true, global: false }),
			disabledGlobally: status({ effective: false, global: false }),
			disabledForWorkspace: status({ effective: false, global: true, workspace: false }),
			blocked: status({ effective: false, global: true, organizationRequiredEnabled: false }),
		}, {
			active: undefined,
			activeButDisabledGlobally: undefined,
			disabledGlobally: 'Disabled',
			disabledForWorkspace: 'Disabled (Workspace)',
			blocked: 'Blocked by Organization',
		});
	});

	test('treats a missing installed README as expected absence', async () => {
		const readme = await loadPluginReadme(
			{ plugin: createHarnessPlugin(), operations: createPluginOperations(constObservable({ resolved: true, items: [] })) },
			{
				readFile: async () => {
					throw new FileOperationError('Not found', FileOperationResult.FILE_NOT_FOUND);
				},
			},
			new StatusRequestService(200, ''),
		);

		assert.strictEqual(readme, undefined);
	});

	test('rejects HTTP error response bodies', async () => {
		const results: string[] = [];
		for (const statusCode of [404, 500]) {
			try {
				await loadPluginReadme(
					createMarketplaceItem(URI.parse('https://example.test/README.md')),
					fileService,
					new StatusRequestService(statusCode, `${statusCode}: Not Found`),
				);
				results.push('resolved');
			} catch (error) {
				results.push(error instanceof Error ? error.message : String(error));
			}
		}

		assert.deepStrictEqual(results, ['Server returned 404', 'Server returned 500']);
	});
});
