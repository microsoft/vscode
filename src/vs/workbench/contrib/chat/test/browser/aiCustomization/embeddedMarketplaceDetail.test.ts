/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as DOM from '../../../../../../base/browser/dom.js';
import { timeout } from '../../../../../../base/common/async.js';
import { bufferToStream, VSBuffer } from '../../../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { CancellationError } from '../../../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { Disposable, IDisposable } from '../../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../../base/common/uri.js';
import { IRequestContext } from '../../../../../../base/parts/request/common/request.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { CustomizationMarketplaceMediaType, ICustomizationMarketplaceResource } from '../../../../../../platform/customizationMarketplace/common/customizationMarketplaceService.js';
import { CustomizationMarketplaceSources } from '../../../../../../platform/customizationMarketplace/common/customizationMarketplaceSources.js';
import { IHoverService } from '../../../../../../platform/hover/browser/hover.js';
import { INotificationService, NoOpNotification, NotificationMessage } from '../../../../../../platform/notification/common/notification.js';
import { IRequestService } from '../../../../../../platform/request/common/request.js';
import { workbenchInstantiationService } from '../../../../../test/browser/workbenchTestServices.js';
import { CopilotConnectorsError } from '../../../browser/aiCustomization/copilotConnectorsService.js';
import { EmbeddedMarketplaceDetail } from '../../../browser/aiCustomization/embeddedMarketplaceDetail.js';
import { CustomizationMarketplaceInstallState, ICustomizationMarketplaceInstallService } from '../../../common/customizationMarketplaceInstallService.js';

