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
import { AgentPluginItemKind, IMarketplacePluginItem } from '../../../browser/agentPluginEditor/agentPluginItems.js';
import { EmbeddedAgentPluginDetail, getInstalledPluginStatusLabel, loadMarketplacePluginContributionEntries, loadPluginReadme, PluginReadmeRenderGuard, resolveInstalledPluginSkillLink, waitForInstalledPlugin } from '../../../browser/aiCustomization/embeddedAgentPluginDetail.js';
import { MarketplaceType, PluginSourceKind } from '../../../common/plugins/pluginMarketplaceService.js';
import { parseMarketplaceReference } from '../../../common/plugins/marketplaceReference.js';
import { createInMemoryFileService } from '../../../../../../platform/files/test/common/inMemoryFileService.js';
import { Schemas } from '../../../../../../base/common/network.js';
import { dirname } from '../../../../../../base/common/resources.js';
import { NullLogService } from '../../../../../../platform/log/common/log.js';
import { DisposableStore } from '../../../../../../base/common/lifecycle.js';
import { NullHoverService } from '../../../../../../platform/hover/test/browser/nullHoverService.js';
import { IHoverService } from '../../../../../../platform/hover/browser/hover.js';
import { ILabelService } from '../../../../../../platform/label/common/label.js';
import { IOpenerService } from '../../../../../../platform/opener/common/opener.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { IMarkdownRendererService } from '../../../../../../platform/markdown/browser/markdownRenderer.js';
import { INotificationService } from '../../../../../../platform/notification/common/notification.js';
import { TestNotificationService } from '../../../../../../platform/notification/test/common/testNotificationService.js';
import { AICustomizationScopes } from '../../../common/aiCustomizationWorkspaceService.js';
import { ICustomizationEnablement, ICustomizationInventory } from '../../../common/customizationHarness/customizationHarnessTypes.js';
import { ICustomizationPlugin, ICustomizationPluginContents, ICustomizationPluginOperations } from '../../../common/customizationHarness/customizationPluginOperations.js';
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