suite('EmbeddedMarketplaceDetail', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function render(
		resource: ICustomizationMarketplaceResource,
		readmeContent?: string,
		actions: {
			readonly install?: (resource: ICustomizationMarketplaceResource) => Promise<void>;
			readonly repair?: (resource: ICustomizationMarketplaceResource) => Promise<void>;
			readonly runPrompt?: (prompt: string) => Promise<void>;
			readonly installState?: CustomizationMarketplaceInstallState;
		} = {},
	) {
		const parent = DOM.append(document.body, DOM.$('.embedded-marketplace-detail-test'));
		store.add({ dispose: () => parent.remove() });
		const instantiationService = workbenchInstantiationService(undefined, store);
		const installChangeEmitter = store.add(new Emitter<void>());
		let installState = actions.installState ?? { kind: 'available' };
		const errors: string[] = [];
		let promptOpen = false;
		let requestCount = 0;
		let installCount = 0;
		let repairCount = 0;
		let uninstallCount = 0;
		let cancelCount = 0;
		const openedExternal: Array<URI | string> = [];
		const queryHovers: string[] = [];
		instantiationService.stub(IHoverService, new class extends mock<IHoverService>() {
			override setupDelayedHover(...[target, options]: Parameters<IHoverService['setupDelayedHover']>): IDisposable {
				const resolvedOptions = typeof options === 'function' ? options() : options;
				if (target.classList.contains('marketplace-detail-query-button') && typeof resolvedOptions.content === 'string') {
					queryHovers.push(resolvedOptions.content);
				}
				return Disposable.None;
			}
		}());
		instantiationService.stub(INotificationService, new class extends mock<INotificationService>() {
			override prompt() {
				promptOpen = true;
				return new class extends NoOpNotification {
					override close() { promptOpen = false; }
				}();
			}

			override error(message: NotificationMessage | NotificationMessage[]): void {
				errors.push(String(message));
			}
		}());
		instantiationService.stub(ICustomizationMarketplaceInstallService, new class extends mock<ICustomizationMarketplaceInstallService>() {
			override readonly onDidChange = installChangeEmitter.event;
			override getInstallState() { return installState; }
			override async repair(resource: ICustomizationMarketplaceResource): Promise<void> {
				repairCount++;
				if (actions.repair) {
					await actions.repair(resource);
					installState = { kind: 'installed', target: { kind: 'skill', uri: URI.file('/installed') } };
				}
			}
			override async uninstall() { uninstallCount++; }
			override cancelConnectorOperation() { cancelCount++; }
		}());
		instantiationService.stub(IRequestService, new class extends mock<IRequestService>() {
			override async request(): Promise<IRequestContext> {
				requestCount++;
				return {
					res: { statusCode: 200, headers: {} },
					stream: bufferToStream(VSBuffer.fromString(readmeContent ?? '')),
				};
			}
		}());
		const detail = store.add(instantiationService.createInstance(EmbeddedMarketplaceDetail, parent, {
			getSourceLabel: sourceId => sourceId === CustomizationMarketplaceSources.CopilotConnectors.id ? CustomizationMarketplaceSources.CopilotConnectors.displayName : 'Marketplace',
			install: async resource => {
				installCount++;
				if (actions.install) {
					await actions.install(resource);
					installState = { kind: 'installed', target: { kind: 'skill', uri: URI.file('/installed') } };
				}
			},
			runPrompt: actions.runPrompt ?? (async () => { }),
			openExternal: async resource => { openedExternal.push(resource); },
		}));
		detail.setInput(resource);
		return {
			detail,
			parent,
			fireInstallChange: () => installChangeEmitter.fire(),
			setInstallState: (state: CustomizationMarketplaceInstallState) => {
				installState = state;
				installChangeEmitter.fire();
			},
			getRequestCount: () => requestCount,
			getActionCounts: () => ({ installCount, repairCount, uninstallCount }),
			getCancelCount: () => cancelCount,
			getOpenedExternal: () => openedExternal.map(resource => typeof resource === 'string' ? resource : resource.toString()),
			getErrors: () => errors,
			isPromptOpen: () => promptOpen,
			getQueryHovers: () => queryHovers,
		};
	}

	test('renders ordered metadata and representative queries', async () => {
		const { detail, parent, getOpenedExternal, getQueryHovers } = render({
			sourceId: 'test',
			identifier: 'review',
			displayName: 'Repository review',
			description: 'Reviews pull requests.',
			mediaType: CustomizationMarketplaceMediaType.Skill,
			publisher: 'Example',
			version: '1.2.0',
			stars: 42,
			tags: ['review'],
			capabilities: ['Find risks'],
			representativeQueries: ['Review this change', 'Find security risks', 'Summarize this repository', 'Explain the architecture'],
			url: URI.parse('https://example.com/review'),
			repository: URI.parse('https://github.com/example/review'),
			icon: URI.parse('https://example.com/review.svg'),
		});
		parent.querySelector<HTMLElement>('.embedded-detail-header-link')?.click();
		await timeout(0);
		assert.deepStrictEqual({
			heading: parent.querySelector('h2')?.textContent,
			publisher: parent.querySelector<HTMLElement>('.embedded-detail-header-link')?.textContent,
			publisherHref: parent.querySelector<HTMLAnchorElement>('.embedded-detail-header-link')?.getAttribute('href'),
			icon: parent.querySelector<HTMLImageElement>('.marketplace-detail-icon img')?.getAttribute('src'),
			facts: [...parent.querySelectorAll('dt, dd')].map(element => element.textContent),
			queries: [...parent.querySelectorAll('.marketplace-detail-query-text')].map(element => element.textContent),
			queryActionIcons: [...parent.querySelectorAll('.marketplace-detail-query-action .codicon')].map(element => element.className),
			queryHovers: getQueryHovers(),
			links: [...parent.querySelectorAll('.embedded-detail-fact-link')].map(element => element.textContent),
			actions: [...parent.querySelectorAll('.embedded-detail-title-actions .monaco-button')].map(element => element.textContent),
			openedExternal: getOpenedExternal(),
			accessible: detail.getAccessibilityContent(),
		}, {
			heading: 'Repository review',
			publisher: 'Example',
			publisherHref: 'https://github.com/example',
			icon: 'https://example.com/review.svg',
			facts: ['Type', 'Skill', 'Publisher', 'Example', 'Version', '1.2.0', 'Source', 'Marketplace', 'Tags', 'review', 'Repository', 'example/review'],
			queries: ['Review this change', 'Find security risks', 'Summarize this repository'],
			queryActionIcons: ['codicon codicon-arrow-up-compact', 'codicon codicon-arrow-up-compact', 'codicon codicon-arrow-up-compact'],
			queryHovers: ['Review this change', 'Find security risks', 'Summarize this repository'],
			links: ['Example', 'Marketplace', 'example/review'],
			actions: ['Install'],
			openedExternal: ['https://github.com/example'],
			accessible: 'Repository review\n\nExample\n\nReviews pull requests.\n\nGet started: Review this change, Find security risks, Summarize this repository\n\nType: Skill\n\nPublisher: Example\n\nVersion: 1.2.0\n\nSource: Marketplace\n\nTags: review\n\nRepository: example/review',
		});
	});

	test('shows connector homepage and source links instead of publisher attribution', async () => {
		const sourceUrl = 'https://docs.github.com/en/copilot/concepts/customizations/copilot-connectors';
		const homepageUrl = 'https://amplitude.com/a%2Fb?query=x%26y';
		const resource: ICustomizationMarketplaceResource = {
			sourceId: CustomizationMarketplaceSources.CopilotConnectors.id,
			identifier: 'amplitude',
			displayName: 'Amplitude',
			description: 'Analytics',
			mediaType: CustomizationMarketplaceMediaType.McpServer,
			publisher: 'GitHub',
			publisherUrl: URI.parse('https://github.com/'),
			homepage: homepageUrl,
			url: URI.parse(sourceUrl),
			tags: [],
			capabilities: [],
			representativeQueries: [],
			installation: { kind: 'copilotConnector', name: 'amplitude' },
		};
		const { detail, parent, getOpenedExternal } = render(resource);
		const getHomepage = () => [...parent.querySelectorAll('dt')]
			.find(element => element.textContent === 'Homepage')
			?.nextElementSibling?.querySelector<HTMLAnchorElement>('a');
		const homepage = getHomepage();
		const source = parent.querySelector<HTMLAnchorElement>('.marketplace-detail-facts .embedded-detail-fact-link');
		homepage?.click();
		source?.click();
		await timeout(0);
		const initial = {
			name: parent.querySelector('h2')?.textContent,
			headerLink: parent.querySelector<HTMLElement>('.embedded-detail-header-link')?.style.display,
			homepage: homepage?.textContent,
			homepageHref: homepage?.getAttribute('href'),
			homepageTabIndex: homepage?.tabIndex,
			facts: [...parent.querySelectorAll('dt, dd')].map(element => element.textContent),
			sourceHref: source?.getAttribute('href'),
			opened: getOpenedExternal(),
			accessible: detail.getAccessibilityContent(),
		};
		detail.setInput({ ...resource, homepage: undefined });
		const withoutHomepage = {
			homepage: getHomepage(),
			accessible: detail.getAccessibilityContent(),
		};
		detail.clearInput();
		const cleared = getHomepage();

		assert.deepStrictEqual({ initial, withoutHomepage, cleared }, {
			initial: {
				name: 'Amplitude',
				headerLink: 'none',
				homepage: homepageUrl,
				homepageHref: homepageUrl,
				homepageTabIndex: 0,
				facts: ['Type', 'MCP server', 'Source', 'Copilot Connectors', 'Homepage', homepageUrl],
				sourceHref: sourceUrl,
				opened: [homepageUrl, sourceUrl],
				accessible: `Amplitude\n\nAnalytics\n\nType: MCP server\n\nSource: Copilot Connectors\n\nHomepage: ${homepageUrl}`,
			},
			withoutHomepage: {
				homepage: undefined,
				accessible: 'Amplitude\n\nAnalytics\n\nType: MCP server\n\nSource: Copilot Connectors',
			},
			cleared: undefined,
		});
	});

	test('installs the item before running a representative query', async () => {
		const calls: string[] = [];
		const resource: ICustomizationMarketplaceResource = {
			sourceId: 'test',
			identifier: 'review',
			displayName: 'Repository review',
			description: 'Reviews pull requests.',
			mediaType: CustomizationMarketplaceMediaType.Skill,
			tags: [],
			capabilities: [],
			representativeQueries: ['Review this change'],
		};
		const { parent } = render(resource, undefined, {
			install: async installedResource => { calls.push(`install:${installedResource.identifier}`); },
			runPrompt: async prompt => { calls.push(`prompt:${prompt}`); },
		});

		parent.querySelector<HTMLElement>('.marketplace-detail-query-button')?.click();
		await timeout(0);

		assert.deepStrictEqual({
			calls,
			label: parent.querySelector('.marketplace-detail-query-text')?.textContent,
			ariaLabel: parent.querySelector('.marketplace-detail-query-button')?.getAttribute('aria-label'),
			ariaBusy: parent.querySelector('.marketplace-detail-query-button')?.getAttribute('aria-busy'),
		}, {
			calls: ['install:review', 'prompt:Review this change'],
			label: 'Review this change',
			ariaLabel: 'Install Repository review and start a new Copilot session with prompt: Review this change',
			ariaBusy: null,
		});
	});

	test('repairs a missing item before running a representative query', async () => {
		const calls: string[] = [];
		const resource: ICustomizationMarketplaceResource = {
			sourceId: 'test',
			identifier: 'review',
			displayName: 'Repository review',
			description: 'Reviews pull requests.',
			mediaType: CustomizationMarketplaceMediaType.Skill,
			tags: [],
			capabilities: [],
			representativeQueries: ['Review this change'],
		};
		const { parent } = render(resource, undefined, {
			installState: { kind: 'missing', target: { kind: 'skill', uri: URI.file('/missing') } },
			repair: async repairedResource => { calls.push(`repair:${repairedResource.identifier}`); },
			runPrompt: async prompt => { calls.push(`prompt:${prompt}`); },
		});

		parent.querySelector<HTMLElement>('.marketplace-detail-query-button')?.click();
		await timeout(0);

		assert.deepStrictEqual(calls, ['repair:review', 'prompt:Review this change']);
	});

	test('does not run a representative query from a non-runnable install state', async () => {
		const calls: string[] = [];
		const resource: ICustomizationMarketplaceResource = {
			sourceId: 'test',
			identifier: 'review',
			displayName: 'Repository review',
			description: 'Reviews pull requests.',
			mediaType: CustomizationMarketplaceMediaType.Skill,
			tags: [],
			capabilities: [],
			representativeQueries: ['Review this change'],
		};
		const { parent, getErrors } = render(resource, undefined, {
			installState: { kind: 'error', target: { kind: 'skill', uri: URI.file('/broken') }, message: 'Broken' },
			runPrompt: async prompt => { calls.push(prompt); },
		});

		parent.querySelector<HTMLElement>('.marketplace-detail-query-button')?.click();
		await timeout(0);

		assert.deepStrictEqual({
			calls,
			errors: getErrors(),
		}, {
			calls: [],
			errors: ['Could not run the prompt with Repository review. The customization cannot run while its state is: Installation error: Broken.'],
		});
	});

	test('omits absent optional metadata', () => {
		const { detail, parent } = render({
			sourceId: 'test',
			identifier: 'notes',
			displayName: 'Project notes',
			description: '',
			mediaType: CustomizationMarketplaceMediaType.Skill,
			tags: [],
			capabilities: [],
			representativeQueries: [],
		});
		assert.deepStrictEqual({
			facts: [...parent.querySelectorAll('dt, dd')].map(element => element.textContent),
			queries: parent.querySelectorAll('.marketplace-detail-query-list li').length,
			publisherDisplay: parent.querySelector<HTMLElement>('.embedded-detail-header-link')?.style.display,
			actions: [...parent.querySelectorAll('.embedded-detail-title-actions .monaco-button')].map(element => element.textContent),
			accessible: detail.getAccessibilityContent(),
		}, {
			facts: ['Type', 'Skill', 'Source', 'Marketplace'],
			queries: 0,
			publisherDisplay: 'none',
			actions: ['Install'],
			accessible: 'Project notes\n\nType: Skill\n\nSource: Marketplace',
		});
	});

	test('uses connection actions for Copilot connectors', async () => {
		const resource: ICustomizationMarketplaceResource = {
			sourceId: 'connectors',
			identifier: 'mail',
			displayName: 'Mail',
			description: 'Search mail.',
			mediaType: CustomizationMarketplaceMediaType.McpServer,
			publisher: 'GitHub Copilot',
			tags: [],
			capabilities: [],
			representativeQueries: [],
			installation: { kind: 'copilotConnector', name: 'mail' },
		};
		const available = render(resource);
		const installed = render(resource, undefined, { installState: { kind: 'installed', target: { kind: 'copilotConnector', name: 'mail' } } });

		available.parent.querySelector<HTMLElement>('.embedded-detail-title-actions .monaco-button')?.click();
		installed.parent.querySelector<HTMLElement>('.embedded-detail-title-actions .monaco-button')?.click();
		await timeout(0);

		assert.deepStrictEqual({
			availableAction: available.parent.querySelector('.embedded-detail-title-actions .monaco-button')?.textContent,
			installedAction: installed.parent.querySelector('.embedded-detail-title-actions .monaco-button')?.textContent,
			availableCounts: available.getActionCounts(),
			installedCounts: installed.getActionCounts(),
		}, {
			availableAction: 'Connect',
			installedAction: 'Disconnect',
			availableCounts: { installCount: 1, repairCount: 0, uninstallCount: 0 },
			installedCounts: { installCount: 0, repairCount: 0, uninstallCount: 1 },
		});
	});

	test('offers Cancel while a Copilot connector is connecting', async () => {
		const resource: ICustomizationMarketplaceResource = {
			sourceId: 'connectors',
			identifier: 'mail',
			displayName: 'Mail',
			description: 'Search mail.',
			mediaType: CustomizationMarketplaceMediaType.McpServer,
			publisher: 'GitHub Copilot',
			tags: [],
			capabilities: [],
			representativeQueries: [],
			installation: { kind: 'copilotConnector', name: 'mail' },
		};
		const { detail, parent, setInstallState, getCancelCount, getErrors } = render(resource, undefined, { installState: { kind: 'installing' } });
		const getButtons = () => [...parent.querySelectorAll<HTMLElement>('.embedded-detail-title-actions .monaco-button')].map(button => ({
			label: button.textContent,
			enabled: !button.classList.contains('disabled'),
		}));

		const connecting = getButtons();
		const primaryAction = detail.primaryAction?.label;
		parent.querySelectorAll<HTMLElement>('.embedded-detail-title-actions .monaco-button')[1]?.click();
		const cancelCount = getCancelCount();
		setInstallState({ kind: 'available' });
		await timeout(0);

		assert.deepStrictEqual({ connecting, primaryAction, cancelCount, afterCancel: getButtons(), errors: getErrors() }, {
			connecting: [{ label: 'Connecting...', enabled: false }, { label: 'Cancel', enabled: true }],
			primaryAction: 'Cancel',
			cancelCount: 1,
			afterCancel: [{ label: 'Connect', enabled: true }],
			errors: [],
		});
	});

	test('closes Retry when Connect becomes unavailable or the detail is disposed', async () => {
		const resource: ICustomizationMarketplaceResource = {
			sourceId: 'connectors', identifier: 'mail', displayName: 'Mail', description: 'Search mail.',
			mediaType: CustomizationMarketplaceMediaType.McpServer, tags: [], capabilities: [], representativeQueries: [],
			installation: { kind: 'copilotConnector', name: 'mail' },
		};
		const { detail, parent, setInstallState, isPromptOpen } = render(resource, undefined, {
			install: async () => { throw new CopilotConnectorsError('Connection changed', 409, { kind: 'retry', context: CancellationToken.None, onDidRetry: Event.None }); },
		});
		const connect = async () => {
			parent.querySelector<HTMLElement>('.embedded-detail-title-actions .monaco-button')?.click();
			await timeout(0);
			assert.ok(isPromptOpen());
		};
		await connect();
		setInstallState({ kind: 'installed', target: { kind: 'copilotConnector', name: 'mail' } });
		assert.ok(!isPromptOpen());
		setInstallState({ kind: 'available' });
		await connect();
		detail.dispose();
		assert.ok(!isPromptOpen());
	});

	test('does not report an error when connecting a Copilot connector is cancelled', async () => {
		const resource: ICustomizationMarketplaceResource = {
			sourceId: 'connectors',
			identifier: 'mail',
			displayName: 'Mail',
			description: 'Search mail.',
			mediaType: CustomizationMarketplaceMediaType.McpServer,
			publisher: 'GitHub Copilot',
			tags: [],
			capabilities: [],
			representativeQueries: [],
			installation: { kind: 'copilotConnector', name: 'mail' },
		};
		const { parent, getActionCounts, getErrors } = render(resource, undefined, {
			install: async () => { throw new CancellationError(); },
		});

		parent.querySelector<HTMLElement>('.embedded-detail-title-actions .monaco-button')?.click();
		await timeout(0);

		assert.deepStrictEqual({ counts: getActionCounts(), errors: getErrors() }, {
			counts: { installCount: 1, repairCount: 0, uninstallCount: 0 },
			errors: [],
		});
	});

	test('renders failure states and repairs missing customizations', async () => {
		const resource: ICustomizationMarketplaceResource = {
			sourceId: 'test',
			identifier: 'review',
			displayName: 'Repository review',
			description: 'Reviews pull requests.',
			mediaType: CustomizationMarketplaceMediaType.Skill,
			tags: [],
			capabilities: [],
			representativeQueries: [],
		};
		const target = { kind: 'skill' as const, uri: URI.file('C:\\skills\\review') };
		const missing = render(resource, undefined, { installState: { kind: 'missing', target } });
		const blockedMissing = render(resource, undefined, { installState: { kind: 'missing', target, repairUnavailableMessage: 'The source is no longer available.' } });
		const error = render(resource, undefined, { installState: { kind: 'error', target, message: 'Installation failed.' } });
		const unavailable = render(resource, undefined, { installState: { kind: 'unavailable', message: 'This item requires a newer version.' } });

		missing.parent.querySelector<HTMLElement>('.embedded-detail-title-actions .monaco-button')?.click();
		await timeout(0);

		const state = (result: ReturnType<typeof render>) => ({
			banner: result.parent.querySelector('.mcp-detail-diagnostic-card')?.textContent,
			bannerClass: result.parent.querySelector('.mcp-detail-diagnostic-card')?.className,
			action: result.parent.querySelector<HTMLElement>('.embedded-detail-title-actions .monaco-button')?.textContent,
			actionDisabled: result.parent.querySelector<HTMLElement>('.embedded-detail-title-actions .monaco-button')?.classList.contains('disabled'),
			accessible: result.detail.getAccessibilityContent(),
		});
		assert.deepStrictEqual({
			missing: state(missing),
			missingCounts: missing.getActionCounts(),
			blockedMissing: state(blockedMissing),
			error: state(error),
			unavailable: state(unavailable),
		}, {
			missing: {
				banner: 'This customization needs repair',
				bannerClass: 'mcp-detail-diagnostic-card warning',
				action: 'Repair',
				actionDisabled: false,
				accessible: 'Repository review\n\nReviews pull requests.\n\nThis customization needs repair\n\nType: Skill\n\nSource: Marketplace\n\nLocation: c:\\skills\\review',
			},
			missingCounts: { installCount: 0, repairCount: 1, uninstallCount: 0 },
			blockedMissing: {
				banner: 'This customization needs repairThe source is no longer available.',
				bannerClass: 'mcp-detail-diagnostic-card warning',
				action: 'Repair',
				actionDisabled: true,
				accessible: 'Repository review\n\nReviews pull requests.\n\nThis customization needs repair\nThe source is no longer available.\n\nType: Skill\n\nSource: Marketplace\n\nLocation: c:\\skills\\review',
			},
			error: {
				banner: 'This customization has an errorInstallation failed.',
				bannerClass: 'mcp-detail-diagnostic-card error',
				action: 'Install',
				actionDisabled: true,
				accessible: 'Repository review\n\nReviews pull requests.\n\nThis customization has an error\nInstallation failed.\n\nType: Skill\n\nSource: Marketplace\n\nLocation: c:\\skills\\review',
			},
			unavailable: {
				banner: 'This customization is unavailableThis item requires a newer version.',
				bannerClass: 'mcp-detail-diagnostic-card warning',
				action: 'Unavailable',
				actionDisabled: true,
				accessible: 'Repository review\n\nReviews pull requests.\n\nThis customization is unavailable\nThis item requires a newer version.\n\nType: Skill\n\nSource: Marketplace',
			},
		});
	});

	test('fetches and renders the plugin README inline without a Contains section', async () => {
		const { detail, parent, fireInstallChange, getRequestCount } = render({
			sourceId: 'test',
			identifier: 'frontend-design',
			displayName: 'Frontend Design',
			description: 'Design UI.',
			mediaType: CustomizationMarketplaceMediaType.CopilotPlugin,
			tags: [],
			capabilities: [],
			representativeQueries: [],
			installation: { kind: 'plugin', repository: 'example/frontend-design', ref: 'main', path: '' },
			readmeUri: URI.parse('https://raw.githubusercontent.com/example/frontend-design/main/README.md'),
		}, '# Frontend Design\n\nUse the design system.');

		await timeout(0);
		fireInstallChange();
		await timeout(0);

		assert.deepStrictEqual({
			contains: parent.querySelector('.plugin-detail-contributions')?.textContent,
			readme: parent.querySelector('.plugin-detail-readme-content')?.textContent,
			accessible: detail.getAccessibilityContent(),
			requestCount: getRequestCount(),
		}, {
			contains: undefined,
			readme: 'Frontend Design\nUse the design system.',
			accessible: 'Frontend Design\n\nDesign UI.\n\nType: Plugin\n\nSource: Marketplace\n\nPlugin README:\n# Frontend Design\n\nUse the design system.',
			requestCount: 1,
		});
	});
});