function createMarketplaceItem(readmeUri: URI): IMarketplacePluginItem {
	return {
		kind: AgentPluginItemKind.Marketplace,
		name: 'example',
		description: 'Example plugin',
		version: '1.2.3',
		source: 'plugins/example',
		sourceDescriptor: { kind: PluginSourceKind.RelativePath, path: 'plugins/example' },
		marketplace: 'owner/repo',
		marketplaceReference: parseMarketplaceReference('owner/repo')!,
		marketplaceType: MarketplaceType.Copilot,
		readmeUri,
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

function toHarnessOperations(pluginOperations: ICustomizationPluginOperations): ICustomizationHarnessOperations {
	return { sessionResource: URI.parse('session:/one'), plugins: constObservable(pluginOperations), marketplaces: constObservable(undefined), mcpServers: constObservable(undefined), catalog: constObservable(undefined) };
}

/** A detail page whose active harness has `operations`, and that reads files, such as the README, with `readFile`. */
function createInstalledPluginDetail(disposables: Pick<DisposableStore, 'add'>, operations: ICustomizationPluginOperations, readFile: (uri: URI) => Promise<IFileContent>) {
	const activeOperations = observableValue<ICustomizationHarnessOperations | undefined>('activeOperations', toHarnessOperations(operations));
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
	return { container, detail, activeOperations };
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

	test('waits until the harness reports the installed plugin', async () => {
		const expectedUri = URI.file('/plugins/example');
		const inventory = observableValue<ICustomizationInventory<ICustomizationPlugin>>('plugins', { resolved: true, items: [] });
		const operations = createPluginOperations(inventory);
		const result = waitForInstalledPlugin(constObservable(operations), expectedUri, CancellationToken.None);
		const plugin = createHarnessPlugin({ contentUri: expectedUri });

		inventory.set({ resolved: true, items: [createHarnessPlugin({ id: 'other', contentUri: URI.file('/plugins/other') }), plugin] }, undefined);
		const installed = await result;

		assert.deepStrictEqual({ plugin: installed?.plugin, sameOperations: installed?.operations === operations }, { plugin, sameOperations: true });
	});

	test('stops waiting for the installed plugin when cancelled', async () => {
		const operations = createPluginOperations(constObservable({ resolved: true, items: [] }));
		const cts = disposables.add(new CancellationTokenSource());
		const result = waitForInstalledPlugin(constObservable(operations), URI.file('/plugins/example'), cts.token);

		cts.cancel();

		assert.strictEqual(await result, undefined);
	});

	test('renders the marketplace plugin repository in Details', () => {
		const item = {
			...createMarketplaceItem(URI.parse('https://example.test/README.md')),
			sourceDescriptor: { kind: PluginSourceKind.GitHub, repo: 'octo-org/example' },
		} satisfies IMarketplacePluginItem;
		const opened: string[] = [];
		const factsEl = $('div');
		const detail: { renderMarketplaceFacts(item: IMarketplacePluginItem): void } = Object.assign(Object.create(EmbeddedAgentPluginDetail.prototype), {
			factsEl,
			renderDisposables: disposables.add(new DisposableStore()),
			hoverService: NullHoverService,
			openerService: new class extends mock<IOpenerService>() {
				override async open(uri: URI | string) { opened.push(uri.toString()); return true; }
			}(),
		});
		detail.renderMarketplaceFacts(item);
		const row = [...factsEl.children].find(row => row.querySelector('.embedded-detail-fact-label')?.textContent === 'Repository');
		const link = row?.querySelector('a');
		link?.click();

		assert.deepStrictEqual({ label: link?.textContent, href: link?.href, opened }, {
			label: 'octo-org/example',
			href: 'https://github.com/octo-org/example',
			opened: ['https://github.com/octo-org/example'],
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
		const { container, detail, activeOperations } = createInstalledPluginDetail(disposables, operations, async uri => {
			readmeReads.push(uri.toString());
			return new class extends mock<IFileContent>() { override readonly value = VSBuffer.fromString('# Docs'); }();
		});
		let uninstalled = 0;
		disposables.add(detail.onDidUninstall(() => uninstalled++));
		let unavailable = 0;
		disposables.add(detail.onDidBecomeUnavailable(() => unavailable++));
		const text = (element: Element | null | undefined) => element?.textContent ?? undefined;
		const isShown = (element: HTMLElement) => element.style.display !== 'none';
		const button = (label: string) => [...container.querySelectorAll<HTMLElement>('.embedded-detail-title-actions .monaco-button')].find(candidate => candidate.textContent === label)!;
		const snapshot = () => ({
			name: text(container.querySelector('.embedded-detail-name')),
			status: [...container.querySelectorAll<HTMLElement>('.embedded-detail-status-badge')].filter(isShown).map(badge => badge.textContent),
			description: text(container.querySelector('.embedded-detail-description')),
			actions: [...container.querySelectorAll<HTMLElement>('.embedded-detail-title-actions .monaco-button')].map(action => action.textContent),
			facts: [...container.querySelectorAll<HTMLElement>('.embedded-detail-fact-row')].filter(isShown)
				.map(row => `${text(row.querySelector('.embedded-detail-fact-label'))}: ${text(row.querySelector('.embedded-detail-fact-value'))}`),
			locationActions: container.querySelectorAll('.embedded-detail-copy-button').length,
			contains: getContainsSection(container),
			links: [...container.querySelectorAll('.plugin-detail-contribution-link')].map(link => link.textContent),
			readme: text(container.querySelector('.plugin-detail-readme-content')),
		});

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
		activeOperations.set(toHarnessOperations(new class extends mock<ICustomizationPluginOperations>() { override readonly plugins = inventory; }()), undefined);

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
				facts: ['Version: 1.2.0', 'Location: /plugins/docs'], locationActions: 0, contains, links: ['review'], readme: '# Docs',
			},
			disabled: {
				name: 'docs', status: ['Disabled'], description: 'Documentation helpers', actions: ['Enable Globally', 'Uninstall'],
				facts: ['Version: 1.2.0', 'Location: /plugins/docs'], locationActions: 0, contains, links: [], readme: '# Docs',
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
		const { container, detail } = createInstalledPluginDetail(disposables, operations, async () => {
			throw new FileOperationError('missing', FileOperationResult.FILE_NOT_FOUND);
		});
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

	test('loads contribution details from a marketplace plugin source', async () => {
		const pluginUri = URI.from({ scheme: Schemas.inMemory, path: '/plugins/example' });
		const testFileService = createInMemoryFileService(disposables, Schemas.inMemory);
		const writeFile = (path: string, content: string) => testFileService.writeFile(
			URI.from({ scheme: Schemas.inMemory, path }),
			VSBuffer.fromString(content),
		);
		await writeFile('/plugins/example/.plugin/plugin.json', JSON.stringify({ name: 'example' }));
		await writeFile('/plugins/example/skills/deploy/SKILL.md', '---\nname: deploy\ndescription: Deploy safely\n---');
		await writeFile('/plugins/example/agents/reviewer.agent.md', '---\nname: reviewer\ndescription: Reviews changes\n---');
		await writeFile('/plugins/example/commands/release.md', '# Release');
		await writeFile('/plugins/example/rules/quality.instructions.md', '# Quality');
		await writeFile('/plugins/example/.mcp.json', JSON.stringify({ mcpServers: { example: { command: 'node' } } }));

		const entries = await loadMarketplacePluginContributionEntries(
			createMarketplaceItem(URI.parse('https://example.test/README.md')),
			{
				async ensurePluginSource() { return pluginUri; },
				getPluginInstallUri() { return pluginUri; },
			},
			testFileService,
			{ async userHome() { return URI.file('/home/test'); } },
			new NullLogService(),
			CancellationToken.None,
		);

		assert.deepStrictEqual(entries.map(entry => ({
			kind: entry.kind,
			items: entry.items.map(item => item.name),
		})), [
			{ kind: 'agents', items: ['reviewer'] },
			{ kind: 'skills', items: ['deploy'] },
			{ kind: 'commands', items: ['release'] },
			{ kind: 'instructions', items: ['quality'] },
			{ kind: 'mcp', items: ['example'] },
		]);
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
