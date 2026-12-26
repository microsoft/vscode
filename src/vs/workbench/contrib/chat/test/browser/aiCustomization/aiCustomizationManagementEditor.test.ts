/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $ } from '../../../../../../base/browser/dom.js';
import { IListEvent } from '../../../../../../base/browser/ui/list/list.js';
import { List } from '../../../../../../base/browser/ui/list/listWidget.js';
import { DeferredPromise, Delayer, raceCancellationError, Sequencer, timeout } from '../../../../../../base/common/async.js';
import { VSBuffer } from '../../../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../../base/common/codicons.js';
import { CancellationError, errorHandler, setUnexpectedErrorHandler } from '../../../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../../../base/common/event.js';
import { DisposableStore, MutableDisposable, toDisposable } from '../../../../../../base/common/lifecycle.js';
import { SaveReason } from '../../../../../common/editor.js';
import { ResourceMap } from '../../../../../../base/common/map.js';
import { Schemas } from '../../../../../../base/common/network.js';
import { derived, ISettableObservable, observableValue } from '../../../../../../base/common/observable.js';
import { dirname, isEqual } from '../../../../../../base/common/resources.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { runWithFakedTimers } from '../../../../../../base/test/common/timeTravelScheduler.js';
import { Range } from '../../../../../../editor/common/core/range.js';
import type { IManagedHover } from '../../../../../../base/browser/ui/hover/hover.js';
import { IHoverService } from '../../../../../../platform/hover/browser/hover.js';
import { NullHoverService } from '../../../../../../platform/hover/test/browser/nullHoverService.js';
import { IFileService } from '../../../../../../platform/files/common/files.js';
import { createInMemoryFileService } from '../../../../../../platform/files/test/common/inMemoryFileService.js';
import { IConfigurationService, IConfigurationValue } from '../../../../../../platform/configuration/common/configuration.js';
import { IConfirmation, IDialogService } from '../../../../../../platform/dialogs/common/dialogs.js';
import { CustomizationMarketplaceConfiguration, CustomizationMarketplaceSources } from '../../../../../../platform/customizationMarketplace/common/customizationMarketplaceSources.js';
import { CustomizationMarketplaceMediaType, ICustomizationMarketplacePage, ICustomizationMarketplaceQuery, ICustomizationMarketplaceResource } from '../../../../../../platform/customizationMarketplace/common/customizationMarketplaceService.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { AGENT_BUILTIN_CUSTOMIZATION_SCHEME } from '../../../../../../platform/agentHost/common/agentHostCustomizationUri.js';
import { toAgentHostUri } from '../../../../../../platform/agentHost/common/agentHostUri.js';
import { IInstantiationService } from '../../../../../../platform/instantiation/common/instantiation.js';
import { NotificationTelemetryId, type NotificationTelemetry } from '../../../../../../platform/notification/common/notificationTelemetry.js';
import { IProgressService, Progress, ProgressLocation } from '../../../../../../platform/progress/common/progress.js';
import { URI } from '../../../../../../base/common/uri.js';
import { CustomizationInstallationConfigurationService, ICustomizationInstallationConfigurationService } from '../../../browser/agentSessions/agentHost/customizationInstallationConfigurationService.js';
import { AICustomizationManagementEditor, CopilotConnectorDetailOpenResult, isCurrentConnectorDetailNavigation, isCurrentPluginContributionNavigation } from '../../../browser/aiCustomization/aiCustomizationManagementEditor.js';
import { ICopilotConnector, ICopilotConnectorsService } from '../../../browser/aiCustomization/copilotConnectorsService.js';
import { IAICustomizationListItem } from '../../../browser/aiCustomization/aiCustomizationItemSource.js';
import { IHarnessPluginDetailInput, PluginDetailInput } from '../../../browser/aiCustomization/customizationHarnessPlugins.js';
import { ChatConfiguration } from '../../../common/constants.js';
import { PromptsConfig } from '../../../common/promptSyntax/config/config.js';
import { CustomizationMigration, CustomizationMigrationCandidate, CustomizationMigrationType, FileCustomizationMigrationFailureReason, GuidanceCustomizationMigration, ICustomizationMigrationService, IMcpServerCustomizationMigrationCandidate, IMcpServerCustomizationMigrationExclusion, IPluginMarketplaceCustomizationMigrationCandidate, isFileCustomizationMigrationCandidate, McpServerCustomizationMigrationFailureReason, MigratableConfiguration } from '../../../common/promptSyntax/service/customizationMigrationService.js';
import type { ICustomizationMigrationTelemetryService } from '../../../common/promptSyntax/service/customizationMigrationTelemetryService.js';
import { PromptsStorage } from '../../../common/promptSyntax/service/promptsService.js';
import { IHeaderAttribute, PromptFileParser } from '../../../common/promptSyntax/promptFileParser.js';
import { PromptFileSource, PromptsType, Target } from '../../../common/promptSyntax/promptTypes.js';
import { AICustomizationManagementSection, AICustomizationSources, type AICustomizationSource } from '../../../common/aiCustomizationWorkspaceService.js';
import { CustomizationMigrationCategoryId, getCustomizationMigrationCategory, ICustomizationMigrationCategory } from '../../../browser/aiCustomization/customizationMigrationCategories.js';
import type { ICustomizationHarnessService, ICustomizationSourceFolder, IHarnessDescriptor } from '../../../common/customizationHarnessService.js';
import type { IMigratedCustomizationsWithFailureReasonsResult } from '../../../browser/aiCustomization/customizationMigration.js';
import type { ICustomizationMigrationCategorySummary, IInstalledCustomizationTarget } from '../../../browser/aiCustomization/aiCustomizationWelcomePage.js';
import { AICustomizationManagementEditorInput } from '../../../browser/aiCustomization/aiCustomizationManagementEditorInput.js';
import { AICustomizationManagementSectionBadgeProvider, aiCustomizationManagementSectionRegistry, IAICustomizationManagementSectionWidget } from '../../../browser/aiCustomization/aiCustomizationManagementSectionRegistry.js';
import { IMcpServerDetailInput } from '../../../browser/aiCustomization/embeddedMcpServerDetail.js';
import { TestProgressService, workbenchInstantiationService } from '../../../../../test/browser/workbenchTestServices.js';
import { McpServerType } from '../../../../../../platform/mcp/common/mcpPlatformTypes.js';
import type { ICustomizationMigrationDashboardDestination, ICustomizationMigrationDashboardItem, ICustomizationMigrationDashboardOverview } from '../../../browser/aiCustomization/customizationMigrationDashboard.js';
import { type ICustomizationMigrationRecoveryManifest, listCustomizationMigrationRecoveries, prepareCustomizationMigrationRecovery, updateCustomizationMigrationRecovery } from '../../../browser/aiCustomization/customizationMigrationRecovery.js';
import { CustomizationMigrationResultToolId } from '../../../browser/aiCustomization/customizationMigrationResultTool.js';
import { InMemoryStorageService, IStorageService } from '../../../../../../platform/storage/common/storage.js';
import { NullTelemetryService } from '../../../../../../platform/telemetry/common/telemetryUtils.js';
import { ITelemetryService } from '../../../../../../platform/telemetry/common/telemetry.js';
import { TestExperimentTriggerTelemetryService } from '../../../../../../platform/telemetry/test/common/experimentTriggerTestUtils.js';
import { IMcpWorkbenchService, McpServerInstallState, mcpOAuthClientSecretStorageKey } from '../../../../mcp/common/mcpTypes.js';
import type { IEditorService } from '../../../../../services/editor/common/editorService.js';
import { ICustomizationPlugin, ICustomizationPluginOperations } from '../../../common/customizationHarness/customizationPluginOperations.js';
import { Severity } from '../../../../../../platform/notification/common/notification.js';

function createHarnessPluginDetailInput(contentUri: URI, label: string): IHarnessPluginDetailInput {
	const plugin: ICustomizationPlugin = { id: contentUri.toString(), label, scope: 'user', contentUri, enablement: { effective: true, global: true }, removable: true };
	return { plugin, operations: new class extends mock<ICustomizationPluginOperations>() { }() };
}

suite('aiCustomizationManagementEditor', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('keeps the customization editor modal', () => {
		const input = store.add(new AICustomizationManagementEditorInput());
		assert.deepStrictEqual(input.getModalEditorOptions(), {
			compactHeader: true,
			canMoveToEditorArea: false,
		});
	});

	test('preserves the marketplace subpage when plugin counts update the sidebar selection', () => {
		const selections: AICustomizationManagementSection[] = [];
		const harness = {
			pluginMarketplacesVisible: true,
			selectedSection: AICustomizationManagementSection.Plugins,
			showMarketplaceInDiscover: () => false,
			ensureSectionsListReflectsActiveSection: (section: AICustomizationManagementSection) => selections.push(section),
		};
		const selectSection = Reflect.get(AICustomizationManagementEditor.prototype, 'selectSection') as (
			this: typeof harness, section: AICustomizationManagementSection,
		) => void;
		selectSection.call(harness, AICustomizationManagementSection.Plugins);
		assert.deepStrictEqual({ visible: harness.pluginMarketplacesVisible, selections }, {
			visible: true, selections: [AICustomizationManagementSection.Plugins],
		});
	});

	test('includes the customization target in the modal title', () => {
		const input = store.add(new AICustomizationManagementEditorInput());
		const labels = [[input.getName(), input.getDescription()]];
		input.setTargetLabels('Copilot');
		labels.push([input.getName(), input.getDescription()]);
		input.setTargetLabels('Copilot', 'vscode');
		labels.push([input.getName(), input.getDescription()]);
		input.setTargetLabels('Copilot', 'vscode', 'Cloud');
		labels.push([input.getName(), input.getDescription()]);
		input.setTargetLabels('Copilot', undefined, 'hawks-mac-mini');
		labels.push([input.getName(), input.getDescription()]);
		input.setTargetLabels('', 'vscode');
		labels.push([input.getName(), input.getDescription()]);
		input.setTargetLabels('', '');
		labels.push([input.getName(), input.getDescription()]);
		input.setTargetLabels(undefined);
		labels.push([input.getName(), input.getDescription()]);
		assert.deepStrictEqual(labels, [
			['Customizations', undefined],
			['Customizations', '(Copilot)'],
			['Customizations', '(Copilot · vscode)'],
			['Customizations', '(Copilot · vscode · Cloud)'],
			['Customizations', '(Copilot · hawks-mac-mini)'],
			['Customizations', '(vscode)'],
			['Customizations', undefined],
			['Customizations', undefined],
		]);
	});

	test('opens a Copilot connector detail by display name', async () => {
		const input = store.add(new AICustomizationManagementEditorInput());
		const connector: ICopilotConnector = {
			name: 'connector-catalog-entry-7f3a',
			displayName: 'Linear',
			description: 'Triage your open issues in Linear',
			tags: [],
			keywords: [],
			capabilities: [],
			representativeQueries: [],
			connectionStatus: 'not_connected',
			scopes: [],
			mcpServers: [],
		};
		const opened: ICopilotConnector[] = [];
		const selectedSections: AICustomizationManagementSection[] = [];
		const harness = {
			contentNavigationGeneration: 1,
			input,
			copilotConnectorsService: {
				getConnectors: async () => [connector],
			} as Pick<ICopilotConnectorsService, 'getConnectors'>,
			selectSectionById: (section: AICustomizationManagementSection) => selectedSections.push(section),
			showEmbeddedConnectorDetail: (candidate: ICopilotConnector) => opened.push(candidate),
		};
		const showCopilotConnectorDetail = Reflect.get(AICustomizationManagementEditor.prototype, 'showCopilotConnectorDetail') as (
			this: typeof harness,
			connectorName: string,
			connectorDisplayName?: string,
		) => Promise<CopilotConnectorDetailOpenResult>;

		const result = await showCopilotConnectorDetail.call(harness, 'linear', 'Linear');

		assert.deepStrictEqual({
			result,
			selectedSections,
			opened: opened.map(candidate => candidate.name),
		}, {
			result: CopilotConnectorDetailOpenResult.Opened,
			selectedSections: [AICustomizationManagementSection.McpServers],
			opened: ['connector-catalog-entry-7f3a'],
		});
	});

	test('rejects stale plugin contribution navigation', () => {
		assert.deepStrictEqual([
			isCurrentPluginContributionNavigation(2, 2, AICustomizationManagementSection.Skills, AICustomizationManagementSection.Skills, true),
			isCurrentPluginContributionNavigation(1, 2, AICustomizationManagementSection.Skills, AICustomizationManagementSection.Skills, true),
			isCurrentPluginContributionNavigation(2, 2, AICustomizationManagementSection.Skills, AICustomizationManagementSection.Agents, true),
			isCurrentPluginContributionNavigation(2, 2, AICustomizationManagementSection.Skills, AICustomizationManagementSection.Skills, false),
		], [true, false, false, false]);
	});

	suite('legacy MCP marketplace links', () => {
		const name = 'com.figma.mcp/mcp';
		const githubEntry: ICustomizationMarketplaceResource = {
			sourceId: CustomizationMarketplaceSources.AgentFinderPublicFeed.id,
			identifier: 'urn:air:api.mcp.github.com:com.figma.mcp:mcp',
			displayName: 'Figma',
			description: '',
			mediaType: CustomizationMarketplaceMediaType.McpServer,
			tags: [], capabilities: [], representativeQueries: [],
			installation: { kind: 'providerCatalog', resourceKind: 'mcp', selectionId: 'opaque-selection' },
		};
		const galleryEntry: ICustomizationMarketplaceResource = {
			...githubEntry,
			sourceId: CustomizationMarketplaceSources.McpGallery.id,
			identifier: `default:${name}`,
			installation: { kind: 'mcpGallery', name, registry: 'default', registryUrl: 'https://api.mcp.github.com' },
		};

		function createHarness(query: (options: ICustomizationMarketplaceQuery) => Promise<ICustomizationMarketplacePage>, serverName = name) {
			const opened: ICustomizationMarketplaceResource[] = [];
			const messages: string[] = [];
			const searches: string[] = [];
			const preserveFocusValues: (boolean | undefined)[] = [];
			const requests: ICustomizationMarketplaceQuery[] = [];
			const configurationService = new TestConfigurationService({
				[CustomizationMarketplaceConfiguration.MarketplaceEnabled]: true,
				[CustomizationMarketplaceConfiguration.AgentFinderPublicFeedEnabled]: true,
			});
			const harness = {
				contentNavigationGeneration: 1,
				input: store.add(new AICustomizationManagementEditorInput()),
				configurationService,
				marketplaceService: {
					sources: [CustomizationMarketplaceSources.AgentFinderPublicFeed, CustomizationMarketplaceSources.McpGallery],
					query: async (options: ICustomizationMarketplaceQuery) => {
						requests.push(options);
						return query(options);
					},
				},
				selectSectionById: () => { harness.contentNavigationGeneration++; },
				showMarketplaceDetail: (resource: ICustomizationMarketplaceResource, _origin: unknown, preserveFocus?: boolean) => {
					opened.push(resource);
					preserveFocusValues.push(preserveFocus);
				},
				setSearchQuery: (value: string) => searches.push(value),
				notificationService: { info: (message: string) => messages.push(message), warn: (message: string) => messages.push(message) },
			};
			const show = Reflect.get(AICustomizationManagementEditor.prototype, 'showMcpMarketplaceDetail') as (
				this: typeof harness, name: string, registryUrl?: string, preserveFocus?: boolean
			) => Promise<void>;
			return { harness, opened, messages, searches, preserveFocusValues, requests, show: (registryUrl?: string, preserveFocus?: boolean) => show.call(harness, serverName, registryUrl, preserveFocus) };
		}

		test('opens Netdata MCP details from the gallery for the Agents window registry link (#344496)', async () => {
			const serverName = 'io.github.netdata/mcp-server';
			const entry: ICustomizationMarketplaceResource = {
				...galleryEntry,
				identifier: `default:${serverName}`,
				displayName: 'Netdata',
				installation: { kind: 'mcpGallery', name: serverName, registry: 'default', registryUrl: 'https://api.mcp.github.com' },
			};
			const fixture = createHarness(async request => ({
				items: request.sourceIds?.includes(entry.sourceId) ? [entry] : [],
			}), serverName);

			await fixture.show('https://api.mcp.github.com');

			assert.deepStrictEqual({
				opened: fixture.opened,
				queries: fixture.requests.map(request => request.query),
				searches: fixture.searches,
				messages: fixture.messages,
			}, {
				opened: [entry],
				queries: [serverName, serverName],
				searches: [],
				messages: [],
			});
		});

		test('prefers the exact GitHub feed identity, without installing or connecting', async () => {
			const fixture = createHarness(async () => ({ items: [githubEntry] }));
			await fixture.show(undefined, true);
			assert.deepStrictEqual({
				opened: fixture.opened,
				sources: fixture.requests.map(request => request.sourceIds),
				preserveFocus: fixture.preserveFocusValues,
				messages: fixture.messages,
			}, { opened: [githubEntry], sources: [['agentFinder']], preserveFocus: [true], messages: [] });
		});

		test('matches a GitHub card URL, not a similar display name', async () => {
			const card = {
				...githubEntry,
				identifier: 'opaque',
				installation: { kind: 'providerCatalog' as const, resourceKind: 'mcp' as const, selectionId: 'selection', itemUrl: 'https://api.mcp.github.com/oss/v0.1/servers/com.figma.mcp%2Fmcp/versions/latest' },
			};
			const fixture = createHarness(async () => ({
				items: [{ ...githubEntry, identifier: 'another-server' }, card],
			}));
			await fixture.show();
			assert.deepStrictEqual({ opened: fixture.opened, pages: fixture.requests.length }, { opened: [card], pages: 1 });
		});

		test('falls back to the gallery without paging through unrelated GitHub search results', async () => {
			const fixture = createHarness(async request => request.sourceIds?.[0] === 'agentFinder'
				? { items: [{ ...githubEntry, identifier: 'unrelated-server' }], nextCursor: { token: 'more-unrelated-results' } }
				: { items: [galleryEntry] });
			await fixture.show();
			assert.deepStrictEqual({
				opened: fixture.opened,
				requests: fixture.requests.map(request => ({ sourceIds: request.sourceIds, cursor: request.cursor })),
				messages: fixture.messages,
			}, {
				opened: [galleryEntry],
				requests: [{ sourceIds: ['agentFinder'], cursor: undefined }, { sourceIds: ['mcpGallery'], cursor: undefined }],
				messages: [],
			});
		});

		test('still follows gallery pages for the exact registry identity', async () => {
			const fixture = createHarness(async request => request.sourceIds?.[0] === 'agentFinder'
				? { items: [] }
				: request.cursor ? { items: [galleryEntry] } : { items: [], nextCursor: { token: 'next' } });
			await fixture.show();
			assert.deepStrictEqual({ opened: fixture.opened, pages: fixture.requests.length }, { opened: [galleryEntry], pages: 3 });
		});

		test('a cancelled GitHub query does not abandon the gallery fallback for current navigation', async () => {
			const fixture = createHarness(async request => {
				if (request.sourceIds?.[0] === 'agentFinder') {
					throw new CancellationError();
				}
				return { items: [galleryEntry] };
			});
			await fixture.show();
			assert.deepStrictEqual({ opened: fixture.opened, messages: fixture.messages, pages: fixture.requests.length }, {
				opened: [galleryEntry], messages: [], pages: 2,
			});
		});

		test('does not substitute a public server for a custom registry entry', async () => {
			const custom = { ...galleryEntry, installation: { kind: 'mcpGallery' as const, name, registry: 'custom' as const, registryUrl: 'https://custom.test/' } };
			const fixture = createHarness(async () => ({ items: [galleryEntry, custom] }));
			await fixture.show('https://custom.test');
			assert.deepStrictEqual({ opened: fixture.opened, sources: fixture.requests.map(request => request.sourceIds) },
				{ opened: [custom], sources: [['mcpGallery']] });
		});

		test('reports a failed feed and falls back to the gallery', async () => {
			const fixture = createHarness(async request => {
				if (request.sourceIds?.[0] === 'agentFinder') {
					throw new Error('Feed unavailable');
				}
				return { items: [galleryEntry] };
			});
			await fixture.show();
			assert.deepStrictEqual({ opened: fixture.opened, warnings: fixture.messages.length },
				{ opened: [galleryEntry], warnings: 1 });
		});

		test('does not display a source disabled during lookup', async () => {
			const pending = new DeferredPromise<ICustomizationMarketplacePage>();
			const fixture = createHarness(() => pending.p);
			const opening = fixture.show();
			await fixture.harness.configurationService.setUserConfiguration(CustomizationMarketplaceConfiguration.MarketplaceEnabled, false);
			await pending.complete({ items: [githubEntry] });
			await opening;
			assert.deepStrictEqual({ opened: fixture.opened, messages: fixture.messages.length }, { opened: [], messages: 1 });
		});

		test('keeps unavailable links in Browse with an explanation', async () => {
			const fixture = createHarness(async () => ({ items: [] }));
			await fixture.show();
			assert.deepStrictEqual({ opened: fixture.opened, searches: fixture.searches, messages: fixture.messages.length },
				{ opened: [], searches: [`@type:mcp ${name}`], messages: 1 });
		});

		test('does not query disabled marketplace sources', async () => {
			const fixture = createHarness(async () => ({ items: [githubEntry] }));
			await fixture.harness.configurationService.setUserConfiguration(CustomizationMarketplaceConfiguration.MarketplaceEnabled, false);
			await fixture.show();
			assert.deepStrictEqual({ opened: fixture.opened, requests: fixture.requests, messages: fixture.messages.length },
				{ opened: [], requests: [], messages: 1 });
		});

		test('does not replace a query or source navigation that happened while resolving a link', async () => {
			const pending = new DeferredPromise<ICustomizationMarketplacePage>();
			const fixture = createHarness(() => pending.p);
			const opening = fixture.show();
			fixture.harness.contentNavigationGeneration++;
			await pending.complete({ items: [githubEntry] });
			await opening;
			assert.deepStrictEqual({ opened: fixture.opened, searches: fixture.searches, messages: fixture.messages },
				{ opened: [], searches: [], messages: [] });
		});
	});

	test('rejects superseded connector detail navigation', () => {
		const requestInput = {};
		assert.deepStrictEqual([
			isCurrentConnectorDetailNavigation(2, 2, requestInput, requestInput),
			isCurrentConnectorDetailNavigation(1, 2, requestInput, requestInput),
			isCurrentConnectorDetailNavigation(2, 2, requestInput, {}),
			isCurrentConnectorDetailNavigation(2, 2, undefined, undefined),
		], [true, false, false, false]);
	});

	test('opens an MCP skill bundle after Skills loads and ignores superseded navigation', async () => {
		const calls: string[] = [];
		const sectionLoad = new DeferredPromise<void>();
		const sessionResource = observableValue('session', URI.parse('test:///session'));
		const editor = {
			contentNavigationGeneration: 0,
			selectedSection: AICustomizationManagementSection.McpServers as AICustomizationManagementSection,
			listWidgetSectionLoad: sectionLoad.p,
			harnessService: { activeSessionResource: sessionResource },
			selectSectionById: (section: AICustomizationManagementSection) => {
				calls.push(`section:${section}`);
				editor.selectedSection = section;
				return true;
			},
			listWidget: { showSkillBundle: (id: string) => calls.push(`bundle:${id}`) },
		};
		const showMcpServerSkills = AICustomizationManagementEditor.prototype.showMcpServerSkills as (
			this: typeof editor, bundleId: string,
		) => Promise<void>;
		const opening = showMcpServerSkills.call(editor, 'opaque/server');
		const beforeLoaded = [...calls];
		await sectionLoad.complete();
		await opening;
		const superseded = showMcpServerSkills.call(editor, 'old-server');
		editor.contentNavigationGeneration++;
		await superseded;
		const switchedSession = showMcpServerSkills.call(editor, 'other-session-server');
		sessionResource.set(URI.parse('test:///other-session'), undefined);
		await switchedSession;
		assert.deepStrictEqual({ beforeLoaded, calls }, {
			beforeLoaded: [`section:${AICustomizationManagementSection.Skills}`],
			calls: [`section:${AICustomizationManagementSection.Skills}`, 'bundle:opaque/server', `section:${AICustomizationManagementSection.Skills}`, `section:${AICustomizationManagementSection.Skills}`],
		});
	});

	test('routes installed discovery items to their focused list rows', async () => {
		const skillUri = URI.file('/skills/security/SKILL.md');
		const pluginUri = URI.file('/plugins/security');
		const calls: string[] = [];
		const sectionLoad = new DeferredPromise<void>();
		const editor = {
			listWidgetSectionLoad: Promise.resolve(),
			selectSection: (section: AICustomizationManagementSection) => {
				calls.push(`section:${section}`);
				editor.listWidgetSectionLoad = section === AICustomizationManagementSection.Skills ? sectionLoad.p : Promise.resolve();
			},
			isPromptsSection: (section: AICustomizationManagementSection) => section === AICustomizationManagementSection.Skills,
			revealCustomizationByUri: async (uri: URI) => { calls.push(`prompt:${uri.path}`); },
			pluginListWidget: {
				revealAndSelectItemByUri: async (uri: URI) => {
					calls.push(`plugin:${uri.path}`);
					return true;
				},
			},
			mcpListWidget: {
				revealAndSelectServer: (serverId: string | undefined, name: string, connectorName?: string) => {
					calls.push(`mcp:${serverId}:${name}:${connectorName}`);
					return true;
				},
			},
		};
		const revealInstalledCustomization = Reflect.get(AICustomizationManagementEditor.prototype, 'revealInstalledCustomization') as (
			this: typeof editor,
			target: IInstalledCustomizationTarget,
		) => Promise<void>;

		const skillNavigation = revealInstalledCustomization.call(editor, { section: AICustomizationManagementSection.Skills, name: 'Security skill', uri: skillUri });
		await timeout(0);
		const beforeSectionLoaded = [...calls];
		sectionLoad.complete();
		await skillNavigation;
		await revealInstalledCustomization.call(editor, { section: AICustomizationManagementSection.Plugins, name: 'Security plugin', uri: pluginUri });
		await revealInstalledCustomization.call(editor, { section: AICustomizationManagementSection.McpServers, name: 'Security server', mcpServerId: 'security-server' });
		await revealInstalledCustomization.call(editor, { section: AICustomizationManagementSection.McpServers, name: 'Mail', mcpConnectorName: 'mail' });

		assert.deepStrictEqual({
			beforeSectionLoaded,
			calls,
		}, {
			beforeSectionLoaded: [`section:${AICustomizationManagementSection.Skills}`],
			calls: [
				`section:${AICustomizationManagementSection.Skills}`,
				'prompt:/skills/security/SKILL.md',
				`section:${AICustomizationManagementSection.Plugins}`,
				'plugin:/plugins/security',
				`section:${AICustomizationManagementSection.McpServers}`,
				'mcp:security-server:Security server:undefined',
				`section:${AICustomizationManagementSection.McpServers}`,
				'mcp:undefined:Mail:mail',
			],
		});
	});

	for (const section of [AICustomizationManagementSection.Skills, AICustomizationManagementSection.Plugins]) {
		test(`retries URI reveal in ${section} until the item is available`, () => runWithFakedTimers({ useFakeTimers: true }, async () => {
			const uri = URI.file('/customizations/example');
			const attempts: URI[][] = [];
			let searchCleared = false;
			const editor = {
				selectedSection: section,
				isPromptsSection: (candidate: AICustomizationManagementSection) => candidate === AICustomizationManagementSection.Skills,
				listWidget: {
					revealAndSelectFirstItemByUri: (uris: URI[]) => {
						attempts.push(uris);
						return attempts.length === 2;
					},
					clearSearch: () => { searchCleared = true; },
				},
				pluginListWidget: {
					revealAndSelectItemByUri: async (uri: URI) => {
						attempts.push([uri]);
						return attempts.length === 2;
					},
				},
			};
			const revealCustomizationByUri = Reflect.get(AICustomizationManagementEditor.prototype, 'revealCustomizationByUri') as (
				this: typeof editor, uri: URI,
			) => Promise<void>;

			await revealCustomizationByUri.call(editor, uri);

			assert.deepStrictEqual({ attempts, searchCleared }, {
				attempts: [[uri], [uri]],
				searchCleared: section === AICustomizationManagementSection.Skills,
			});
		}));
	}

	for (const section of [
		AICustomizationManagementSection.Agents,
		AICustomizationManagementSection.Skills,
		AICustomizationManagementSection.Instructions,
		AICustomizationManagementSection.Prompts,
		AICustomizationManagementSection.Plugins,
		AICustomizationManagementSection.McpServers,
	]) {
		test(`Discover creation reuses ${section} page actions`, async () => {
			const calls: string[] = [];
			const actions = ['Generate with AI', 'New (Workspace)', 'New (User)'].map(label => ({
				label,
				enabled: true,
				run: () => { calls.push(label); },
			}));
			const editor = {
				selectedSection: undefined as AICustomizationManagementSection | undefined,
				configurationService: { getValue: () => undefined },
				listWidgetSectionLoad: Promise.resolve(),
				selectSection: (value: AICustomizationManagementSection) => {
					editor.selectedSection = value;
					calls.push(`section:${value}`);
				},
				listWidget: { getCreateActions: () => { calls.push('promptActions'); return actions; } },
				pluginListWidget: { getAddActions: () => { calls.push('pluginActions'); return actions; } },
				mcpListWidget: { addServer: async () => { calls.push('addServer'); } },
				quickInputService: {
					pick: async (items: { label: string; action: typeof actions[number] }[]) => {
						calls.push(`pick:${items.map(item => item.label).join(',')}`);
						return items[1];
					},
				},
			};
			const createCustomization = Reflect.get(AICustomizationManagementEditor.prototype, 'createCustomization') as (
				this: typeof editor, section: AICustomizationManagementSection,
			) => Promise<void>;

			await createCustomization.call(editor, section);

			assert.deepStrictEqual(calls, section === AICustomizationManagementSection.McpServers
				? [`section:${section}`, 'addServer']
				: [`section:${section}`, section === AICustomizationManagementSection.Plugins ? 'pluginActions' : 'promptActions', 'pick:Generate with AI,New (Workspace),New (User)', 'New (Workspace)']);
		});
	}

	for (const outcome of ['single', 'cancel', 'disabled', 'superseded', 'failed'] as const) {
		test(`Discover creation handles ${outcome} actions`, async () => {
			const calls: string[] = [];
			const section = AICustomizationManagementSection.Plugins;
			const action = {
				label: 'Install from Source',
				enabled: outcome !== 'disabled',
				run: async () => {
					calls.push('install');
					if (outcome === 'failed') {
						throw new Error('Install failed');
					}
				},
			};
			const editor = {
				selectedSection: section as AICustomizationManagementSection,
				configurationService: { getValue: () => undefined },
				listWidgetSectionLoad: Promise.resolve(),
				selectSection() { },
				pluginListWidget: { getAddActions: () => outcome === 'single' || outcome === 'failed' ? [action] : [action, action] },
				quickInputService: {
					pick: async (items: { disabled: boolean; action: typeof action }[]) => {
						calls.push(`pick:${items[0].disabled}`);
						if (outcome === 'superseded') {
							editor.selectedSection = AICustomizationManagementSection.Skills;
						}
						return outcome === 'cancel' ? undefined : items[0];
					},
				},
			};
			const createCustomization = Reflect.get(AICustomizationManagementEditor.prototype, 'createCustomization') as (
				this: typeof editor, section: AICustomizationManagementSection,
			) => Promise<void>;

			if (outcome === 'failed') {
				await assert.rejects(createCustomization.call(editor, section), /Install failed/);
			} else {
				await createCustomization.call(editor, section);
			}

			assert.deepStrictEqual(calls, outcome === 'single' || outcome === 'failed' ? ['install'] : [`pick:${outcome === 'disabled'}`]);
		});
	}

	for (const [section, value] of [
		[AICustomizationManagementSection.Plugins, false],
		[AICustomizationManagementSection.McpServers, 'none'],
	] as const) {
		test(`Discover creation shows the ${section} disabled explanation without starting creation`, async () => {
			const calls: AICustomizationManagementSection[] = [];
			const editor = {
				selectSection: (section: AICustomizationManagementSection) => calls.push(section),
				configurationService: { getValue: () => value },
			};
			const createCustomization = Reflect.get(AICustomizationManagementEditor.prototype, 'createCustomization') as (
				this: typeof editor, section: AICustomizationManagementSection,
			) => Promise<void>;

			await createCustomization.call(editor, section);

			assert.deepStrictEqual(calls, [section]);
		});
	}

	test('marks an MCP detail migratable from the authoritative candidate', () => {
		const editor = createTestEditor();
		const sourceUri = URI.file('/workspace/.vscode/mcp.json');
		const states: boolean[] = [];
		const listCandidates: (readonly IMcpServerCustomizationMigrationCandidate[])[] = [];
		editor.viewMode = 'mcpDetail';
		editor.mcpDetailInput = {
			id: 'server-row',
			name: 'server',
			label: 'Server',
			installState: McpServerInstallState.Installed,
			compatibilityId: 'server-id',
			source: { uri: sourceUri },
		};
		editor.embeddedMcpDetail = { setMigratable: migratable => states.push(migratable), setManualReviewReason: () => { } };
		editor.mcpListWidget = { setMcpServerMigrationCandidates: candidates => listCandidates.push(candidates) };
		const candidate: IMcpServerCustomizationMigrationCandidate = {
			type: CustomizationMigrationType.McpServers,
			storage: PromptsStorage.local,
			id: 'server-id',
			name: 'server',
			sourceUri,
			targetUri: URI.file('/workspace/.mcp.json'),
			projectedConfiguration: { type: McpServerType.LOCAL, command: 'server' },
		};
		editor.setCustomizationsToMigrate(new Map([[CustomizationMigrationCategoryId.McpServers, [candidate]]]), new Map());
		editor.mcpDetailInput = { ...editor.mcpDetailInput, source: { uri: URI.file('/other/.vscode/mcp.json') } };
		editor.refreshMcpDetailMigrationState();
		editor.editorPreviewDisposables.dispose();

		assert.deepStrictEqual({ states, listCandidates }, {
			states: [true, false],
			listCandidates: [[candidate]],
		});
	});

	test('shows the planner exclusion reason in an open MCP detail', () => {
		const editor = createTestEditor();
		const sourceUri = URI.file('/workspace/.vscode/mcp.json');
		const reasons: (string | undefined)[] = [];
		editor.viewMode = 'mcpDetail';
		editor.mcpDetailInput = {
			id: 'server-row',
			name: 'server',
			label: 'Server',
			installState: McpServerInstallState.Installed,
			compatibilityId: 'server-id',
			source: { uri: sourceUri },
		};
		editor.embeddedMcpDetail = { setMigratable: () => { }, setManualReviewReason: reason => reasons.push(reason) };
		editor.mcpListWidget = { setMcpServerMigrationCandidates: () => { } };
		const exclusion: IMcpServerCustomizationMigrationExclusion = {
			storage: PromptsStorage.local,
			id: 'server-id',
			name: 'server',
			sourceUri,
			targetUri: URI.file('/workspace/.mcp.json'),
			reason: McpServerCustomizationMigrationFailureReason.OAuthClientSecret,
			details: ['Client secret is stored in VS Code.'],
		};
		editor.setCustomizationsToMigrate(new Map(), new Map(), [exclusion]);
		editor.setCustomizationsToMigrate(new Map(), new Map(), [{ ...exclusion, details: [] }]);
		editor.setCustomizationsToMigrate(new Map(), new Map(), [{ ...exclusion, sourceUri: URI.file('/other/.vscode/mcp.json') }]);
		editor.editorPreviewDisposables.dispose();

		assert.deepStrictEqual(reasons, [
			'Client secret is stored in VS Code.',
			'This server cannot be migrated automatically. Update it by hand in its configuration file.',
			undefined,
		]);
	});

	type TestQuickPickItem = {
		label: string;
		description?: string;
		picked?: boolean;
		folder?: ICustomizationSourceFolder;
		destination?: ICustomizationMigrationDashboardDestination;
		chooseAnother?: boolean;
	};

	type TestQuickPickResult = Omit<TestQuickPickItem, 'label'> & { label?: string };

	type TestableEditor = {
		currentEditingPromptType: PromptsType | undefined;
		currentEditingSource: string | undefined;
		currentEditingReadOnly: boolean;
		customizationsByMigrationCategory: Map<CustomizationMigrationCategoryId, readonly CustomizationMigrationCandidate[]>;
		guidanceMigrations: readonly GuidanceCustomizationMigration[];
		pluginMarketplaceMigrationDiscoveryError: Error | undefined;
		mcpServerMigrationExclusions: readonly IMcpServerCustomizationMigrationExclusion[];
		customizationMigrationTargetFoldersByType: Map<PromptsType, readonly ICustomizationSourceFolder[]>;
		customizationMigrationInProgress: boolean;
		customizationMigrationWritesInProgress: boolean;
		activeCustomizationMigration: { readonly categoryId: CustomizationMigrationCategoryId; readonly storage: PromptsStorage } | undefined;
		customizationMigrationLoading: boolean;
		customizationMigrationLoadError: string | undefined;
		customizationMigrationResultsSettled: boolean;
		customizationMigrationRefreshSequence: number;
		customizationMigrationRefreshDelayer: Delayer<void>;
		customizationMigrationRequest: DisposableStore;
		selectedCustomizationMigrationTargets: Map<string, ICustomizationSourceFolder>;
		explicitlySelectedCustomizationMigrationTargets: Set<string>;
		selectedCustomizationMigrationItems: ResourceMap<Set<PromptsStorage>>;
		selectedMcpServerMigrationItems: Set<string>;
		knownMcpServerMigrationItems: Set<string>;
		selectedPluginMarketplaceMigrationItems: Set<string>;
		knownPluginMarketplaceMigrationItems: Set<string>;
		recentlyMigratedCustomizationItems: Set<string>;
		agentMigrationRecoveries: readonly { readonly manifestResource: URI; readonly manifest: ICustomizationMigrationRecoveryManifest }[];
		migrationShortcutContainer: HTMLElement | undefined;
		migrationShortcutButton: HTMLButtonElement | undefined;
		migrationShortcutCount: HTMLElement | undefined;
		migrationDashboard: { element: HTMLElement; getGuidanceDetailAccessibilityContent(): string | undefined } | undefined;
		layoutSidebar(width: number, height: number): void;
		updateSidebarMigrationShortcut(): void;
		startCustomizationMigration(categoryId?: CustomizationMigrationCategoryId, migrationFlowId?: string): Promise<void>;
		startCustomizationMigrationWithAgent(): Promise<void>;
		showCustomizationMigrationDashboard(): void;
		getMigrationAccessibilityContent(): string | undefined;
		storageService: IStorageService;
		workspaceService: {
			activeProjectRoot: ISettableObservable<URI | undefined>;
			activeProjectLabel: ISettableObservable<string>;
			isSessionsWindow: boolean;
			managementSections: readonly AICustomizationManagementSection[];
			commitFiles?(projectRoot: URI, fileUris: URI[]): Promise<boolean>;
		};
		workingCopyService: { getAll(resource: URI): readonly { isDirty(): boolean; save(options?: { reason?: SaveReason }): Promise<boolean> }[] | undefined };
		currentEditingProjectRoot: URI | undefined;
		customizationCommitSequencer: Sequencer;
		_editorHasUncommittedSave: boolean;
		saveCurrentCustomization(): Promise<boolean>;
		commandService: { executeCommand(commandId: string, ...args: readonly unknown[]): Promise<unknown> };
		chatWidgetService: {
			getWidgetBySessionResource(resource: URI): { setInput(value: string): void; focusInput(): void } | undefined;
		};
		chatService: {
			getSession(resource: URI): { readonly hasActiveRequest: { get(): boolean } } | undefined;
		};
		viewsService: { openView(viewId: string, focus?: boolean): Promise<{ prefillInput?(text: string): void; sendQuery?(text: string): void } | undefined> };
		editorDisplayMode: 'preview' | 'raw';
		currentCustomizationDetail: boolean;
		currentEditingUri: URI | undefined;
		editorModeButton: HTMLButtonElement | undefined;
		editorPreviewContainer: HTMLElement | undefined;
		embeddedEditorContainer: HTMLElement | undefined;
		editorItemDescriptionElement: HTMLElement;
		editorPreviewIssuesContainer: HTMLElement | undefined;
		editorPreviewFrontMatterSection: HTMLElement | undefined;
		editorPreviewFrontMatterTitle: HTMLElement | undefined;
		editorPreviewFrontMatterContainer: HTMLElement | undefined;
		editorPreviewBodySection: HTMLElement | undefined;
		editorPreviewBodyTitle: HTMLElement | undefined;
		editorPreviewBodyContainer: HTMLElement | undefined;
		editorMigrationDetailWarning: HTMLElement | undefined;
		currentMigrationDetail: { readonly item: ICustomizationMigrationDashboardItem; readonly storage: PromptsStorage } | undefined;
		updateMigrationDetailWarning(): void;
		markdownRendererService: { render(markdown: { value: string }): { element: HTMLElement; dispose(): void } };
		editorPreviewDisposables: DisposableStore;
		editorPreviewRenderScheduler: { cancel(): void; schedule(): void };
		viewMode: 'list' | 'migration' | 'editor' | 'marketplaceDetail' | 'mcpDetail' | 'connectorDetail' | 'pluginDetail';
		mcpInstallPage: MutableDisposable<never>;
		mcpInstallPresenter: MutableDisposable<never>;
		installationConfigurationService: ICustomizationInstallationConfigurationService;
		mcpDetailInput: IMcpServerDetailInput | undefined;
		embeddedMcpDetail: { setMigratable(migratable: boolean): void; setManualReviewReason(reason: string | undefined): void } | undefined;
		mcpListWidget: { setMcpServerMigrationCandidates(candidates: readonly IMcpServerCustomizationMigrationCandidate[]): void } | undefined;
		refreshMcpDetailMigrationState(): void;
		dimension: undefined;
		hoverService: IHoverService;
		instantiationService: IInstantiationService;
		configurationService: IConfigurationService;
		telemetryService: ITelemetryService;
		editorDisposables: DisposableStore;
		harnessService: {
			activeSessionResource: ISettableObservable<URI>;
			activeHarness: ISettableObservable<string>;
			availableHarnesses: ISettableObservable<readonly IHarnessDescriptor[]>;
			getActiveDescriptor: ICustomizationHarnessService['getActiveDescriptor'];
			findHarnessById: ICustomizationHarnessService['findHarnessById'];
		};
		migrationFlowId: string | undefined;
		labelService: { getUriLabel(uri: URI, options?: { relative?: boolean }): string };
		editorService: Pick<IEditorService, 'openEditor'>;
		pluginListWidget: {
			getInstalledPluginDetailInput(contentUri: URI): IHarnessPluginDetailInput | undefined;
			resolveInstalledPluginDetailInput?(input: IHarnessPluginDetailInput): IHarnessPluginDetailInput | undefined;
		} | undefined;
		mcpWorkbenchService: Pick<IMcpWorkbenchService, 'local'>;
		customizationMigrationService: Pick<ICustomizationMigrationService, 'migrateMcpServers' | 'migratePluginMarketplaces'> & {
			computeMigration?(session: URI, type: CustomizationMigrationType, token?: CancellationToken): Promise<CustomizationMigration>;
		};
		customizationMigrationTelemetryService: ICustomizationMigrationTelemetryService;
		dialogService: Pick<IDialogService, 'confirm'>;
		quickInputService: {
			pick(items: readonly TestQuickPickItem[], options?: { activeItem?: TestQuickPickItem }): Promise<TestQuickPickResult | readonly TestQuickPickItem[] | undefined>;
		};
		notificationService: {
			error(message: string): void;
			info(message: string): void;
			warn(message: string): void;
			prompt?(severity: Severity, message: string, choices: readonly { label: string; run(): void | Promise<void> }[]): void;
		};
		progressService: IProgressService;
		fileService: IFileService;
		environmentService: { workspaceStorageHome: URI };
		workspaceContextService: { getWorkspace(): { id: string } };
		fileDialogService: { showOpenDialog(): Promise<URI[]> };
		showEmbeddedEditor(uri: URI, displayName: string, promptType: PromptsType, source: AICustomizationSource, isWorkspaceFile?: boolean, isReadOnly?: boolean, migrationDetail?: { readonly item: ICustomizationMigrationDashboardItem; readonly storage: PromptsStorage }): Promise<void>;
		getActiveHarnessLabel(): string;
		welcomePage: { setMigrationCategories(categories: readonly unknown[]): void } | undefined;
		selectedSection: AICustomizationManagementSection | undefined;
		contributedSectionContainers: Map<AICustomizationManagementSection, HTMLElement>;
		contributedSectionWidgets: Map<AICustomizationManagementSection, IAICustomizationManagementSectionWidget>;
		contributedSectionWidgetDisposables: Map<AICustomizationManagementSection, DisposableStore>;
		getActiveSectionWidget(): IAICustomizationManagementSectionWidget | undefined;
		initializeContributedSectionWidgets(): void;
		selectSection(section: AICustomizationManagementSection): void;
		setInput: AICustomizationManagementEditor['setInput'];
		clearInput(): void;
		focus(): void;
		isVisible(): boolean;
		getEditorModeButtonLabel(): string;
		getEditorModeButtonTooltip(): string;
		updateEditorDisplayMode(): void;
		openCurrentCustomizationFile(): Promise<void>;
		renderEditorPreview(parsedPromptFile: ReturnType<PromptFileParser['parse']>, promptType: PromptsType): void;
		handleEditorActionButton(): Promise<void>;
		openCustomizationItem(item: IAICustomizationListItem, origin?: {
			readonly kind: 'pluginDetail';
			readonly item: PluginDetailInput;
			readonly origin: { readonly kind: 'section'; readonly section: AICustomizationManagementSection };
		}): Promise<void>;
		showCustomizationDetail(
			uri: URI,
			displayName: string,
			promptType: PromptsType,
			source: AICustomizationSource,
			isWorkspaceFile: boolean,
			isReadOnly: boolean,
			origin: {
				readonly kind: 'pluginDetail';
				readonly item: PluginDetailInput;
				readonly origin: { readonly kind: 'section'; readonly section: AICustomizationManagementSection };
			},
		): Promise<void>;
		showEmbeddedPluginDetail(item: PluginDetailInput): Promise<void>;
		goBackToList(): void;
		onDidChangeSidebarSelection(e: IListEvent<{ readonly id: AICustomizationManagementSection }>): void;
		showDiscover(searchQuery?: string): void;
		showWelcomePage(options?: { resetFilters?: boolean; preserveFocus?: boolean }): void;
		renderPreviewAttribute(attribute: IHeaderAttribute, promptType: PromptsType, target: Target): void;
		onStructuredPreviewSettingChanged(): void;
		refreshCustomizationMigrationUi(): void;
		refreshCustomizationMigrationInfoFromPromptChange(): void;
		refreshCustomizationMigrationInfoFromMcpChange(): void;
		refreshCustomizationMigrationInfo(): Promise<void>;
		restoreDetailOrigin(origin: { readonly kind: 'section'; readonly section: AICustomizationManagementSection } | {
			readonly kind: 'pluginDetail';
			readonly item: PluginDetailInput;
			readonly origin: { readonly kind: 'section'; readonly section: AICustomizationManagementSection };
		}, preserveFocus?: boolean): Promise<void>;
		refreshAgentMigrationRecoveries(): Promise<void>;
		cancelCustomizationMigrationRefresh(): void;
		registerCustomizationMigrationSessionRefresh(): void;
		registerCustomizationMigrationSecretRefresh(): void;
		secretStorageService: { readonly onDidChangeSecret: Event<string> };
		renderCustomizationMigrationDashboardState(): void;
		showEmbeddedMcpDetail(server: IMcpServerDetailInput, origin?: { readonly kind: 'migration' }, migrationDetail?: { readonly item: ICustomizationMigrationDashboardItem; readonly storage: PromptsStorage }): Promise<void>;
		openMigrationCustomization(item: ICustomizationMigrationDashboardItem, storage: PromptsStorage): Promise<void>;
		getConfiguredLocationSettingsToClear(category: ICustomizationMigrationCategory, customizations: readonly MigratableConfiguration[]): readonly string[];
		clearConfiguredLocationSettings(settingIds: readonly string[]): Promise<void>;
		migrateSelectedCustomizations(category: ICustomizationMigrationCategory, customizations: readonly CustomizationMigrationCandidate[]): Promise<void>;
		runCustomizationMigration(customizations: readonly MigratableConfiguration[]): Promise<IMigratedCustomizationsWithFailureReasonsResult>;
		setCustomizationsToMigrate(candidates: Map<CustomizationMigrationCategoryId, readonly CustomizationMigrationCandidate[]>, targetFoldersByType: Map<PromptsType, readonly ICustomizationSourceFolder[]>, mcpServerMigrationExclusions?: readonly IMcpServerCustomizationMigrationExclusion[], pluginMarketplaceMigrationDiscoveryError?: Error): void;
		isCustomizationSelectedForMigration(customization: CustomizationMigrationCandidate): boolean;
		setCustomizationSelectedForMigration(customization: CustomizationMigrationCandidate, selected: boolean): void;
		resolveCustomizationMigrationTargetFolders(
			customizations: readonly MigratableConfiguration[],
			availableSourceFolders: ReadonlyMap<PromptsType, readonly ICustomizationSourceFolder[]>,
			sessionResource: URI,
		): Promise<ReadonlyMap<PromptsType, ReadonlyMap<PromptsStorage, ICustomizationSourceFolder>> | undefined>;
		getEffectiveCustomizationMigrationTargetFolder(
			customization: MigratableConfiguration,
			targetFolders: ReadonlyMap<PromptsType, ReadonlyMap<PromptsStorage, ICustomizationSourceFolder>>,
		): ICustomizationSourceFolder | undefined;
		getCustomizationMigrationDashboardDestinations(customizations: readonly MigratableConfiguration[]): readonly ICustomizationMigrationDashboardDestination[];
		getMigrationCandidates(category: ICustomizationMigrationCategory, storage?: PromptsStorage): readonly CustomizationMigrationCandidate[];
		getCustomizationMigrationDashboardOverview(): ICustomizationMigrationDashboardOverview;
		ignoreMigrationCategory(id: CustomizationMigrationCategoryId, storage: PromptsStorage): Promise<void>;
		restoreIgnoredMigrationCategories(): Promise<void>;
		isMigrationCategoryIgnored(id: CustomizationMigrationCategoryId, storage: PromptsStorage): boolean;
		configureCustomizationMigrationLocations(id: CustomizationMigrationCategoryId, storage: PromptsStorage): Promise<void>;
		chooseCustomizationMigrationDestination(destination: ICustomizationMigrationDashboardDestination): Promise<void>;
		updateContentVisibility(): void;
		selectSectionById(section: AICustomizationManagementSection, options?: { showMarketplace?: boolean; marketplaceSourceId?: string; preserveFocus?: boolean }): void;
		rebuildVisibleSections(): void;
		sectionBadges: Map<AICustomizationManagementSection, string>;
		registerSectionBadges(): void;
		updateContributedSectionEnablement(): void;
		setVisible(visible: boolean): void;
		editorGroupsService: {
			activeModalEditorPart: {
				groups: readonly { id: number }[];
				close(): Promise<boolean>;
			} | undefined;
		};
		group: { id: number };
		closeCustomizationEditor(): Promise<boolean>;
		runMarketplacePrompt(prompt: string): Promise<void>;
		createCanvas(): Promise<void>;
	};

	type MutableConfigurationInspection = {
		-readonly [Key in keyof IConfigurationValue<unknown>]?: IConfigurationValue<unknown>[Key];
	};

	function createConfigurationServiceStub(values: Record<string, unknown> = {}): IConfigurationService & {
		setValue(key: string, value: unknown): void;
		inspectValues: MutableConfigurationInspection;
	} {
		// Default to enabling the structured preview so existing assertions exercise the preview path.
		const merged: Record<string, unknown> = {
			[ChatConfiguration.ChatCustomizationsStructuredPreviewEnabled]: true,
			[CustomizationMarketplaceConfiguration.MarketplaceEnabled]: true,
			[CustomizationMarketplaceConfiguration.AgentFinderPublicFeedEnabled]: true,
			...values,
		};
		const inspectValues: MutableConfigurationInspection = {};
		return {
			getValue: (key: string) => merged[key],
			setValue: (key: string, value: unknown) => { merged[key] = value; },
			inspect: <T>(key: string) => ({
				key,
				value: merged[key],
				defaultValue: undefined,
				policyValue: undefined,
				...inspectValues,
			}) as IConfigurationValue<Readonly<T>>,
			inspectValues,
			updateValue: async (key: string, value: unknown) => { merged[key] = value; },
			onDidChangeConfiguration: Event.None,
		} as unknown as IConfigurationService & {
			setValue(key: string, value: unknown): void;
			inspectValues: MutableConfigurationInspection;
		};
	}

	function createTestEditor(hoverService?: IHoverService, configurationService?: IConfigurationService): TestableEditor {
		const editor = Object.create(AICustomizationManagementEditor.prototype) as unknown as TestableEditor;
		editor.currentEditingPromptType = undefined;
		editor.currentEditingSource = undefined;
		editor.currentEditingReadOnly = false;
		editor.customizationsByMigrationCategory = new Map();
		editor.guidanceMigrations = [];
		editor.pluginMarketplaceMigrationDiscoveryError = undefined;
		editor.mcpServerMigrationExclusions = [];
		editor.customizationMigrationTargetFoldersByType = new Map();
		editor.customizationMigrationInProgress = false;
		editor.customizationMigrationWritesInProgress = false;
		editor.activeCustomizationMigration = undefined;
		editor.customizationMigrationLoading = false;
		editor.customizationMigrationResultsSettled = false;
		editor.selectedCustomizationMigrationTargets = new Map();
		editor.explicitlySelectedCustomizationMigrationTargets = new Set();
		editor.selectedCustomizationMigrationItems = new ResourceMap();
		editor.selectedMcpServerMigrationItems = new Set();
		editor.knownMcpServerMigrationItems = new Set();
		editor.selectedPluginMarketplaceMigrationItems = new Set();
		editor.knownPluginMarketplaceMigrationItems = new Set();
		editor.recentlyMigratedCustomizationItems = new Set();
		editor.agentMigrationRecoveries = [];
		editor.migrationFlowId = undefined;
		editor.migrationDashboard = undefined;
		editor.editorDisplayMode = 'preview';
		editor.currentCustomizationDetail = false;
		editor.currentEditingUri = undefined;
		editor.editorModeButton = document.createElement('button');
		editor.editorPreviewContainer = document.createElement('div');
		editor.embeddedEditorContainer = document.createElement('div');
		editor.editorItemDescriptionElement = document.createElement('div');
		editor.editorPreviewIssuesContainer = document.createElement('div');
		editor.editorPreviewFrontMatterSection = document.createElement('section');
		editor.editorPreviewFrontMatterTitle = document.createElement('h2');
		editor.editorPreviewFrontMatterContainer = document.createElement('div');
		editor.editorPreviewFrontMatterSection.append(editor.editorPreviewFrontMatterTitle, editor.editorPreviewFrontMatterContainer);
		editor.editorPreviewBodySection = document.createElement('section');
		editor.editorPreviewBodyTitle = document.createElement('h2');
		editor.editorPreviewBodyContainer = document.createElement('div');
		editor.editorPreviewBodySection.append(editor.editorPreviewBodyTitle, editor.editorPreviewBodyContainer);
		editor.editorMigrationDetailWarning = document.createElement('section');
		editor.editorPreviewDisposables = new DisposableStore();
		editor.editorDisposables = editor.editorPreviewDisposables.add(new DisposableStore());
		editor.mcpInstallPage = editor.editorPreviewDisposables.add(new MutableDisposable());
		editor.mcpInstallPresenter = editor.editorPreviewDisposables.add(new MutableDisposable());
		editor.installationConfigurationService = new CustomizationInstallationConfigurationService();
		editor.customizationMigrationRefreshSequence = 0;
		editor.customizationMigrationRefreshDelayer = editor.editorPreviewDisposables.add(new Delayer<void>(0));
		editor.customizationMigrationRequest = editor.editorPreviewDisposables.add(new DisposableStore());
		editor.refreshAgentMigrationRecoveries = async () => { };
		editor.storageService = editor.editorPreviewDisposables.add(new InMemoryStorageService());
		editor.workspaceService = {
			activeProjectRoot: observableValue<URI | undefined>('project', URI.file('/workspace')),
			activeProjectLabel: observableValue('projectLabel', 'vscode'),
			isSessionsWindow: false,
			managementSections: [],
		};
		editor.workspaceContextService = { getWorkspace: () => ({ id: 'workspace-id' }) };
		editor.commandService = { executeCommand: async () => undefined };
		editor.chatWidgetService = { getWidgetBySessionResource: () => undefined };
		editor.viewsService = { openView: async () => undefined };
		editor.harnessService = {
			activeSessionResource: observableValue('activeSessionResource', URI.parse('agent-host-test:/session-a')),
			activeHarness: observableValue('activeHarness', 'agent-host-copilotcli'),
			availableHarnesses: observableValue<readonly IHarnessDescriptor[]>('availableHarnesses', []),
			getActiveDescriptor: () => ({
				id: 'agent-host-copilotcli',
				label: 'Copilot',
				icon: Codicon.copilot,
			}),
			findHarnessById: id => editor.harnessService.availableHarnesses.get().find(harness => harness.id === id),
		};
		editor.hoverService = hoverService ?? { ...NullHoverService };
		editor.instantiationService = workbenchInstantiationService({}, editor.editorPreviewDisposables);
		editor.configurationService = configurationService ?? createConfigurationServiceStub();
		editor.markdownRendererService = {
			render: markdown => {
				const element = document.createElement('div');
				element.textContent = markdown.value;
				return { element, dispose() { } };
			},
		};
		editor.labelService = {
			getUriLabel: uri => uri.path,
		};
		editor.editorService = {
			openEditor: async () => undefined,
		};
		editor.mcpWorkbenchService = { local: [] };
		editor.customizationMigrationService = {
			migrateMcpServers: async () => ({ migratedCount: 0, failures: [] }),
			migratePluginMarketplaces: async () => ({ migratedCount: 0, failures: [] }),
		};
		editor.customizationMigrationTelemetryService = {
			_serviceBrand: undefined,
			hintComputed: () => { },
			hintShown: () => { },
			hintClicked: () => { },
			pageShown: () => { },
			actionClicked: () => { },
			migrationClicked: () => { },
			migrationCompleted: () => { },
			prepareAgentMigrationResult: () => ({ dispose() { } }),
			bindAgentMigrationSession: () => { },
			reportAgentMigrationResult: async () => { },
		};
		editor.dialogService = {
			confirm: async () => ({ confirmed: false }),
		};
		editor.quickInputService = {
			pick: async items => items[0],
		};
		editor.notificationService = {
			error: () => { },
			info: () => { },
			warn: () => { },
			prompt: () => { },
		};
		editor.progressService = new TestProgressService();
		editor.getActiveHarnessLabel = () => 'Copilot';
		editor.welcomePage = undefined;
		editor.contributedSectionContainers = new Map();
		editor.contributedSectionWidgets = new Map();
		editor.sectionBadges = new Map();
		editor.contributedSectionWidgetDisposables = new Map();
		editor.editorPreviewRenderScheduler = {
			cancel(): void { },
			schedule(): void { },
		};
		editor.viewMode = 'list';
		editor.dimension = undefined;
		editor.selectedSection = undefined;
		editor.showCustomizationMigrationDashboard = () => { };
		editor.setVisible(false);
		return editor;
	}

	test('closes the modal editor part before leaving Customizations', async () => {
		const calls: string[] = [];
		const editor = createTestEditor();
		store.add(editor.editorPreviewDisposables);
		Object.defineProperty(editor, 'group', {
			value: { id: 7 },
		});
		editor.editorGroupsService = {
			activeModalEditorPart: {
				groups: [{ id: 7 }, { id: 8 }],
				close: async () => {
					calls.push('modal');
					return true;
				},
			},
		};

		const modalResult = await editor.closeCustomizationEditor();

		assert.deepStrictEqual({ modalResult, calls }, {
			modalResult: true,
			calls: ['modal'],
		});
	});

	test('backs up customization sources before launching an agent migration', async () => {
		const editor = createTestEditor();
		store.add(editor.editorPreviewDisposables);
		const fileService = createInMemoryFileService(store, Schemas.inMemory);
		const source = URI.from({ scheme: Schemas.inMemory, path: '/workspace/review.prompt.md' });
		const recoveryRoot = URI.from({ scheme: Schemas.inMemory, path: '/workspaceStorage/workspace-id/customizationMigrations' });
		await fileService.writeFile(source, VSBuffer.fromString('original'));
		editor.fileService = fileService;
		editor.environmentService = { workspaceStorageHome: URI.from({ scheme: Schemas.inMemory, path: '/workspaceStorage' }) };
		editor.customizationsByMigrationCategory.set(CustomizationMigrationCategoryId.PromptFiles, [
			{ uri: source, storage: PromptsStorage.local, type: PromptsType.prompt },
		]);
		editor.harnessService.getActiveDescriptor = () => ({
			id: 'agent-host-copilotcli',
			label: 'Copilot',
			icon: Codicon.copilot,
			itemProvider: {
				onDidChange: Event.None,
				provideChatSessionCustomizations: async () => [],
				provideSourceFolders: async () => [],
			},
		});
		const calls: string[] = [];
		let commandOptions: { readonly sessionToolIds?: readonly string[] } | undefined;
		editor.closeCustomizationEditor = async () => {
			const recoveries = await fileService.resolve(recoveryRoot);
			assert.strictEqual(recoveries.children?.length, 1);
			assert.strictEqual(await fileService.exists(URI.joinPath(recoveries.children[0].resource, 'manifest.json')), true);
			calls.push('close');
			return true;
		};
		editor.customizationMigrationTelemetryService.prepareAgentMigrationResult = () => {
			calls.push('prepare');
			return { dispose: () => calls.push('dispose') };
		};
		editor.commandService = {
			executeCommand: async (_commandId, options) => {
				commandOptions = options as typeof commandOptions;
				calls.push('chat');
				return undefined;
			},
		};

		await editor.startCustomizationMigrationWithAgent();

		assert.deepStrictEqual({
			calls,
			sessionToolIds: commandOptions?.sessionToolIds,
		}, {
			calls: ['close', 'prepare', 'chat', 'dispose'],
			sessionToolIds: [CustomizationMigrationResultToolId],
		});
	});

	test('launches an agent migration via workbench.action.sessions.newChat in the Agents Window', async () => {
		const editor = createTestEditor();
		store.add(editor.editorPreviewDisposables);
		editor.workspaceService.isSessionsWindow = true;
		const fileService = createInMemoryFileService(store, Schemas.inMemory);
		editor.fileService = fileService;
		const workspaceStorageHome = URI.from({ scheme: Schemas.inMemory, path: '/workspaceStorage' });
		editor.environmentService = { workspaceStorageHome };
		const existingPromptUri = URI.from({ scheme: Schemas.inMemory, path: '/workspace/test.prompt.md' });
		await fileService.createFile(existingPromptUri, VSBuffer.fromString('---\ndescription: test\n---\nhello'));
		editor.customizationsByMigrationCategory.set(CustomizationMigrationCategoryId.PromptFiles, [
			{ uri: existingPromptUri, storage: PromptsStorage.local, type: PromptsType.prompt },
		]);
		editor.harnessService.getActiveDescriptor = () => ({
			id: 'agent-host-copilotcli',
			label: 'Copilot',
			icon: Codicon.copilot,
			itemProvider: {
				onDidChange: Event.None,
				provideChatSessionCustomizations: async () => [],
				provideSourceFolders: async () => [],
			},
		});
		const calls: { commandId: string; options: unknown }[] = [];
		const sessionResource = URI.parse('agent-host-copilotcli:/new-session');
		editor.closeCustomizationEditor = async () => true;
		editor.customizationMigrationTelemetryService.prepareAgentMigrationResult = () => ({ dispose: () => { } });
		editor.commandService = {
			executeCommand: async (commandId, options) => {
				calls.push({ commandId, options });
				return sessionResource;
			},
		};

		await editor.startCustomizationMigrationWithAgent();

		assert.strictEqual(calls.length, 1);
		assert.strictEqual(calls[0].commandId, 'workbench.action.sessions.newChat');
		assert.deepStrictEqual((calls[0].options as { sessionToolIds?: readonly string[]; agentHostProvider?: string })?.sessionToolIds, [CustomizationMigrationResultToolId]);
		assert.strictEqual((calls[0].options as { sessionToolIds?: readonly string[]; agentHostProvider?: string })?.agentHostProvider, 'copilotcli');
	});

	test('does not launch an agent migration when backup preparation fails', async () => {
		const editor = createTestEditor();
		store.add(editor.editorPreviewDisposables);
		const fileService = createInMemoryFileService(store, Schemas.inMemory);
		editor.fileService = fileService;
		editor.environmentService = { workspaceStorageHome: URI.from({ scheme: Schemas.inMemory, path: '/workspaceStorage' }) };
		editor.customizationsByMigrationCategory.set(CustomizationMigrationCategoryId.PromptFiles, [
			{ uri: URI.from({ scheme: Schemas.inMemory, path: '/workspace/missing.prompt.md' }), storage: PromptsStorage.local, type: PromptsType.prompt },
		]);
		editor.harnessService.getActiveDescriptor = () => ({
			id: 'agent-host-copilotcli',
			label: 'Copilot',
			icon: Codicon.copilot,
			itemProvider: {
				onDidChange: Event.None,
				provideChatSessionCustomizations: async () => [],
				provideSourceFolders: async () => [],
			},
		});
		let closeCount = 0;
		let launchCount = 0;
		editor.closeCustomizationEditor = async () => {
			closeCount++;
			return true;
		};
		editor.commandService = {
			executeCommand: async () => {
				launchCount++;
				return undefined;
			},
		};

		const errors: Error[] = [];
		const originalErrorHandler = errorHandler.getUnexpectedErrorHandler();
		setUnexpectedErrorHandler(error => errors.push(error));
		try {
			await editor.startCustomizationMigrationWithAgent();
			assert.deepStrictEqual({ closeCount, launchCount, errorCount: errors.length }, { closeCount: 0, launchCount: 0, errorCount: 1 });
		} finally {
			setUnexpectedErrorHandler(originalErrorHandler);
		}
	});

	test('unlocks stale running recoveries while preserving active ones', async () => {
		const editor = createTestEditor();
		store.add(editor.editorPreviewDisposables);
		const fileService = createInMemoryFileService(store, Schemas.inMemory);
		const workspaceStorageHome = URI.from({ scheme: Schemas.inMemory, path: '/workspaceStorage' });
		const recoveryRoot = URI.joinPath(workspaceStorageHome, 'workspace-id', 'customizationMigrations');
		editor.fileService = fileService;
		editor.environmentService = { workspaceStorageHome };

		for (const [flowId, sessionId] of [['stale', 'session-stale'], ['active', 'session-active']] as const) {
			const source = URI.from({ scheme: Schemas.inMemory, path: `/user/${flowId}.agent.md` });
			await fileService.writeFile(source, VSBuffer.fromString(flowId));
			const recovery = await prepareCustomizationMigrationRecovery(fileService, URI.joinPath(recoveryRoot, flowId), flowId, { id: 'copilot', label: 'Copilot' }, [
				{ uri: source, storage: PromptsStorage.user, type: PromptsType.agent },
			]);
			await updateCustomizationMigrationRecovery(fileService, recovery.manifestResource, {
				status: 'running',
				sessionResource: URI.parse(`agent-host-test:/${sessionId}`),
			});
		}
		editor.chatService = {
			getSession: resource => resource.path === '/session-active' ? { hasActiveRequest: { get: () => true } } : undefined,
		};
		delete (editor as Partial<TestableEditor>).refreshAgentMigrationRecoveries;

		await editor.refreshAgentMigrationRecoveries();
		const listed = await listCustomizationMigrationRecoveries(fileService, recoveryRoot);

		assert.deepStrictEqual(
			listed.recoveries.map(recovery => [recovery.manifest.migrationFlowId, recovery.manifest.status]).sort(),
			[['active', 'running'], ['stale', 'unknown']],
		);
	});

	test('starts Canvas creation in a new Agents Window chat', async () => {
		const editor = createTestEditor();
		store.add(editor.editorPreviewDisposables);
		const calls: { commandId: string; args: readonly unknown[] }[] = [];
		editor.workspaceService.isSessionsWindow = true;
		editor.commandService = {
			executeCommand: async (commandId, ...args) => {
				calls.push({ commandId, args });
			},
		};

		await editor.createCanvas();

		assert.deepStrictEqual(calls, [{
			commandId: 'workbench.action.sessions.newChat',
			args: [{ prompt: '/create-canvas ', prefillPrompt: true, noWorkspace: true }],
		}]);
	});

	test('runs marketplace prompts in a new Copilot sidebar session outside the Agents Window', async () => {
		const editor = createTestEditor();
		store.add(editor.editorPreviewDisposables);
		const calls: { commandId: string; args: readonly unknown[] }[] = [];
		const sessionResource = URI.parse('agent-host-test:/marketplace-prompt');
		const inputValues: string[] = [];
		let focused = false;
		editor.commandService = {
			executeCommand: async (commandId, ...args) => {
				calls.push({ commandId, args });
				return sessionResource;
			},
		};
		editor.chatWidgetService = {
			getWidgetBySessionResource: resource => resource.toString() === sessionResource.toString() ? {
				setInput: value => inputValues.push(value),
				focusInput: () => { focused = true; },
			} : undefined,
		};

		await editor.runMarketplacePrompt('Review this change');

		assert.deepStrictEqual({ calls, inputValues, focused }, {
			calls: [{
				commandId: 'workbench.action.chat.openNewSessionSidebar.agent-host-copilotcli',
				args: [],
			}],
			inputValues: ['Review this change'],
			focused: true,
		});
	});

	function createContributedSectionEditor(enablementSettings?: readonly string[], initializeOnEditorOpen = false, getBadge?: AICustomizationManagementSectionBadgeProvider) {
		const editor = createTestEditor();
		store.add(editor.editorPreviewDisposables);
		const visibilityChanges: boolean[] = [];
		const focusedVisibility: boolean[] = [];
		const state = { created: 0, visible: false, promptsFocused: 0, disposed: 0 };
		const section = AICustomizationManagementSection.HarnessSettings;
		const harnessId = 'contributed-section-lifecycle-test';
		editor.harnessService.activeHarness.set(harnessId, undefined);
		editor.contributedSectionContainers.set(section, document.createElement('div'));
		Object.assign(editor, {
			inEditorContextKey: { set() { } },
			sectionContextKey: { set() { } },
			builtinEditingSessions: new Map(),
			telemetryService: NullTelemetryService,
			listWidget: { focusSearch() { state.promptsFocused++; } },
		});
		Object.assign(editor.workspaceService, { clearOverrideProjectRoot() { } });
		editor.refreshCustomizationMigrationInfo = async () => { };
		store.add(aiCustomizationManagementSectionRegistry.register({
			id: section,
			label: 'Test harness settings',
			description: 'Test contributed section lifecycle',
			icon: Codicon.search,
			enablementSettings,
			initializeOnEditorOpen,
			supportsHarness: id => id === harnessId,
			create: () => {
				state.created++;
				return {
					setVisible(visible: boolean) {
						state.visible = visible;
						visibilityChanges.push(visible);
					},
					focus() { focusedVisibility.push(state.visible); },
					dispose() { state.disposed++; state.visible = false; },
				};
			},
		}));
		if (getBadge) {
			store.add(aiCustomizationManagementSectionRegistry.registerBadge(section, getBadge, id => id === harnessId));
		}
		return { editor, section, state, visibilityChanges, focusedVisibility };
	}

	test('initializes opted-in contributed sections before first navigation', () => {
		const { editor, section, state } = createContributedSectionEditor(undefined, true);
		Object.assign(editor.workspaceService, { managementSections: [section] });

		editor.initializeContributedSectionWidgets();

		assert.deepStrictEqual(state, { created: 1, visible: false, promptsFocused: 0, disposed: 0 });
	});

	function createGatedSectionEditor(enabled?: boolean, enablementSettings: readonly string[] = [CustomizationMarketplaceConfiguration.AgentFinderPublicFeedEnabled], getBadge?: AICustomizationManagementSectionBadgeProvider, initializeOnEditorOpen = false) {
		const context = createContributedSectionEditor(enablementSettings, initializeOnEditorOpen, getBadge);
		const { editor, section } = context;
		const configuration = createConfigurationServiceStub({ [CustomizationMarketplaceConfiguration.AgentFinderPublicFeedEnabled]: enabled });
		editor.configurationService = configuration;
		Object.assign(editor, { marketplaceService: { sources: [CustomizationMarketplaceSources.AgentFinderPublicFeed] } });
		Object.assign(editor.workspaceService, { managementSections: [section] });
		const sections: { id: AICustomizationManagementSection; badge?: string }[] = [];
		let overview: readonly AICustomizationManagementSection[] = [];
		Object.assign(editor, {
			allSections: [
				{ id: AICustomizationManagementSection.Agents, label: 'Agents', description: '', icon: Codicon.copilot, count: 0 },
				{ id: section, label: 'Experimental section', description: '', icon: Codicon.search, count: 0 },
			],
			sections,
			welcomePage: {
				container: $('div'),
				rebuildCards(ids: ReadonlySet<AICustomizationManagementSection>) { overview = [...ids]; },
				setVisible() { },
			},
			showWelcomePage() { editor.selectedSection = undefined; },
		});
		return { ...context, configuration, sections, getOverview: () => overview };
	}

	test('reinitializes opted-in contributed sections when their setting is enabled', async () => {
		const { editor, section, state, configuration } = createGatedSectionEditor(false, undefined, undefined, true);
		Object.assign(editor.workspaceService, { managementSections: [section] });
		editor.updateContributedSectionEnablement();
		await configuration.updateValue(CustomizationMarketplaceConfiguration.AgentFinderPublicFeedEnabled, true);
		editor.updateContributedSectionEnablement();

		assert.deepStrictEqual(state, { created: 1, visible: false, promptsFocused: 0, disposed: 0 });
	});

	for (const enabled of [undefined, false]) {
		test(`does not expose or instantiate a contributed section when its experiment is ${enabled === undefined ? 'unset' : 'disabled'}`, () => {
			const { editor, section, state, sections, getOverview } = createGatedSectionEditor(enabled);
			editor.selectedSection = section;
			editor.setVisible(true);
			editor.focus();
			editor.rebuildVisibleSections();
			editor.selectSectionById(section);

			assert.deepStrictEqual({
				created: state.created,
				sections: sections.map(section => section.id),
				overview: getOverview(),
				selected: editor.selectedSection,
				widget: editor.getActiveSectionWidget(),
			}, {
				created: 0,
				sections: [AICustomizationManagementSection.Agents],
				overview: [AICustomizationManagementSection.Agents],
				selected: undefined,
				widget: undefined,
			});
		});
	}

	test('shows contributed section badges, including after the visible sections are rebuilt', () => {
		const badge = observableValue<string | undefined>('badge', 'Suggestions to review.');
		const { editor, section, sections } = createGatedSectionEditor(true, undefined, () => badge);
		Object.assign(editor.workspaceService, { managementSections: [AICustomizationManagementSection.Agents, section] });
		const readBadges = () => sections.map(item => ({ id: item.id, badge: item.badge }));

		editor.registerSectionBadges();
		editor.rebuildVisibleSections();
		const shown = readBadges();
		badge.set(undefined, undefined);
		const cleared = readBadges();
		badge.set('More suggestions to review.', undefined);

		assert.deepStrictEqual({ shown, cleared, updated: readBadges() }, {
			shown: [{ id: AICustomizationManagementSection.Agents, badge: undefined }, { id: section, badge: 'Suggestions to review.' }],
			cleared: [{ id: AICustomizationManagementSection.Agents, badge: undefined }, { id: section, badge: undefined }],
			updated: [{ id: AICustomizationManagementSection.Agents, badge: undefined }, { id: section, badge: 'More suggestions to review.' }],
		});
	});

	test('restores the badges of built-in sections that the harness shows again and does not read them while hidden', () => {
		const editor = createTestEditor();
		store.add(editor.editorPreviewDisposables);
		const section = AICustomizationManagementSection.Skills;
		const harnessId = editor.harnessService.activeHarness.get();
		let reads = 0;
		const badge = derived(() => {
			reads++;
			return 'Skills to review.';
		});
		store.add(aiCustomizationManagementSectionRegistry.registerBadge(section, () => badge));
		editor.harnessService.availableHarnesses.set([{ id: harnessId, label: 'Copilot', icon: Codicon.copilot, hiddenSections: [section] }], undefined);
		const sections: { id: AICustomizationManagementSection; badge?: string }[] = [];
		Object.assign(editor.workspaceService, { managementSections: [AICustomizationManagementSection.Agents, section] });
		Object.assign(editor, {
			allSections: [
				{ id: AICustomizationManagementSection.Agents, label: 'Agents', description: '', count: 0 },
				{ id: section, label: 'Skills', description: '', count: 3 },
			],
			sections,
			showWelcomePage() { editor.selectedSection = undefined; },
		});
		const readBadges = () => sections.map(item => ({ id: item.id, badge: item.badge }));

		editor.registerSectionBadges();
		editor.rebuildVisibleSections();
		const hidden = { sections: readBadges(), reads };
		editor.harnessService.availableHarnesses.set([{ id: harnessId, label: 'Copilot', icon: Codicon.copilot }], undefined);
		editor.rebuildVisibleSections();

		assert.deepStrictEqual({ hidden, shown: readBadges() }, {
			hidden: { sections: [{ id: AICustomizationManagementSection.Agents, badge: undefined }], reads: 0 },
			shown: [{ id: AICustomizationManagementSection.Agents, badge: undefined }, { id: section, badge: 'Skills to review.' }],
		});
	});

	test('disabling a section experiment disposes its widget and restores the overview', async () => {
		const { editor, section, state, sections, getOverview, configuration } = createGatedSectionEditor(true);
		editor.rebuildVisibleSections();
		editor.setVisible(true);
		editor.selectSectionById(section);
		const container = editor.contributedSectionContainers.get(section)!;
		container.textContent = 'Feature content';

		await configuration.updateValue(CustomizationMarketplaceConfiguration.AgentFinderPublicFeedEnabled, false);
		editor.updateContributedSectionEnablement();
		const disabled = {
			created: state.created,
			disposed: state.disposed,
			widget: editor.getActiveSectionWidget(),
			selected: editor.selectedSection,
			content: container.textContent,
			sections: sections.map(section => section.id),
			overview: getOverview(),
		};
		await configuration.updateValue(CustomizationMarketplaceConfiguration.AgentFinderPublicFeedEnabled, true);
		editor.updateContributedSectionEnablement();
		editor.selectSectionById(section);

		assert.deepStrictEqual({ disabled, reenabled: { created: state.created, disposed: state.disposed, visible: state.visible } }, {
			disabled: {
				created: 1, disposed: 1, widget: undefined, selected: undefined, content: '',
				sections: [AICustomizationManagementSection.Agents],
				overview: [AICustomizationManagementSection.Agents],
			},
			reenabled: { created: 2, disposed: 1, visible: true },
		});
	});

	test('keeps a contributed section alive while either source is enabled', async () => {
		const secondSetting = 'test.marketplace.second.enabled';
		const { editor, section, state, sections, getOverview, configuration } = createGatedSectionEditor(
			true, [CustomizationMarketplaceConfiguration.AgentFinderPublicFeedEnabled, secondSetting]);
		editor.rebuildVisibleSections();
		editor.setVisible(true);
		editor.selectSectionById(section);
		const firstWidget = editor.getActiveSectionWidget();
		await configuration.updateValue(secondSetting, true);
		editor.updateContributedSectionEnablement();
		await configuration.updateValue(CustomizationMarketplaceConfiguration.AgentFinderPublicFeedEnabled, false);
		editor.updateContributedSectionEnablement();
		const remainingSource = {
			sameWidget: editor.getActiveSectionWidget() === firstWidget,
			selected: editor.selectedSection,
			created: state.created,
			disposed: state.disposed,
			visible: state.visible,
			sections: sections.map(section => section.id),
			overview: getOverview(),
		};
		await configuration.updateValue(secondSetting, false);
		editor.updateContributedSectionEnablement();
		const noneEnabled = {
			widget: editor.getActiveSectionWidget(),
			selected: editor.selectedSection,
			disposed: state.disposed,
			sections: sections.map(section => section.id),
		};
		await configuration.updateValue(secondSetting, true);
		editor.updateContributedSectionEnablement();
		editor.selectSectionById(section);
		assert.deepStrictEqual({ remainingSource, noneEnabled, reenabled: { created: state.created, visible: state.visible } }, {
			remainingSource: {
				sameWidget: true, selected: section, created: 1, disposed: 0, visible: true,
				sections: [AICustomizationManagementSection.Agents, section],
				overview: [AICustomizationManagementSection.Agents, section],
			},
			noneEnabled: { widget: undefined, selected: undefined, disposed: 1, sections: [AICustomizationManagementSection.Agents] },
			reenabled: { created: 2, visible: true },
		});
	});

	test('marketplace deep links open type-filtered Discover only when it is enabled', async () => {
		const { editor, configuration } = createGatedSectionEditor(true);
		const marketplaceNavigations: { query: string; sourceId: string | undefined; preserveFocus?: boolean }[] = [];
		const welcomePreserveFocus: (boolean | undefined)[] = [];
		Object.assign(editor, {
			showWelcomePage(options?: { preserveFocus?: boolean }) { welcomePreserveFocus.push(options?.preserveFocus); },
			welcomePage: {
				showMarketplace(query: string, sourceId: string | undefined, preserveFocus?: boolean) { marketplaceNavigations.push({ query, sourceId, preserveFocus }); },
			},
		});
		await configuration.updateValue(CustomizationMarketplaceConfiguration.MarketplaceEnabled, false);
		editor.selectSectionById(AICustomizationManagementSection.Plugins, { showMarketplace: true });
		await configuration.updateValue(CustomizationMarketplaceConfiguration.MarketplaceEnabled, true);
		editor.selectSectionById(AICustomizationManagementSection.Skills, { showMarketplace: true });
		editor.selectSectionById(AICustomizationManagementSection.Plugins, { showMarketplace: true, marketplaceSourceId: 'pluginMarketplaces.owner%2Fcatalog' });
		editor.selectSectionById(AICustomizationManagementSection.McpServers, { showMarketplace: true });
		editor.selectSectionById(AICustomizationManagementSection.McpServers, { showMarketplace: true, marketplaceSourceId: 'mcpGallery', preserveFocus: true });
		editor.selectSectionById(AICustomizationManagementSection.Plugins, { showMarketplace: true });
		await configuration.updateValue(CustomizationMarketplaceConfiguration.AgentFinderPublicFeedEnabled, false);
		editor.selectSectionById(AICustomizationManagementSection.Skills, { showMarketplace: true });
		editor.selectSectionById(AICustomizationManagementSection.McpServers, { showMarketplace: true });
		editor.selectSectionById(AICustomizationManagementSection.Plugins, { showMarketplace: true });
		assert.deepStrictEqual(marketplaceNavigations, [
			{ query: '@type:skill', sourceId: undefined, preserveFocus: undefined },
			{ query: '@type:plugin', sourceId: 'pluginMarketplaces.owner%2Fcatalog', preserveFocus: undefined },
			{ query: '@type:mcp', sourceId: undefined, preserveFocus: undefined },
			{ query: '@type:mcp', sourceId: 'mcpGallery', preserveFocus: true },
			{ query: '@type:plugin', sourceId: undefined, preserveFocus: undefined },
		]);
		assert.deepStrictEqual(welcomePreserveFocus, [undefined, undefined, undefined, true, undefined]);
	});

	test('showing Discover from its navigation button resets its filters', () => {
		const { editor } = createContributedSectionEditor();
		const calls: string[] = [];
		const homeButton = $('button');
		Object.assign(editor, {
			homeButton,
			welcomePage: {
				container: $('div'),
				setVisible() { },
				resetFilters() { calls.push('resetFilters'); },
				reset() { },
				focus() { },
			},
		});

		editor.showWelcomePage({ resetFilters: true });

		assert.deepStrictEqual({
			calls,
			selected: homeButton.classList.contains('selected'),
			ariaCurrent: homeButton.getAttribute('aria-current'),
		}, {
			calls: ['resetFilters'],
			selected: true,
			ariaCurrent: 'page',
		});
	});

	test('opening Discover with a query clears an existing source filter first', () => {
		const { editor } = createContributedSectionEditor();
		let selectedSourceId: string | undefined = 'mcpGallery';
		const calls: string[] = [];
		Object.assign(editor, {
			homeButton: $('button'),
			welcomePage: {
				container: $('div'),
				setVisible() { },
				resetFilters() {
					calls.push(`reset:${selectedSourceId}`);
					selectedSourceId = undefined;
				},
				reset() { },
				focus() { },
				setSearchQuery(query: string) { calls.push(`search:${selectedSourceId ?? 'all'}:${query}`); },
			},
		});

		editor.showDiscover('@type:canvas');

		assert.deepStrictEqual(calls, [
			'reset:mcpGallery',
			'search:all:@type:canvas',
		]);
	});

	test('showing Discover can preserve focus through reset', () => {
		const { editor } = createContributedSectionEditor();
		const resetFocus: (boolean | undefined)[] = [];
		let focusCount = 0;
		Object.assign(editor, {
			welcomePage: {
				container: $('div'),
				setVisible() { },
				reset(preserveFocus?: boolean) { resetFocus.push(preserveFocus); },
				focus() { focusCount++; },
			},
		});

		editor.showWelcomePage({ preserveFocus: true });

		assert.deepStrictEqual({ resetFocus, focusCount }, { resetFocus: [true], focusCount: 0 });
	});

	test('going back to a plugin\'s page shows the plugin as the active harness lists it, or else the page\'s origin', async () => {
		const { editor } = createContributedSectionEditor();
		const pluginUri = URI.file('/plugins/example');
		// The page was opened in another session, whose harness released its operations.
		const stale = createHarnessPluginDetailInput(pluginUri, 'Example Plugin');
		const current = createHarnessPluginDetailInput(pluginUri, 'Example Plugin');
		let listed = true;
		const shown: string[] = [];
		Object.assign(editor, {
			updateContentVisibility() { },
			selectSection(section: AICustomizationManagementSection) {
				shown.push(`section ${section}`);
			},
			showEmbeddedPluginDetail: async (item: PluginDetailInput) => {
				shown.push(item === current ? 'current plugin' : 'stale plugin');
			},
			pluginListWidget: {
				getInstalledPluginDetailInput: () => undefined,
				resolveInstalledPluginDetailInput: (input: IHarnessPluginDetailInput) => listed && input.plugin.id === current.plugin.id ? current : undefined,
			},
		});
		const origin = { kind: 'pluginDetail', item: stale, origin: { kind: 'section', section: AICustomizationManagementSection.Plugins } } as const;

		await editor.restoreDetailOrigin(origin, true);
		listed = false;
		await editor.restoreDetailOrigin(origin, true);

		assert.deepStrictEqual(shown, ['current plugin', `section ${AICustomizationManagementSection.Plugins}`]);
	});

	test('restoring an MCP section origin can preserve focus', async () => {
		const { editor } = createContributedSectionEditor();
		const selections: { section: AICustomizationManagementSection; preserveFocus?: boolean }[] = [];
		let focusCount = 0;
		Object.assign(editor, {
			selectSection(section: AICustomizationManagementSection, options?: { preserveFocus?: boolean }) {
				selections.push({ section, preserveFocus: options?.preserveFocus });
			},
			mcpListWidget: {
				setVisible() { },
				focusSearch() { focusCount++; },
			},
		});

		await editor.restoreDetailOrigin({ kind: 'section', section: AICustomizationManagementSection.McpServers }, true);

		assert.deepStrictEqual({ selections, focusCount }, {
			selections: [{ section: AICustomizationManagementSection.McpServers, preserveFocus: true }],
			focusCount: 0,
		});
	});

	test('a contributed section with no source settings remains hidden', () => {
		const { editor, state, section, sections } = createGatedSectionEditor(true, []);
		editor.rebuildVisibleSections();
		editor.selectSectionById(section);
		assert.deepStrictEqual({ created: state.created, sections: sections.map(section => section.id) }, {
			created: 0, sections: [AICustomizationManagementSection.Agents],
		});
	});

	for (const visible of [false, true]) {
		test(`initializes contributed widget visibility before focusing in a ${visible ? 'visible' : 'hidden'} editor`, () => {
			const { editor, section, state, visibilityChanges, focusedVisibility } = createContributedSectionEditor();
			editor.selectedSection = section;
			editor.setVisible(visible);
			const createdBeforeFocus = state.created;
			editor.focus();
			const firstWidget = editor.getActiveSectionWidget();
			editor.focus();

			assert.deepStrictEqual({
				createdBeforeFocus,
				created: state.created,
				visibilityChanges,
				focusedVisibility,
				reused: editor.getActiveSectionWidget() === firstWidget,
				promptsFocused: state.promptsFocused,
			}, {
				createdBeforeFocus: 0,
				created: 1,
				visibilityChanges: [visible],
				focusedVisibility: [visible, visible],
				reused: true,
				promptsFocused: 0,
			});
		});
	}

	test('reopening input recreates the selected contributed widget', async () => {
		const { editor, section, state, visibilityChanges } = createContributedSectionEditor();
		const firstInput = store.add(new AICustomizationManagementEditorInput());
		const reopenedInput = store.add(new AICustomizationManagementEditorInput());
		editor.selectedSection = section;
		editor.setVisible(true);
		editor.focus();
		await editor.setInput(firstInput, undefined, {}, CancellationToken.None);
		const widget = editor.getActiveSectionWidget();
		visibilityChanges.length = 0;

		editor.clearInput();
		const afterClose = { editorVisible: editor.isVisible(), widgetVisible: state.visible };
		await editor.setInput(reopenedInput, undefined, {}, CancellationToken.None);

		assert.deepStrictEqual({
			afterClose,
			editorVisible: editor.isVisible(),
			widgetVisible: state.visible,
			visibilityChanges,
			reused: editor.getActiveSectionWidget() === widget,
			created: state.created,
		}, {
			afterClose: { editorVisible: true, widgetVisible: false },
			editorVisible: true,
			widgetVisible: true,
			visibilityChanges: [false, true, true],
			reused: false,
			created: 2,
		});
	});

	test('reopening input reactivates Discover without a visibility transition', async () => {
		const { editor } = createContributedSectionEditor();
		const firstInput = store.add(new AICustomizationManagementEditorInput());
		const reopenedInput = store.add(new AICustomizationManagementEditorInput());
		const visibilityChanges: boolean[] = [];
		editor.selectedSection = undefined;
		Object.assign(editor, {
			welcomePage: {
				setVisible(visible: boolean) {
					visibilityChanges.push(visible);
				},
			},
		});
		editor.setVisible(true);
		await editor.setInput(firstInput, undefined, {}, CancellationToken.None);
		visibilityChanges.length = 0;

		editor.clearInput();
		await editor.setInput(reopenedInput, undefined, {}, CancellationToken.None);

		assert.deepStrictEqual(visibilityChanges, [false, true]);
	});

	test('triggers the Marketplace experiment only when the default is visible in either arm', async () => {
		const { editor } = createContributedSectionEditor();
		const configurationService = editor.configurationService as ReturnType<typeof createConfigurationServiceStub>;
		const control = new TestExperimentTriggerTelemetryService();
		const treatment = new TestExperimentTriggerTelemetryService();
		const userConfigured = new TestExperimentTriggerTelemetryService();
		const policyConfigured = new TestExperimentTriggerTelemetryService();
		const controlInput = store.add(new AICustomizationManagementEditorInput());
		const treatmentInput = store.add(new AICustomizationManagementEditorInput());
		const userInput = store.add(new AICustomizationManagementEditorInput());
		const policyInput = store.add(new AICustomizationManagementEditorInput());

		configurationService.setValue(CustomizationMarketplaceConfiguration.MarketplaceEnabled, false);
		editor.telemetryService = control;
		await editor.setInput(controlInput, undefined, {}, CancellationToken.None);
		editor.clearInput();
		configurationService.setValue(CustomizationMarketplaceConfiguration.MarketplaceEnabled, true);
		editor.telemetryService = treatment;
		await editor.setInput(treatmentInput, undefined, {}, CancellationToken.None);
		editor.clearInput();
		configurationService.inspectValues.userLocalValue = true;
		editor.telemetryService = userConfigured;
		await editor.setInput(userInput, undefined, {}, CancellationToken.None);
		editor.clearInput();
		delete configurationService.inspectValues.userLocalValue;
		configurationService.inspectValues.policyValue = true;
		editor.telemetryService = policyConfigured;
		await editor.setInput(policyInput, undefined, {}, CancellationToken.None);

		assert.deepStrictEqual({
			control: control.triggers,
			treatment: treatment.triggers,
			userConfigured: userConfigured.triggers,
			policyConfigured: policyConfigured.triggers,
		}, {
			control: ['config.chat.customizations.marketplace.enabled'],
			treatment: ['config.chat.customizations.marketplace.enabled'],
			userConfigured: [],
			policyConfigured: [],
		});
	});

	test('selecting a contributed section focuses its widget instead of the hidden prompts search', () => {
		const { editor, section, state, focusedVisibility } = createContributedSectionEditor();
		editor.setVisible(true);
		editor.selectSection(section);

		assert.deepStrictEqual({
			created: state.created,
			visible: state.visible,
			focusedVisibility,
			promptsFocused: state.promptsFocused,
		}, {
			created: 1,
			visible: true,
			focusedVisibility: [true],
			promptsFocused: 0,
		});
	});

	test('contributed sections load only in the selected visible editor and hide in detail modes', () => {
		const editor = createTestEditor();
		store.add(editor.editorPreviewDisposables);
		let marketplaceVisible = false;
		let otherVisible = false;
		const marketplace = editor.editorDisposables.add({
			setVisible(visible: boolean) { marketplaceVisible = visible; },
			dispose() { },
		});
		const other = editor.editorDisposables.add({
			setVisible(visible: boolean) { otherVisible = visible; },
			dispose() { },
		});
		editor.contributedSectionContainers.set(AICustomizationManagementSection.Marketplace, document.createElement('div'));
		editor.contributedSectionContainers.set(AICustomizationManagementSection.HarnessSettings, document.createElement('div'));
		editor.contributedSectionWidgets.set(AICustomizationManagementSection.Marketplace, marketplace);
		editor.contributedSectionWidgets.set(AICustomizationManagementSection.HarnessSettings, other);
		const readVisibility = () => ({
			marketplaceVisible,
			otherVisible,
			active: editor.getActiveSectionWidget() === marketplace ? 'marketplace' : editor.getActiveSectionWidget() === other ? 'other' : undefined,
		});

		editor.selectedSection = AICustomizationManagementSection.Marketplace;
		editor.updateContentVisibility();
		const hidden = readVisibility();
		editor.setVisible(true);
		const visible = readVisibility();
		const detailModes = ['editor', 'migration', 'mcpDetail', 'pluginDetail'] as const;
		const hiddenInDetails = detailModes.map(mode => {
			editor.viewMode = mode;
			editor.updateContentVisibility();
			return readVisibility();
		});
		editor.viewMode = 'list';
		editor.selectedSection = AICustomizationManagementSection.HarnessSettings;
		editor.updateContentVisibility();
		const switched = readVisibility();
		editor.setVisible(false);
		const closed = readVisibility();
		editor.setVisible(true);
		const reopened = readVisibility();
		editor.selectedSection = undefined;
		editor.updateContentVisibility();
		const welcome = readVisibility();

		assert.deepStrictEqual({
			hidden, visible, hiddenInDetails, switched, closed, reopened, welcome,
		}, {
			hidden: { marketplaceVisible: false, otherVisible: false, active: 'marketplace' },
			visible: { marketplaceVisible: true, otherVisible: false, active: 'marketplace' },
			hiddenInDetails: detailModes.map(() => ({ marketplaceVisible: false, otherVisible: false, active: undefined })),
			switched: { marketplaceVisible: false, otherVisible: true, active: 'other' },
			closed: { marketplaceVisible: false, otherVisible: false, active: 'other' },
			reopened: { marketplaceVisible: false, otherVisible: true, active: 'other' },
			welcome: { marketplaceVisible: false, otherVisible: false, active: undefined },
		});
	});

	test('clearing input hides and disposes contributed widgets', () => {
		const editor = createTestEditor();
		store.add(editor.editorPreviewDisposables);
		Object.assign(editor, {
			inEditorContextKey: { set() { } },
			builtinEditingSessions: new Map(),
		});
		Object.assign(editor.workspaceService, { clearOverrideProjectRoot() { } });
		const events: (boolean | 'disposed')[] = [];
		const widget = {
			setVisible(visible: boolean) { events.push(visible); },
			dispose() { events.push('disposed'); },
		};
		const widgetDisposables = new DisposableStore();
		widgetDisposables.add(widget);
		editor.editorDisposables.add(widgetDisposables);
		editor.contributedSectionWidgets.set(AICustomizationManagementSection.Marketplace, widget);
		editor.contributedSectionWidgetDisposables.set(AICustomizationManagementSection.Marketplace, widgetDisposables);
		editor.selectedSection = AICustomizationManagementSection.Marketplace;

		editor.setVisible(true);
		editor.clearInput();
		const afterClear = events.slice();
		editor.editorDisposables.clear();

		assert.deepStrictEqual({ afterClear, events }, {
			afterClear: [true, false, 'disposed'],
			events: [true, false, 'disposed'],
		});
	});

	function createScalarAttribute(key: string, value: string): IHeaderAttribute {
		return {
			key,
			range: new Range(1, 1, 1, key.length + value.length + 1),
			value: {
				type: 'scalar',
				value,
				range: new Range(1, 1, 1, value.length + 1),
				format: 'double',
			},
		};
	}

	test('uses direct source editing copy for built-in skills that support raw overrides', () => {
		const editor = createTestEditor();
		editor.currentEditingPromptType = PromptsType.skill;
		editor.currentEditingSource = AICustomizationSources.builtin;
		editor.currentEditingReadOnly = true;
		editor.editorDisplayMode = 'preview';

		assert.deepStrictEqual({
			label: editor.getEditorModeButtonLabel(),
			tooltip: editor.getEditorModeButtonTooltip(),
		}, {
			label: 'Edit Source',
			tooltip: 'Edit this skill directly in the source editor',
		});

		editor.editorPreviewDisposables.dispose();
	});

	test('Ctrl+S only commits a customization that was saved and keeps a failed commit pending', async () => {
		const editor = createTestEditor();
		const uri = URI.file('/workspace/.github/instructions/a.instructions.md');
		const commits: string[] = [];
		let saveResult = false;
		let commitResult = false;
		editor.viewMode = 'editor';
		editor.currentEditingUri = uri;
		editor.currentEditingProjectRoot = URI.file('/workspace');
		editor.currentEditingSource = AICustomizationSources.local;
		editor.currentEditingReadOnly = false;
		editor.customizationCommitSequencer = new Sequencer();
		editor._editorHasUncommittedSave = true;
		editor.workingCopyService = { getAll: () => [{ isDirty: () => true, save: async () => saveResult }] };
		editor.workspaceService = {
			...editor.workspaceService,
			commitFiles: async (_root, files) => { commits.push(files[0].path); return commitResult; },
		};

		const failedSave = { result: await editor.saveCurrentCustomization(), commits: [...commits], pending: editor._editorHasUncommittedSave };

		saveResult = true;
		const failedCommit = { result: await editor.saveCurrentCustomization(), commits: [...commits], pending: editor._editorHasUncommittedSave };

		commitResult = true;
		const committed = { result: await editor.saveCurrentCustomization(), commits: [...commits], pending: editor._editorHasUncommittedSave };

		assert.deepStrictEqual({ failedSave, failedCommit, committed }, {
			failedSave: { result: false, commits: [], pending: true },
			failedCommit: { result: true, commits: [uri.path], pending: true },
			committed: { result: true, commits: [uri.path, uri.path], pending: false },
		});

		editor.editorPreviewDisposables.dispose();
	});

	test('file-backed customization details always show their source editor without a mode toggle', async () => {
		const editor = createTestEditor(undefined, createConfigurationServiceStub({
			[ChatConfiguration.ChatCustomizationsStructuredPreviewEnabled]: false,
		}));
		const uri = URI.file('/workspace/.github/skills/review/SKILL.md');
		const opened: object[] = [];
		editor.currentCustomizationDetail = true;
		editor.currentEditingUri = uri;
		editor.currentEditingSource = AICustomizationSources.local;
		editor.currentEditingReadOnly = false;
		editor.editorService = {
			openEditor: async input => {
				opened.push(input);
				return undefined;
			},
		};

		const detailStates = [PromptsType.skill, PromptsType.agent, PromptsType.prompt, PromptsType.instructions, PromptsType.hook].map(promptType => {
			editor.currentEditingPromptType = promptType;
			editor.editorDisplayMode = 'raw';
			editor.updateEditorDisplayMode();
			return {
				promptType,
				modeButton: editor.editorModeButton?.style.display,
				modeButtonLabel: editor.editorModeButton?.textContent,
				preview: editor.editorPreviewContainer?.style.display,
				embeddedEditor: editor.embeddedEditorContainer?.style.display,
			};
		});
		await editor.openCurrentCustomizationFile();

		assert.deepStrictEqual({
			detailStates,
			opened,
		}, {
			detailStates: [
				{
					promptType: PromptsType.skill,
					modeButton: 'none', modeButtonLabel: '', preview: 'none', embeddedEditor: '',
				},
				{
					promptType: PromptsType.agent,
					modeButton: 'none', modeButtonLabel: '', preview: 'none', embeddedEditor: '',
				},
				{
					promptType: PromptsType.prompt,
					modeButton: 'none', modeButtonLabel: '', preview: 'none', embeddedEditor: '',
				},
				{
					promptType: PromptsType.instructions,
					modeButton: 'none', modeButtonLabel: '', preview: 'none', embeddedEditor: '',
				},
				{
					promptType: PromptsType.hook,
					modeButton: 'none', modeButtonLabel: '', preview: 'none', embeddedEditor: '',
				},
			],
			opened: [{ resource: uri, options: { pinned: true } }],
		});

		editor.editorPreviewDisposables.dispose();
	});

	test('customization details use frontmatter descriptions and hide empty or unlabeled sections', () => {
		const editor = createTestEditor();
		const parser = new PromptFileParser();
		editor.currentCustomizationDetail = true;

		editor.renderEditorPreview(parser.parse(URI.file('/workspace/review.agent.md'), [
			'---',
			'name: review',
			'description: Reviews code',
			'model: fast',
			'---',
			'Review the current changes.',
		].join('\n')), PromptsType.agent);

		const withDescription = {
			description: editor.editorItemDescriptionElement.textContent,
			detailTitle: editor.editorPreviewFrontMatterTitle?.style.display,
			detailKeys: [...editor.editorPreviewFrontMatterContainer?.querySelectorAll<HTMLElement>('.editor-preview-row-key') ?? []].map(element => element.textContent),
			instructionsTitle: editor.editorPreviewBodyTitle?.style.display,
		};

		editor.renderEditorPreview(parser.parse(URI.file('/workspace/minimal.instructions.md'), [
			'---',
			'name: minimal',
			'---',
			'Follow the workspace conventions.',
		].join('\n')), PromptsType.instructions);

		assert.deepStrictEqual({
			withDescription,
			withoutDescription: {
				descriptionDisplay: editor.editorItemDescriptionElement.style.display,
				detailsDisplay: editor.editorPreviewFrontMatterSection?.style.display,
				instructionsDisplay: editor.editorPreviewBodySection?.style.display,
				instructionsTitle: editor.editorPreviewBodyTitle?.style.display,
			},
		}, {
			withDescription: {
				description: 'Reviews code',
				detailTitle: '',
				detailKeys: ['model'],
				instructionsTitle: '',
			},
			withoutDescription: {
				descriptionDisplay: 'none',
				detailsDisplay: 'none',
				instructionsDisplay: '',
				instructionsTitle: 'none',
			},
		});

		editor.editorPreviewDisposables.dispose();
	});

	test('customization detail back action restores its navigation origin', async () => {
		const editor = createTestEditor();
		let backInvocations = 0;
		editor.currentCustomizationDetail = true;
		editor.goBackToList = () => backInvocations++;

		await editor.handleEditorActionButton();

		assert.strictEqual(backInvocations, 1);
		editor.editorPreviewDisposables.dispose();
	});

	test('re-selecting the active section leaves its detail only for user selections', () => {
		const editor = createTestEditor();
		store.add(editor.editorPreviewDisposables);
		const section = AICustomizationManagementSection.McpServers;
		Object.assign(editor, {
			sections: [{ id: section }],
			sectionContextKey: { set() { } },
			mcpListWidget: { setVisible() { }, focusSearch() { } },
		});
		editor.selectedSection = section;
		editor.viewMode = 'connectorDetail';
		const selectInSidebar = (browserEvent?: UIEvent) => editor.onDidChangeSidebarSelection({ elements: [{ id: section }], indexes: [0], browserEvent });

		selectInSidebar();
		const afterProgrammaticSelection = editor.viewMode;
		selectInSidebar(new MouseEvent('click'));

		assert.deepStrictEqual({ afterProgrammaticSelection, afterUserSelection: editor.viewMode, selected: editor.selectedSection }, {
			afterProgrammaticSelection: 'connectorDetail',
			afterUserSelection: 'list',
			selected: section,
		});
	});

	test('selecting a section by id moves focus into it unless focus is preserved', () => {
		const editor = createTestEditor();
		store.add(editor.editorPreviewDisposables);
		const focused: AICustomizationManagementSection[] = [];
		Object.assign(editor, {
			sections: [{ id: AICustomizationManagementSection.Instructions }, { id: AICustomizationManagementSection.McpServers }],
			sectionContextKey: { set() { } },
			listWidget: { setSection: async () => { }, focusSearch: () => focused.push(AICustomizationManagementSection.Instructions) },
			mcpListWidget: { setVisible() { }, focusSearch: () => focused.push(AICustomizationManagementSection.McpServers) },
		});

		editor.selectSectionById(AICustomizationManagementSection.Instructions);
		editor.selectSectionById(AICustomizationManagementSection.McpServers);
		editor.selectSectionById(AICustomizationManagementSection.Instructions, { preserveFocus: true });

		assert.deepStrictEqual({ focused, selected: editor.selectedSection }, {
			focused: [AICustomizationManagementSection.Instructions, AICustomizationManagementSection.McpServers],
			selected: AICustomizationManagementSection.Instructions,
		});
	});

	test('opens a plugin skill when section counts change while it loads', async () => {
		type SectionItem = { readonly id: AICustomizationManagementSection; readonly label: string; readonly description: string; count: number };
		type NavigationEditor = TestableEditor & {
			sectionsList: List<SectionItem>;
			contentNavigationGeneration: number;
			pluginDetailInput: PluginDetailInput | undefined;
			pluginDetailOrigin: { readonly kind: 'section'; readonly section: AICustomizationManagementSection } | undefined;
			openSkillFromPluginDetail(uri: URI): Promise<void>;
			updateSectionCount(section: AICustomizationManagementSection, count: number): void;
		};
		const editor = createTestEditor() as NavigationEditor;
		store.add(editor.editorPreviewDisposables);
		const sections: SectionItem[] = [
			{ id: AICustomizationManagementSection.Plugins, label: 'Plugins', description: '', count: 1 },
			{ id: AICustomizationManagementSection.Skills, label: 'Skills', description: '', count: 1 },
		];
		const sectionsList = store.add(new List<SectionItem>('sections', document.createElement('div'),
			{ getHeight: () => 22, getTemplateId: () => 'section' },
			[{ templateId: 'section', renderTemplate: () => undefined, renderElement() { }, disposeTemplate() { } }],
			{ identityProvider: { getId: section => section.id } }));
		sectionsList.splice(0, 0, sections);
		sectionsList.setSelection([0]);
		store.add(sectionsList.onDidChangeSelection(e => editor.onDidChangeSidebarSelection(e)));

		const pluginUri = URI.file('/plugins/example');
		const skillUri = URI.joinPath(pluginUri, 'skills', 'review', 'SKILL.md');
		const skillDirectoryUri = dirname(skillUri);
		const skillsLoaded = new DeferredPromise<void>();
		const openedSkills: URI[] = [];
		Object.assign(editor, {
			sections,
			sectionsList,
			contentNavigationGeneration: 0,
			sectionContextKey: { set() { } },
			telemetryService: NullTelemetryService,
			pluginListWidget: { focusSearch() { } },
			updateContentVisibility() { editor.contentNavigationGeneration++; },
			listWidget: { setSection: () => skillsLoaded.p },
			itemsModel: {
				whenSectionLoaded: async () => { },
				getItems: () => observableValue('items', [{ uri: skillUri, pluginUri }]),
			},
			openCustomizationItem: async (item: { uri: URI }) => { openedSkills.push(item.uri); },
		});
		editor.selectedSection = AICustomizationManagementSection.Plugins;
		editor.viewMode = 'pluginDetail';
		editor.pluginDetailInput = createHarnessPluginDetailInput(pluginUri, 'Example Plugin');
		editor.pluginDetailOrigin = { kind: 'section', section: AICustomizationManagementSection.Plugins };

		const navigation = editor.openSkillFromPluginDetail(skillDirectoryUri);
		// A re-enabled plugin's skills finish loading, which re-splices the sidebar.
		editor.updateSectionCount(AICustomizationManagementSection.Skills, 2);
		skillsLoaded.complete();
		await navigation;

		assert.deepStrictEqual({
			selectedSection: editor.selectedSection,
			sidebarSelection: sectionsList.getSelectedElements().map(section => section.id),
			openedSkills: openedSkills.map(uri => uri.toString()),
		}, {
			selectedSection: AICustomizationManagementSection.Skills,
			sidebarSelection: [AICustomizationManagementSection.Skills],
			openedSkills: [skillUri.toString()],
		});
	});

	test('opens plugin-provided skills in the owning plugin detail', async () => {
		const editor = createTestEditor();
		const pluginUri = URI.file('/plugins/example');
		const skillUri = URI.joinPath(pluginUri, 'skills', 'review', 'SKILL.md');
		const installed = createHarnessPluginDetailInput(pluginUri, 'Example Plugin');
		editor.pluginListWidget = {
			getInstalledPluginDetailInput: contentUri => isEqual(contentUri, pluginUri) ? installed : undefined,
		};
		editor.selectedSection = AICustomizationManagementSection.Skills;
		editor.viewMode = 'list';
		let opened: PluginDetailInput | undefined;
		editor.showEmbeddedPluginDetail = async item => {
			opened = item;
		};

		await editor.openCustomizationItem({
			id: skillUri.toString(),
			uri: skillUri,
			name: 'Review',
			filename: 'SKILL.md',
			source: AICustomizationSources.plugin,
			promptType: PromptsType.skill,
			disabled: false,
			pluginUri,
		});

		assert.strictEqual(opened, installed);
		editor.editorPreviewDisposables.dispose();
	});

	test('opens a plugin-provided skill itself when the harness doesn\'t report its plugin', async () => {
		const editor = createTestEditor();
		// For example a plugin that VS Code provides to an Agent Host session.
		const pluginUri = URI.file('/plugins/provided');
		const skillUri = URI.joinPath(pluginUri, 'skills', 'review', 'SKILL.md');
		editor.pluginListWidget = { getInstalledPluginDetailInput: () => undefined };
		editor.selectedSection = AICustomizationManagementSection.Skills;
		editor.viewMode = 'list';
		let opened: string | undefined;
		editor.showCustomizationDetail = async uri => {
			opened = uri.toString();
		};

		await editor.openCustomizationItem({
			id: skillUri.toString(),
			uri: skillUri,
			name: 'Review',
			filename: 'SKILL.md',
			source: AICustomizationSources.plugin,
			promptType: PromptsType.skill,
			disabled: false,
			pluginUri,
		});

		assert.strictEqual(opened, skillUri.toString());
		editor.editorPreviewDisposables.dispose();
	});

	test('opens plugin-provided skill content from the owning plugin detail', async () => {
		const editor = createTestEditor();
		const pluginUri = URI.file('/plugins/example');
		const skillUri = URI.joinPath(pluginUri, 'skills', 'review', 'SKILL.md');
		const pluginItem = createHarnessPluginDetailInput(pluginUri, 'Example Plugin');
		let opened: {
			readonly uri: string;
			readonly source: AICustomizationSource;
			readonly isReadOnly: boolean;
			readonly origin: string;
		} | undefined;
		editor.showCustomizationDetail = async (uri, _displayName, _promptType, source, _isWorkspaceFile, isReadOnly, origin) => {
			opened = { uri: uri.toString(), source, isReadOnly, origin: origin.kind };
		};

		await editor.openCustomizationItem({
			id: skillUri.toString(),
			uri: skillUri,
			name: 'Review',
			filename: 'SKILL.md',
			source: AICustomizationSources.plugin,
			promptType: PromptsType.skill,
			disabled: false,
			pluginUri,
		}, {
			kind: 'pluginDetail',
			item: pluginItem,
			origin: { kind: 'section', section: AICustomizationManagementSection.Plugins },
		});

		assert.deepStrictEqual(opened, {
			uri: skillUri.toString(),
			source: AICustomizationSources.plugin,
			isReadOnly: true,
			origin: 'pluginDetail',
		});
		editor.editorPreviewDisposables.dispose();
	});

	test('ignores programmatic open requests for synthetic built-ins without source content', async () => {
		const editor = createTestEditor();
		const builtInUri = URI.from({ scheme: AGENT_BUILTIN_CUSTOMIZATION_SCHEME, path: '/skill/init' });

		await editor.showEmbeddedEditor(
			toAgentHostUri(builtInUri, 'remote'),
			'init',
			PromptsType.skill,
			AICustomizationSources.builtin,
			false,
			true
		);

		assert.deepStrictEqual({
			viewMode: editor.viewMode,
		}, {
			viewMode: 'list',
		});

		editor.editorPreviewDisposables.dispose();
	});

	test('detail pages focus their primary action, then an editor, then the back button without its tooltip', () => {
		const container = $('div');
		document.body.appendChild(container);
		const outside = $('button');
		const header = $('div');
		const backButton = $('button');
		container.append(outside, header);
		const action = (label: string, options: { enabled?: boolean; hidden?: boolean } = {}) => {
			const element = $('a', { tabindex: 0 }, label);
			if (options.hidden) {
				element.style.display = 'none';
			}
			return { element, enabled: options.enabled ?? true, focus: () => element.focus() };
		};
		const primary = action('Migrate');
		const editorContainer = $('div');
		let focusedEditor: string | undefined;
		let hiddenTooltips = 0;
		const backHover = { hide: () => { hiddenTooltips++; } };
		const editor = Object.assign(createTestEditor(), {
			editorMigrationDetailActions: { migrate: undefined as ReturnType<typeof action> | undefined },
			editorActionButton: backButton,
			editorActionButtonHover: backHover,
			embeddedEditor: { focus: () => { focusedEditor = 'embeddedEditor'; } },
			embeddedEditorContainer: editorContainer,
			mcpMigrationDetailActions: { migrate: undefined as ReturnType<typeof action> | undefined },
			embeddedMcpDetail: {
				focusDefinitionEditor: () => { focusedEditor = 'definitionEditor'; return true; },
				setMigratable: () => { },
				setManualReviewReason: () => { },
			},
			mcpDetailBackButton: backButton,
			mcpDetailBackHover: backHover,
			embeddedPluginDetail: { primaryAction: undefined as ReturnType<typeof action> | undefined },
			pluginDetailBackButton: backButton,
			pluginDetailBackHover: backHover,
		});
		const focusFor = (viewMode: TestableEditor['viewMode'], primaryAction: ReturnType<typeof action> | undefined, editorVisible = false) => {
			header.replaceChildren(backButton, ...(primaryAction ? [primaryAction.element] : []));
			editor.editorMigrationDetailActions.migrate = primaryAction;
			editor.mcpMigrationDetailActions.migrate = primaryAction;
			editor.embeddedPluginDetail.primaryAction = primaryAction;
			editorContainer.style.display = editorVisible ? '' : 'none';
			editor.viewMode = viewMode;
			outside.focus();
			focusedEditor = undefined;
			hiddenTooltips = 0;
			editor.focus();
			const active = document.activeElement;
			return { focused: focusedEditor ?? (active === backButton ? 'backButton' : active?.textContent), hiddenTooltips };
		};

		store.add(toDisposable(() => {
			container.remove();
			editor.editorPreviewDisposables.dispose();
		}));
		assert.deepStrictEqual({
			migrationDetail: focusFor('editor', primary),
			hiddenMigrateWithRawEditor: focusFor('editor', action('Hidden', { hidden: true }), true),
			disabledMigrateInPreview: focusFor('editor', action('Disabled', { enabled: false })),
			mcpDetailWithoutPrimaryAction: focusFor('mcpDetail', undefined),
			pluginDetailWithoutPrimaryAction: focusFor('pluginDetail', undefined),
		}, {
			migrationDetail: { focused: 'Migrate', hiddenTooltips: 0 },
			hiddenMigrateWithRawEditor: { focused: 'embeddedEditor', hiddenTooltips: 0 },
			disabledMigrateInPreview: { focused: 'backButton', hiddenTooltips: 1 },
			mcpDetailWithoutPrimaryAction: { focused: 'definitionEditor', hiddenTooltips: 0 },
			pluginDetailWithoutPrimaryAction: { focused: 'backButton', hiddenTooltips: 1 },
		});
	});

	test('uses view-raw copy for true read-only extension content', () => {
		const editor = createTestEditor();
		editor.currentEditingPromptType = PromptsType.agent;
		editor.currentEditingSource = AICustomizationSources.extension;
		editor.currentEditingReadOnly = true;
		editor.editorDisplayMode = 'preview';

		assert.strictEqual(editor.getEditorModeButtonLabel(), 'View Raw');
		assert.strictEqual(editor.getEditorModeButtonTooltip(), 'Show the raw markdown file');

		editor.editorPreviewDisposables.dispose();
	});

	test('clicking a preview field help button opens the managed hover with focus', () => {
		let focused: boolean | undefined;
		const hoverService = {
			setupManagedHover: (): IManagedHover => ({
				dispose() { },
				show(focus?: boolean): void {
					focused = focus;
				},
				hide(): void { },
				update(): void { },
			}),
		} as unknown as IHoverService;
		const editor = createTestEditor(hoverService);
		const container = editor.editorPreviewFrontMatterContainer!;
		document.body.appendChild(container);

		store.add(toDisposable(() => {
			container.remove();
			editor.editorPreviewDisposables.dispose();
		}));
		editor.renderPreviewAttribute(createScalarAttribute('description', 'Helpful text'), PromptsType.agent, Target.VSCode);

		const helpButton = container.querySelector('button.editor-preview-row-help') as HTMLButtonElement | null;
		assert.ok(helpButton);

		helpButton.click();

		assert.strictEqual(focused, true);
	});

	test('hides preview button when structured preview setting is disabled', () => {
		const editor = createTestEditor(undefined, createConfigurationServiceStub({
			[ChatConfiguration.ChatCustomizationsStructuredPreviewEnabled]: false,
		}));
		editor.currentEditingPromptType = PromptsType.agent;
		editor.currentEditingSource = AICustomizationSources.builtin;
		editor.currentEditingReadOnly = false;
		editor.editorDisplayMode = 'preview';

		assert.strictEqual(editor.getEditorModeButtonLabel(), '');
		assert.strictEqual(editor.getEditorModeButtonTooltip(), '');

		editor.editorPreviewDisposables.dispose();
	});

	test('disabling the setting at runtime forces the editor back to raw mode', () => {
		const configurationService = createConfigurationServiceStub() as IConfigurationService & { setValue(key: string, value: unknown): void };
		const editor = createTestEditor(undefined, configurationService);
		editor.viewMode = 'editor';
		editor.currentEditingPromptType = PromptsType.agent;
		editor.editorDisplayMode = 'preview';

		// Sanity: setting is on and file is editable, so label is "Edit" (preview mode).
		assert.strictEqual(editor.getEditorModeButtonLabel(), 'Edit');

		// Flip the setting off and run the change handler.
		configurationService.setValue(ChatConfiguration.ChatCustomizationsStructuredPreviewEnabled, false);
		editor.onStructuredPreviewSettingChanged();

		assert.strictEqual(editor.editorDisplayMode, 'raw');
		assert.strictEqual(editor.getEditorModeButtonLabel(), '');

		editor.editorPreviewDisposables.dispose();
	});

	test('gates all migration categories on the migration setting', () => {
		const welcomePageCalls: ICustomizationMigrationCategorySummary[][] = [];
		const configurationService = createConfigurationServiceStub({
			[ChatConfiguration.ChatCustomizationsMigrationEnabled]: false,
		}) as IConfigurationService & { setValue(key: string, value: unknown): void };
		const editor = createTestEditor(undefined, configurationService);
		editor.customizationsByMigrationCategory = new Map([
			[CustomizationMigrationCategoryId.PromptFiles, [{
				uri: URI.file('/workspace/.github/prompts/prompt.prompt.md'),
				storage: PromptsStorage.local,
				type: PromptsType.prompt,
				source: PromptFileSource.GitHubWorkspace,
			} as MigratableConfiguration]],
			[CustomizationMigrationCategoryId.UserData, [{
				uri: URI.file('/user-data/prompts/legacy.agent.md'),
				storage: PromptsStorage.user,
				type: PromptsType.agent,
				source: PromptFileSource.UserData,
			} as MigratableConfiguration]],
			[CustomizationMigrationCategoryId.ConfiguredLocations, [{
				uri: URI.file('/workspace/custom-skills/release/SKILL.md'),
				storage: PromptsStorage.local,
				type: PromptsType.skill,
				source: PromptFileSource.ConfigWorkspace,
			} as MigratableConfiguration]],
		]);
		editor.welcomePage = {
			setMigrationCategories: categories => welcomePageCalls.push([...categories as readonly ICustomizationMigrationCategorySummary[]]),
		};

		editor.refreshCustomizationMigrationUi();
		configurationService.setValue(ChatConfiguration.ChatCustomizationsMigrationEnabled, true);
		editor.refreshCustomizationMigrationUi();
		configurationService.setValue('chat.agentFilesLocations', { '/workspace/custom-agents': true });
		editor.refreshCustomizationMigrationUi();
		assert.deepStrictEqual(welcomePageCalls.map(categories => categories.map(category => category.id)), [
			[],
			[CustomizationMigrationCategoryId.PromptFiles, CustomizationMigrationCategoryId.UserData],
			[CustomizationMigrationCategoryId.PromptFiles, CustomizationMigrationCategoryId.UserData, CustomizationMigrationCategoryId.ConfiguredLocations],
		]);
		editor.editorPreviewDisposables.dispose();
	});

	test('selects new migration items by default and preserves explicit deselection', () => {
		const editor = createTestEditor(undefined, createConfigurationServiceStub({
			[ChatConfiguration.ChatCustomizationsMigrationEnabled]: true,
		}));
		const first: MigratableConfiguration = {
			uri: URI.file('/workspace/.github/prompts/first.prompt.md'),
			storage: PromptsStorage.local,
			type: PromptsType.prompt,
			source: PromptFileSource.GitHubWorkspace,
		};
		const second: MigratableConfiguration = {
			...first,
			uri: URI.file('/workspace/.github/prompts/second.prompt.md'),
		};
		editor.setCustomizationsToMigrate(new Map([[CustomizationMigrationCategoryId.PromptFiles, [first]]]), new Map());
		const initiallySelected = editor.isCustomizationSelectedForMigration(first);
		editor.setCustomizationSelectedForMigration(first, false);
		editor.setCustomizationsToMigrate(new Map([[CustomizationMigrationCategoryId.PromptFiles, [first, second]]]), new Map());

		assert.deepStrictEqual({
			initiallySelected,
			firstAfterRefresh: editor.isCustomizationSelectedForMigration(first),
			secondAfterRefresh: editor.isCustomizationSelectedForMigration(second),
		}, {
			initiallySelected: true,
			firstAfterRefresh: false,
			secondAfterRefresh: true,
		});
		editor.editorPreviewDisposables.dispose();
	});

	test('persists ignored migration groups and removes them from the dashboard', async () => {
		const editor = createTestEditor(undefined, createConfigurationServiceStub({
			[ChatConfiguration.ChatCustomizationsMigrationEnabled]: true,
		}));
		editor.dialogService = { confirm: async () => ({ confirmed: true }) };
		const prompt: MigratableConfiguration = {
			uri: URI.file('/workspace/.github/prompts/review.prompt.md'),
			storage: PromptsStorage.local,
			type: PromptsType.prompt,
			source: PromptFileSource.GitHubWorkspace,
		};
		editor.setCustomizationsToMigrate(new Map([[CustomizationMigrationCategoryId.PromptFiles, [prompt]]]), new Map());

		await editor.ignoreMigrationCategory(CustomizationMigrationCategoryId.PromptFiles, PromptsStorage.local);
		const overview = editor.getCustomizationMigrationDashboardOverview();

		assert.deepStrictEqual({
			ignored: editor.isMigrationCategoryIgnored(CustomizationMigrationCategoryId.PromptFiles, PromptsStorage.local),
			hasIgnoredGroups: overview.hasIgnoredGroups,
			visibleCategories: overview.scopes.flatMap(scope => scope.categories.map(category => category.id)),
		}, {
			ignored: true,
			hasIgnoredGroups: true,
			visibleCategories: [],
		});
		editor.editorPreviewDisposables.dispose();
	});

	test('guidance is read-only, accessible, and uses existing ignore and restore persistence', async () => {
		const editor = createTestEditor(undefined, createConfigurationServiceStub({
			[ChatConfiguration.ChatCustomizationsMigrationEnabled]: true,
		}));
		store.add(editor.editorPreviewDisposables);
		editor.guidanceMigrations = [
			{ type: CustomizationMigrationType.ChatParticipants, items: [{ id: 'review', name: '@review', sourceLabel: 'Review Extension', storage: PromptsStorage.extension, extensionId: 'example.review' }] },
			{ type: CustomizationMigrationType.ToolSets, items: [{ id: 'tools', name: 'reviewTools', sourceLabel: 'Review Extension', storage: PromptsStorage.extension, extensionId: 'example.review' }] },
		];
		const confirmations: string[] = [];
		editor.dialogService = { confirm: async confirmation => { confirmations.push(confirmation.message); return { confirmed: true }; } };
		editor.quickInputService = { pick: async items => items };
		editor.setCustomizationsToMigrate(new Map(), new Map());
		const initial = editor.getCustomizationMigrationDashboardOverview();
		editor.viewMode = 'migration';
		const dashboard = document.body.appendChild($('div'));
		store.add(toDisposable(() => dashboard.remove()));
		const focused = dashboard.appendChild($('button'));
		editor.migrationDashboard = { element: dashboard, getGuidanceDetailAccessibilityContent: () => undefined };
		focused.focus();
		const accessibleContent = editor.getMigrationAccessibilityContent();
		editor.migrationDashboard = undefined;
		await editor.ignoreMigrationCategory(CustomizationMigrationCategoryId.ChatParticipants, PromptsStorage.extension);
		const ignored = editor.getCustomizationMigrationDashboardOverview();
		await editor.restoreIgnoredMigrationCategories();
		const restored = editor.getCustomizationMigrationDashboardOverview();
		assert.deepStrictEqual({
			groups: initial.scopes.flatMap(scope => scope.categories.map(category => ({
				id: category.id, count: category.count, url: category.learnMoreUrl, destination: category.destinationLabel,
			}))),
			agentMigration: initial.supportsAgentMigration,
			executableCandidates: [...editor.customizationsByMigrationCategory.values()].flat(),
			selectionSize: editor.selectedCustomizationMigrationItems.size,
			accessibleGuidance: accessibleContent?.includes('@review, source Review Extension. Documentation-only migration guidance.'),
			accessibleLinks: accessibleContent?.includes('Learn More: https://code.visualstudio.com/docs/agent-customization/migrate-customizations#_replace-tool-sets'),
			ignoredGroups: ignored.scopes.flatMap(scope => scope.categories.map(category => category.id)),
			hasIgnoredGroups: ignored.hasIgnoredGroups,
			restored: restored.scopes.flatMap(scope => scope.categories.map(category => category.id)),
			restoredIgnoredState: restored.hasIgnoredGroups,
			confirmations,
		}, {
			groups: [
				{ id: CustomizationMigrationCategoryId.ChatParticipants, count: 1, url: 'https://code.visualstudio.com/docs/agent-customization/migrate-customizations#_replace-chat-participants', destination: undefined },
				{ id: CustomizationMigrationCategoryId.ToolSets, count: 1, url: 'https://code.visualstudio.com/docs/agent-customization/migrate-customizations#_replace-tool-sets', destination: undefined },
			],
			agentMigration: false,
			executableCandidates: [],
			selectionSize: 0,
			accessibleGuidance: true,
			accessibleLinks: true,
			ignoredGroups: [CustomizationMigrationCategoryId.ToolSets],
			hasIgnoredGroups: true,
			restored: [CustomizationMigrationCategoryId.ChatParticipants, CustomizationMigrationCategoryId.ToolSets],
			restoredIgnoredState: false,
			confirmations: ['Ignore Chat Participants (Extensions) migrations?'],
		});
	});

	test('preserves a plugin marketplace discovery error alongside valid migration categories', () => {
		const editor = createTestEditor(undefined, createConfigurationServiceStub({
			[ChatConfiguration.ChatCustomizationsMigrationEnabled]: true,
			[ChatConfiguration.PluginMarketplaces]: ['microsoft/vscode-team-kit'],
		}));
		const prompt: MigratableConfiguration = {
			uri: URI.file('/workspace/.github/prompts/review.prompt.md'),
			storage: PromptsStorage.local,
			type: PromptsType.prompt,
			source: PromptFileSource.GitHubWorkspace,
		};
		editor.setCustomizationsToMigrate(
			new Map([[CustomizationMigrationCategoryId.PromptFiles, [prompt]]]),
			new Map(),
			[],
			new Error('Marketplace inventory unavailable'),
		);

		const overview = editor.getCustomizationMigrationDashboardOverview();

		assert.deepStrictEqual({
			categories: overview.scopes.flatMap(scope => scope.categories.map(category => category.id)),
			categoryErrors: overview.categoryErrors,
		}, {
			categories: [CustomizationMigrationCategoryId.PromptFiles],
			categoryErrors: [{
				id: CustomizationMigrationCategoryId.PluginMarketplaces,
				label: 'Couldn\'t load Copilot\'s plugin marketplaces',
				description: 'Check the Copilot connection, then try again.',
			}],
		});
		editor.editorPreviewDisposables.dispose();
	});

	test('defaults workspace file migrations to GitHub folders and preserves a custom selection', () => {
		const editor = createTestEditor(undefined, createConfigurationServiceStub({
			[ChatConfiguration.ChatCustomizationsMigrationEnabled]: true,
		}));
		const prompt: MigratableConfiguration = {
			uri: URI.file('/workspace/.github/prompts/review.prompt.md'),
			storage: PromptsStorage.local,
			type: PromptsType.prompt,
			source: PromptFileSource.GitHubWorkspace,
		};
		const agent: MigratableConfiguration = {
			uri: URI.file('/workspace/custom/reviewer.agent.md'),
			storage: PromptsStorage.local,
			type: PromptsType.agent,
			source: PromptFileSource.ConfigWorkspace,
		};
		const instructions: MigratableConfiguration = {
			uri: URI.file('/workspace/custom/typescript.instructions.md'),
			storage: PromptsStorage.local,
			type: PromptsType.instructions,
			source: PromptFileSource.ConfigWorkspace,
		};
		const customFolder: ICustomizationSourceFolder = {
			uri: URI.file('/workspace/custom/skills'),
			label: 'custom/skills',
			source: AICustomizationSources.local,
		};
		const candidates = new Map<CustomizationMigrationCategoryId, readonly CustomizationMigrationCandidate[]>([
			[CustomizationMigrationCategoryId.PromptFiles, [prompt]],
			[CustomizationMigrationCategoryId.ConfiguredLocations, [agent, instructions]],
		]);
		const createFolders = (folderName: string): readonly ICustomizationSourceFolder[] => [
			{ uri: URI.file(`/workspace/.agents/${folderName}`), label: `.agents/${folderName}`, source: AICustomizationSources.local },
			{ uri: URI.file(`/workspace/.claude/${folderName}`), label: `.claude/${folderName}`, source: AICustomizationSources.local },
			{ uri: URI.file(`/workspace/.github/${folderName}`), label: `.github/${folderName}`, source: AICustomizationSources.local },
		];
		const targetFolders = new Map([
			[PromptsType.skill, createFolders('skills')],
			[PromptsType.agent, createFolders('agents')],
			[PromptsType.instructions, createFolders('instructions')],
		]);

		editor.setCustomizationsToMigrate(candidates, targetFolders);
		const defaultSelections = [...editor.selectedCustomizationMigrationTargets.values()].map(folder => folder.uri.path).sort();
		const skillTargetKey = `${PromptsType.skill}:${PromptsStorage.local}`;
		editor.selectedCustomizationMigrationTargets.set(skillTargetKey, createFolders('skills')[0]);
		editor.setCustomizationsToMigrate(candidates, targetFolders);
		const upgradedAutomaticSelection = editor.selectedCustomizationMigrationTargets.get(skillTargetKey)?.uri.path;
		editor.selectedCustomizationMigrationTargets.set(skillTargetKey, customFolder);
		editor.explicitlySelectedCustomizationMigrationTargets.add(skillTargetKey);
		editor.setCustomizationsToMigrate(candidates, targetFolders);

		assert.deepStrictEqual({
			defaultSelections,
			upgradedAutomaticSelection,
			preservedSelection: editor.selectedCustomizationMigrationTargets.get(`${PromptsType.skill}:${PromptsStorage.local}`)?.uri.path,
		}, {
			defaultSelections: [
				'/workspace/.github/agents',
				'/workspace/.github/instructions',
				'/workspace/.github/skills',
			],
			upgradedAutomaticSelection: '/workspace/.github/skills',
			preservedSelection: '/workspace/custom/skills',
		});
		editor.editorPreviewDisposables.dispose();
	});

	test('labels home-scoped migration destinations with complete tilde paths', () => {
		const editor = createTestEditor();
		const workspacePrompt: MigratableConfiguration = {
			uri: URI.file('/workspace/.github/prompts/review.prompt.md'),
			storage: PromptsStorage.local,
			type: PromptsType.prompt,
			source: PromptFileSource.GitHubWorkspace,
		};
		const userPrompt: MigratableConfiguration = {
			uri: URI.file('/user-data/prompts/review.prompt.md'),
			storage: PromptsStorage.user,
			type: PromptsType.prompt,
			source: PromptFileSource.UserData,
		};
		editor.selectedCustomizationMigrationTargets.set(`${PromptsType.skill}:${PromptsStorage.local}`, {
			uri: URI.file('/workspace/.github/skills'),
			label: '.github',
			source: AICustomizationSources.local,
		});
		editor.selectedCustomizationMigrationTargets.set(`${PromptsType.skill}:${PromptsStorage.user}`, {
			uri: URI.file('/home/test/.copilot/skills'),
			label: '~/.copilot',
			source: AICustomizationSources.user,
		});
		editor.labelService.getUriLabel = () => '~/.copilot/skills';

		assert.deepStrictEqual(editor.getCustomizationMigrationDashboardDestinations([workspacePrompt, userPrompt]), [
			{
				targetType: PromptsType.skill,
				storage: PromptsStorage.local,
				contextLabel: 'Workspace skills',
				label: '.github/skills',
				ariaLabel: 'Change destination for Workspace skills, currently .github/skills',
			},
			{
				targetType: PromptsType.skill,
				storage: PromptsStorage.user,
				contextLabel: 'User skills',
				label: '~/.copilot/skills',
				ariaLabel: 'Change destination for User skills, currently ~/.copilot/skills',
			},
		]);
		editor.editorPreviewDisposables.dispose();
	});

	test('uses the common parent for migration groups with multiple destinations', () => {
		const editor = createTestEditor(undefined, createConfigurationServiceStub({
			[ChatConfiguration.ChatCustomizationsMigrationEnabled]: true,
		}));
		const agent: MigratableConfiguration = {
			uri: URI.file('/user-data/prompts/reviewer.agent.md'),
			storage: PromptsStorage.user,
			type: PromptsType.agent,
			source: PromptFileSource.UserData,
		};
		const instructions: MigratableConfiguration = {
			uri: URI.file('/user-data/prompts/style.instructions.md'),
			storage: PromptsStorage.user,
			type: PromptsType.instructions,
			source: PromptFileSource.UserData,
		};
		editor.setCustomizationsToMigrate(new Map([[CustomizationMigrationCategoryId.UserData, [agent, instructions]]]), new Map());
		editor.selectedCustomizationMigrationTargets.set(`${PromptsType.agent}:${PromptsStorage.user}`, {
			uri: URI.file('/home/test/.agents/agents'),
			label: '~/.agents/agents',
			source: PromptsStorage.user,
		});
		editor.selectedCustomizationMigrationTargets.set(`${PromptsType.instructions}:${PromptsStorage.user}`, {
			uri: URI.file('/home/test/.agents/instructions'),
			label: '~/.agents/instructions',
			source: PromptsStorage.user,
		});
		const category = editor.getCustomizationMigrationDashboardOverview().scopes
			.find(scope => scope.storage === PromptsStorage.user)?.categories
			.find(category => category.id === CustomizationMigrationCategoryId.UserData);

		assert.strictEqual(category?.destinationLabel, '~/.agents');
		editor.editorPreviewDisposables.dispose();
	});

	test('opens the folder picker directly for a single-type migration group', async () => {
		const editor = createTestEditor(undefined, createConfigurationServiceStub({
			[ChatConfiguration.ChatCustomizationsMigrationEnabled]: true,
		}));
		const prompt: MigratableConfiguration = {
			uri: URI.file('/workspace/.github/prompts/review.prompt.md'),
			storage: PromptsStorage.local,
			type: PromptsType.prompt,
			source: PromptFileSource.GitHubWorkspace,
		};
		const targetFolders = new Map([[PromptsType.skill, [{
			uri: URI.file('/workspace/.github/skills'),
			label: 'skills',
			source: PromptsStorage.local,
		}]]]);
		editor.labelService.getUriLabel = (uri, options) => options?.relative ? uri.path.replace('/workspace/', '') : uri.path;
		editor.setCustomizationsToMigrate(new Map([[CustomizationMigrationCategoryId.PromptFiles, [prompt]]]), targetFolders);
		const pickerLabels: string[][] = [];
		editor.quickInputService = {
			pick: async items => {
				pickerLabels.push(items.map(item => item.label));
				return { folder: items[0].folder };
			},
		};
		editor.renderCustomizationMigrationDashboardState = () => { };
		const destinationLabel = editor.getCustomizationMigrationDashboardOverview().scopes
			.find(scope => scope.storage === PromptsStorage.local)?.categories
			.find(category => category.id === CustomizationMigrationCategoryId.PromptFiles)?.destinationLabel;

		await editor.configureCustomizationMigrationLocations(CustomizationMigrationCategoryId.PromptFiles, PromptsStorage.local);

		assert.deepStrictEqual({
			destinationLabel,
			pickerLabels,
		}, {
			destinationLabel: '.github/skills',
			pickerLabels: [['skills', 'Choose another folder...']],
		});
		editor.editorPreviewDisposables.dispose();
	});

	test('offers another folder only after choosing a multi-type migration location', async () => {
		const editor = createTestEditor(undefined, createConfigurationServiceStub({
			[ChatConfiguration.ChatCustomizationsMigrationEnabled]: true,
		}));
		const agent: MigratableConfiguration = {
			uri: URI.file('/user-data/prompts/reviewer.agent.md'),
			storage: PromptsStorage.user,
			type: PromptsType.agent,
			source: PromptFileSource.UserData,
		};
		const instructions: MigratableConfiguration = {
			uri: URI.file('/user-data/prompts/style.instructions.md'),
			storage: PromptsStorage.user,
			type: PromptsType.instructions,
			source: PromptFileSource.UserData,
		};
		const targetFolders = new Map([
			[PromptsType.agent, [{ uri: URI.file('/home/test/.agents/agents'), label: 'agents', source: PromptsStorage.user }]],
			[PromptsType.instructions, [{ uri: URI.file('/home/test/.agents/instructions'), label: 'instructions', source: PromptsStorage.user }]],
		]);
		editor.setCustomizationsToMigrate(new Map([[CustomizationMigrationCategoryId.UserData, [agent, instructions]]]), targetFolders);
		const pickerLabels: string[][] = [];
		editor.quickInputService = {
			pick: async items => {
				pickerLabels.push(items.map(item => item.label));
				return pickerLabels.length === 1 ? { destination: items[0].destination } : { chooseAnother: true };
			},
		};
		editor.fileDialogService = { showOpenDialog: async () => [URI.file('/home/test/custom/agents')] };
		editor.renderCustomizationMigrationDashboardState = () => { };

		await editor.configureCustomizationMigrationLocations(CustomizationMigrationCategoryId.UserData, PromptsStorage.user);

		assert.deepStrictEqual({
			pickerLabels,
			selectedPath: editor.selectedCustomizationMigrationTargets.get(`${PromptsType.agent}:${PromptsStorage.user}`)?.uri.path,
		}, {
			pickerLabels: [
				['User agents', 'User instructions'],
				['agents', 'Choose another folder...'],
			],
			selectedPath: '/home/test/custom/agents',
		});
		editor.editorPreviewDisposables.dispose();
	});

	test('allows choosing an arbitrary migration destination', async () => {
		const editor = createTestEditor();
		editor.customizationMigrationTargetFoldersByType.set(PromptsType.skill, [
			{ uri: URI.file('/workspace/.agents/skills'), label: 'skills', source: PromptsStorage.local },
			{ uri: URI.file('/workspace/.claude/skills'), label: 'skills', source: PromptsStorage.local },
			{ uri: URI.file('/workspace/.github/skills'), label: 'skills', source: PromptsStorage.local },
		]);
		const pickerStates: { labels: readonly string[]; descriptions: readonly (string | undefined)[]; activeFolder: string | undefined }[] = [];
		editor.quickInputService = {
			pick: async (items, options) => {
				pickerStates.push({
					labels: items.map(item => item.label),
					descriptions: items.map(item => item.description),
					activeFolder: options?.activeItem?.folder?.uri.path,
				});
				return pickerStates.length === 1 ? { chooseAnother: true } : undefined;
			},
		};
		editor.fileDialogService = { showOpenDialog: async () => [URI.file('/workspace/custom/skills')] };
		editor.renderCustomizationMigrationDashboardState = () => { };

		const destination: ICustomizationMigrationDashboardDestination = {
			targetType: PromptsType.skill,
			storage: PromptsStorage.local,
			contextLabel: 'Workspace skills',
			label: '.github/skills',
			ariaLabel: 'Change destination for workspace skills',
		};
		await editor.chooseCustomizationMigrationDestination(destination);
		await editor.chooseCustomizationMigrationDestination(destination);

		assert.deepStrictEqual({
			selectedPath: editor.selectedCustomizationMigrationTargets.get(`${PromptsType.skill}:${PromptsStorage.local}`)?.uri.path,
			pickerStates,
		}, {
			selectedPath: '/workspace/custom/skills',
			pickerStates: [
				{
					labels: ['skills', 'skills', 'Choose another folder...'],
					descriptions: ['/workspace/.github/skills (Recommended)', '/workspace/.agents/skills', 'Use a custom migration destination'],
					activeFolder: undefined,
				},
				{
					labels: ['skills', 'skills', '/workspace/custom/skills', 'Choose another folder...'],
					descriptions: ['/workspace/.github/skills (Recommended)', '/workspace/.agents/skills', '/workspace/custom/skills', 'Use a custom migration destination'],
					activeFolder: '/workspace/custom/skills',
				},
			],
		});
		editor.editorPreviewDisposables.dispose();
	});

	test('focuses the current migration destination when reopening the picker', async () => {
		const editor = createTestEditor();
		const currentFolder: ICustomizationSourceFolder = {
			uri: URI.file('/workspace/.agents/skills'),
			label: 'skills',
			source: PromptsStorage.local,
		};
		editor.customizationMigrationTargetFoldersByType.set(PromptsType.skill, [
			{ uri: URI.file('/workspace/.github/skills'), label: 'skills', source: PromptsStorage.local },
			currentFolder,
		]);
		editor.selectedCustomizationMigrationTargets.set(`${PromptsType.skill}:${PromptsStorage.local}`, currentFolder);
		let pickerState: { activeFolder: string | undefined; pickedCount: number } | undefined;
		editor.quickInputService = {
			pick: async (items, options) => {
				pickerState = {
					activeFolder: options?.activeItem?.folder?.uri.path,
					pickedCount: items.filter(item => item.picked).length,
				};
				return undefined;
			},
		};

		await editor.chooseCustomizationMigrationDestination({
			targetType: PromptsType.skill,
			storage: PromptsStorage.local,
			contextLabel: 'Workspace skills',
			label: '.agents/skills',
			ariaLabel: 'Change destination for workspace skills',
		});

		assert.deepStrictEqual(pickerState, {
			activeFolder: '/workspace/.agents/skills',
			pickedCount: 0,
		});
		editor.editorPreviewDisposables.dispose();
	});

	test('offers a custom folder when no default migration destination exists', async () => {
		const editor = createTestEditor(undefined, createConfigurationServiceStub({
			[ChatConfiguration.ChatCustomizationsMigrationEnabled]: true,
		}));
		const prompt: MigratableConfiguration = {
			uri: URI.file('/workspace/.github/prompts/review.prompt.md'),
			storage: PromptsStorage.local,
			type: PromptsType.prompt,
			source: PromptFileSource.GitHubWorkspace,
		};
		const [destination] = editor.getCustomizationMigrationDashboardDestinations([prompt]);
		let pickerLabels: readonly string[] = [];
		editor.quickInputService = {
			pick: async items => {
				pickerLabels = items.map(item => item.label);
				return { chooseAnother: true };
			},
		};
		editor.fileDialogService = { showOpenDialog: async () => [URI.file('/workspace/custom/skills')] };
		editor.renderCustomizationMigrationDashboardState = () => { };

		await editor.chooseCustomizationMigrationDestination(destination);

		assert.deepStrictEqual({
			destination,
			pickerLabels,
			selectedPath: editor.selectedCustomizationMigrationTargets.get(`${PromptsType.skill}:${PromptsStorage.local}`)?.uri.path,
		}, {
			destination: {
				targetType: PromptsType.skill,
				storage: PromptsStorage.local,
				contextLabel: 'Workspace skills',
				label: 'Not configured',
				ariaLabel: 'Configure destination for Workspace skills',
			},
			pickerLabels: ['Choose another folder...'],
			selectedPath: '/workspace/custom/skills',
		});
		editor.editorPreviewDisposables.dispose();
	});

	test('refreshes migration state when the active session changes within one harness', () => {
		const editor = createTestEditor();
		const sessionA = URI.parse('agent-host-test:/session-a');
		const sessionB = URI.parse('agent-host-test:/session-b');
		const refreshedSessions: string[] = [];
		editor.harnessService.activeSessionResource.set(sessionA, undefined);
		editor.refreshCustomizationMigrationInfo = async () => {
			const sessionResource = editor.harnessService.activeSessionResource.get();
			refreshedSessions.push(sessionResource.path);
			editor.customizationsByMigrationCategory = new Map([[
				CustomizationMigrationCategoryId.UserData,
				[{
					uri: URI.file(`/user-data${sessionResource.path}.instructions.md`),
					storage: PromptsStorage.user,
					type: PromptsType.instructions,
					source: PromptFileSource.UserData,
				} as MigratableConfiguration],
			]]);
			editor.customizationMigrationTargetFoldersByType = new Map([[
				PromptsType.instructions,
				[{
					uri: URI.file('/home/test/.test-harness' + sessionResource.path + '/instructions'),
					label: sessionResource.path,
					source: AICustomizationSources.user,
				}],
			]]);
		};

		editor.registerCustomizationMigrationSessionRefresh();
		editor.harnessService.activeSessionResource.set(sessionB, undefined);

		assert.deepStrictEqual({
			refreshedSessions,
			candidatePaths: [...editor.customizationsByMigrationCategory.values()].flat()
				.filter(isFileCustomizationMigrationCandidate)
				.map(candidate => candidate.uri.path),
			destinationPaths: [...editor.customizationMigrationTargetFoldersByType.values()].flat().map(folder => folder.uri.path),
		}, {
			refreshedSessions: ['/session-a', '/session-b'],
			candidatePaths: ['/user-data/session-b.instructions.md'],
			destinationPaths: ['/home/test/.test-harness/session-b/instructions'],
		});
		editor.editorPreviewDisposables.dispose();
	});

	test('refreshes an open MCP detail when an MCP OAuth client secret changes', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const editor = createTestEditor(undefined, createConfigurationServiceStub({
			[ChatConfiguration.ChatCustomizationsMigrationEnabled]: true,
		}));
		store.add(editor.editorPreviewDisposables);
		const onDidChangeSecret = store.add(new Emitter<string>());
		editor.secretStorageService = { onDidChangeSecret: onDidChangeSecret.event };
		editor.renderCustomizationMigrationDashboardState = () => { };
		const sourceUri = URI.file('/workspace/.vscode/mcp.json');
		const server = { storage: PromptsStorage.local, id: 'oauth-secret', name: 'oauth-secret', sourceUri, targetUri: URI.file('/workspace/.mcp.json') } as const;
		let hasSecret = true;
		const computedWithSecret: boolean[] = [];
		editor.customizationMigrationService.computeMigration = async (_session, type) => {
			if (type === CustomizationMigrationType.ChatParticipants || type === CustomizationMigrationType.ToolSets) {
				return { type, items: [] };
			}
			if (type === CustomizationMigrationType.PluginMarketplaces) {
				return { type, candidates: [] };
			}
			if (type !== CustomizationMigrationType.McpServers) {
				return { type, files: [], candidates: [] };
			}
			computedWithSecret.push(hasSecret);
			return {
				type: CustomizationMigrationType.McpServers,
				servers: [],
				candidates: hasSecret ? [] : [{ ...server, type: CustomizationMigrationType.McpServers, projectedConfiguration: { type: McpServerType.REMOTE, url: 'https://example.com/secret/mcp' } }],
				exclusions: hasSecret ? [{ ...server, reason: McpServerCustomizationMigrationFailureReason.OAuthClientSecret, details: ['Client secret is stored in VS Code.'] }] : [],
				discoveryComplete: true,
				coverage: { restrictedByMcpAccess: false, restrictedByCustomizationPolicy: false },
			};
		};
		const detailStates: { readonly migratable?: boolean; readonly reason?: string }[] = [];
		editor.viewMode = 'mcpDetail';
		editor.mcpDetailInput = {
			id: 'oauth-secret',
			name: 'oauth-secret',
			label: 'oauth-secret',
			installState: McpServerInstallState.Installed,
			compatibilityId: 'oauth-secret',
			source: { uri: sourceUri },
		};
		editor.embeddedMcpDetail = {
			setMigratable: migratable => detailStates.push({ migratable }),
			setManualReviewReason: reason => detailStates.push({ reason }),
		};
		editor.mcpListWidget = { setMcpServerMigrationCandidates: () => { } };
		await editor.refreshCustomizationMigrationInfo();
		editor.registerCustomizationMigrationSecretRefresh();

		onDidChangeSecret.fire('unrelated.secret');
		await timeout(10);
		hasSecret = false;
		onDidChangeSecret.fire(mcpOAuthClientSecretStorageKey('https://example.com/secret/mcp', 'confidential-client'));
		await timeout(10);

		assert.deepStrictEqual({ computedWithSecret, detailStates }, {
			computedWithSecret: [true, false],
			detailStates: [
				{ migratable: false },
				{ reason: 'Client secret is stored in VS Code.' },
				{ migratable: true },
				{ reason: undefined },
			],
		});
	}));

	test('suppresses prompt change refreshes only while migration writes are in progress', () => {
		const editor = createTestEditor();
		let refreshCount = 0;
		editor.refreshCustomizationMigrationInfo = async () => {
			refreshCount++;
		};

		editor.customizationMigrationInProgress = true;
		editor.refreshCustomizationMigrationInfoFromPromptChange();
		editor.customizationMigrationWritesInProgress = true;
		editor.refreshCustomizationMigrationInfoFromPromptChange();
		editor.customizationMigrationWritesInProgress = false;
		editor.refreshCustomizationMigrationInfoFromPromptChange();

		assert.strictEqual(refreshCount, 2);
		editor.editorPreviewDisposables.dispose();
	});

	function createMigrationRefreshEditor(compute: (session: URI, token: CancellationToken) => Promise<readonly IMcpServerCustomizationMigrationCandidate[]>, mcpServerMigrationEnabled = true) {
		const editor = createTestEditor(undefined, createConfigurationServiceStub({
			[ChatConfiguration.ChatCustomizationsMigrationEnabled]: mcpServerMigrationEnabled,
		}));
		store.add(editor.editorPreviewDisposables);
		const renders: boolean[] = [];
		const applied: (readonly CustomizationMigrationCandidate[])[] = [];
		editor.renderCustomizationMigrationDashboardState = () => renders.push(editor.customizationMigrationLoading);
		editor.setCustomizationsToMigrate = (candidates, targetFoldersByType) => {
			applied.push([...candidates.values()].flat());
			editor.customizationsByMigrationCategory = candidates;
			editor.customizationMigrationTargetFoldersByType = targetFoldersByType;
			editor.customizationMigrationResultsSettled = true;
			editor.renderCustomizationMigrationDashboardState();
		};
		editor.customizationMigrationService.computeMigration = async (session, type, token = CancellationToken.None) => {
			if (type === CustomizationMigrationType.ChatParticipants || type === CustomizationMigrationType.ToolSets) {
				return { type, items: [] };
			}
			if (type !== CustomizationMigrationType.McpServers) {
				return { type, files: [], candidates: [] };
			}
			return {
				type: CustomizationMigrationType.McpServers,
				servers: [],
				candidates: await compute(session, token),
				exclusions: [],
				discoveryComplete: true,
				coverage: { restrictedByMcpAccess: false, restrictedByCustomizationPolicy: false },
			};
		};
		return { editor, renders, applied };
	}

	test('coalesces migration invalidations and retains settled content during background refresh', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		let computations = 0;
		const { editor, renders, applied } = createMigrationRefreshEditor(async () => {
			computations++;
			return [];
		});
		editor.refreshCustomizationMigrationInfoFromMcpChange();
		editor.refreshCustomizationMigrationInfoFromMcpChange();
		editor.refreshCustomizationMigrationInfoFromPromptChange();
		await editor.refreshCustomizationMigrationInfo();
		const firstBurst = { computations, renders: [...renders], applied: [...applied] };
		editor.refreshCustomizationMigrationInfoFromMcpChange();
		await editor.refreshCustomizationMigrationInfo();
		assert.deepStrictEqual({ firstBurst, computations, renders, applied }, {
			firstBurst: { computations: 1, renders: [true, false], applied: [[]] },
			computations: 2, renders: [true, false, false], applied: [[], []],
		});
	}));

	test('keeps a new context loading when its first refresh is superseded', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const serverA: IMcpServerCustomizationMigrationCandidate = {
			type: CustomizationMigrationType.McpServers,
			storage: PromptsStorage.local,
			id: 'server-a',
			name: 'server-a',
			sourceUri: URI.file('/workspace-a/.vscode/mcp.json'),
			targetUri: URI.file('/workspace-a/.mcp.json'),
			projectedConfiguration: { type: McpServerType.LOCAL, command: 'node' },
		};
		const firstBStarted = new DeferredPromise<void>();
		const secondBStarted = new DeferredPromise<void>();
		const firstBBlocked = new DeferredPromise<void>();
		const secondBBlocked = new DeferredPromise<void>();
		const requests: { session: string; token: CancellationToken }[] = [];
		const { editor, applied } = createMigrationRefreshEditor(async (session, token) => {
			requests.push({ session: session.path, token });
			if (session.path === '/session-a') {
				return [serverA];
			}
			if (requests.filter(request => request.session === '/session-b').length === 1) {
				firstBStarted.complete();
				await raceCancellationError(firstBBlocked.p, token);
			} else {
				secondBStarted.complete();
				await raceCancellationError(secondBBlocked.p, token);
			}
			return [];
		});
		await editor.refreshCustomizationMigrationInfo();
		editor.customizationMigrationTargetFoldersByType.set(PromptsType.agent, [{
			uri: URI.file('/workspace-a/.github/agents'),
			label: '.github/agents',
			source: AICustomizationSources.local,
		}]);

		editor.harnessService.activeSessionResource.set(URI.parse('agent-host-test:/session-b'), undefined);
		const firstB = editor.refreshCustomizationMigrationInfo();
		await firstBStarted.p;
		const secondB = editor.refreshCustomizationMigrationInfo();
		await secondBStarted.p;
		editor.renderCustomizationMigrationDashboardState();
		const pendingState = {
			loading: editor.customizationMigrationLoading,
			settled: editor.customizationMigrationResultsSettled,
			candidates: [...editor.customizationsByMigrationCategory.values()].flat(),
			targetFolders: [...editor.customizationMigrationTargetFoldersByType.values()].flat(),
		};
		firstBBlocked.complete();
		secondBBlocked.complete();
		await Promise.all([firstB, secondB]);

		assert.deepStrictEqual({
			firstBCancelled: requests[1].token.isCancellationRequested,
			sessions: requests.map(request => request.session),
			pendingState,
			applied,
		}, {
			firstBCancelled: true,
			sessions: ['/session-a', '/session-b', '/session-b'],
			pendingState: { loading: true, settled: false, candidates: [], targetFolders: [] },
			applied: [[serverA], []],
		});
	}));

	test('does not show loading when refreshing a settled empty context', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const { editor, renders, applied } = createMigrationRefreshEditor(async () => [], false);

		await editor.refreshCustomizationMigrationInfo();
		await editor.refreshCustomizationMigrationInfo();

		assert.deepStrictEqual({
			settled: editor.customizationMigrationResultsSettled,
			renders,
			applied,
		}, {
			settled: true,
			renders: [true, false, false],
			applied: [[], []],
		});
	}));

	test('cancels superseded migration work before applying the new session result', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const firstStarted = new DeferredPromise<void>();
		const blocked = new DeferredPromise<void>();
		const requests: { session: string; token: CancellationToken }[] = [];
		const { editor, applied } = createMigrationRefreshEditor(async (session, token) => {
			requests.push({ session: session.path, token });
			if (requests.length === 1) {
				firstStarted.complete();
				await raceCancellationError(blocked.p, token);
			}
			return [];
		});
		const first = editor.refreshCustomizationMigrationInfo();
		await firstStarted.p;
		editor.harnessService.activeSessionResource.set(URI.parse('agent-host-test:/session-b'), undefined);
		const second = editor.refreshCustomizationMigrationInfo();
		const firstCancelled = requests[0].token.isCancellationRequested;
		// Release an uncooperative provider as well, so a cancellation regression cannot hang the test.
		blocked.complete();
		await Promise.all([first, second]);
		assert.deepStrictEqual({ firstCancelled, sessions: requests.map(request => request.session), applied }, {
			firstCancelled: true, sessions: ['/session-a', '/session-b'], applied: [[]],
		});
	}));

	test('cancels queued migration work on close and allows a later refresh', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		let computations = 0;
		const { editor, applied } = createMigrationRefreshEditor(async () => {
			computations++;
			return [];
		});
		const pending = editor.refreshCustomizationMigrationInfo();
		editor.cancelCustomizationMigrationRefresh();
		await pending;
		const beforeReopen = computations;
		await editor.refreshCustomizationMigrationInfo();
		assert.deepStrictEqual({ beforeReopen, computations, applied }, {
			beforeReopen: 0, computations: 1, applied: [[]],
		});
	}));

	test('disposal cancels in-flight migration work without applying a result', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const started = new DeferredPromise<void>();
		const blocked = new DeferredPromise<void>();
		let requestToken: CancellationToken = CancellationToken.None;
		const { editor, applied } = createMigrationRefreshEditor(async (_session, token) => {
			requestToken = token;
			started.complete();
			await blocked.p;
			return [];
		});
		const pending = editor.refreshCustomizationMigrationInfo();
		await started.p;
		editor.editorPreviewDisposables.dispose();
		blocked.complete();
		await pending;
		await timeout(0);
		assert.deepStrictEqual({ cancelled: requestToken.isCancellationRequested, applied }, { cancelled: true, applied: [] });
	}));

	test('passes cancellation through file migration and destination discovery', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const folderStarted = new DeferredPromise<void>();
		const blocked = new DeferredPromise<void>();
		const migrationTokens: CancellationToken[] = [];
		const folderTokens: CancellationToken[] = [];
		const { editor, applied } = createMigrationRefreshEditor(async () => []);
		const candidate: MigratableConfiguration = {
			uri: URI.file('/user-data/reviewer.agent.md'),
			type: PromptsType.agent,
			storage: PromptsStorage.user,
			source: PromptFileSource.UserData,
		};
		editor.configurationService = createConfigurationServiceStub({
			[ChatConfiguration.ChatCustomizationsMigrationEnabled]: true,
		});
		editor.customizationMigrationService.computeMigration = async (_session, type, token = CancellationToken.None) => {
			migrationTokens.push(token);
			switch (type) {
				case CustomizationMigrationType.ChatParticipants:
				case CustomizationMigrationType.ToolSets:
					return { type, items: [] };
				case CustomizationMigrationType.UserData:
					return { type, files: [candidate.uri], candidates: [candidate] };
				case CustomizationMigrationType.McpServers:
					return {
						type,
						servers: [],
						candidates: [],
						exclusions: [],
						discoveryComplete: true,
						coverage: { restrictedByMcpAccess: false, restrictedByCustomizationPolicy: false },
					};
				case CustomizationMigrationType.PluginMarketplaces:
					return { type, candidates: [] };
				default:
					return { type, files: [], candidates: [] };
			}
		};
		editor.harnessService.findHarnessById = () => ({
			id: 'agent-host-copilotcli',
			label: 'Copilot',
			icon: Codicon.copilot,
			itemProvider: {
				onDidChange: Event.None,
				provideChatSessionCustomizations: async () => [],
				provideSourceFolders: async (_session, _type, token) => {
					folderTokens.push(token);
					if (folderTokens.length === 1) {
						folderStarted.complete();
						await raceCancellationError(blocked.p, token);
					}
					return [];
				},
			},
		});

		const first = editor.refreshCustomizationMigrationInfo();
		await folderStarted.p;
		const second = editor.refreshCustomizationMigrationInfo();
		const firstCancelled = folderTokens[0].isCancellationRequested;
		blocked.complete();
		await Promise.all([first, second]);
		assert.deepStrictEqual({
			firstCancelled,
			migrationRequests: migrationTokens.length,
			folderRequests: folderTokens.length,
			sameTokens: migrationTokens.every(token => folderTokens.includes(token)),
			applied,
		}, {
			firstCancelled: true, migrationRequests: 12, folderRequests: 2, sameTokens: true, applied: [[candidate]],
		});
	}));

	test('reports migration computation errors and allows retry', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		let computations = 0;
		const expectedError = new Error('Migration discovery failed');
		const { editor, applied } = createMigrationRefreshEditor(async () => {
			if (++computations === 1) {
				throw expectedError;
			}
			return [];
		});
		const errors: Error[] = [];
		const originalErrorHandler = errorHandler.getUnexpectedErrorHandler();
		setUnexpectedErrorHandler(error => errors.push(error));
		try {
			await editor.refreshCustomizationMigrationInfo();
			const failed = { message: editor.customizationMigrationLoadError, applied: applied.length };
			await editor.refreshCustomizationMigrationInfo();
			assert.deepStrictEqual({ failed, errors, computations, message: editor.customizationMigrationLoadError, applied }, {
				failed: { message: expectedError.message, applied: 0 },
				errors: [expectedError], computations: 2, message: undefined, applied: [[]],
			});
		} finally {
			setUnexpectedErrorHandler(originalErrorHandler);
		}
	}));

	test('disables migration while another migration is in progress', () => {
		const editor = createTestEditor(undefined, createConfigurationServiceStub({
			[ChatConfiguration.ChatCustomizationsMigrationEnabled]: true,
		}));
		const customization: MigratableConfiguration = {
			uri: URI.file('/user-data/prompts/reviewer.agent.md'),
			storage: PromptsStorage.user,
			type: PromptsType.agent,
			source: PromptFileSource.UserData,
		};
		editor.setCustomizationsToMigrate(new Map([[CustomizationMigrationCategoryId.UserData, [customization]]]), new Map());

		editor.customizationMigrationInProgress = true;
		const category = editor.getCustomizationMigrationDashboardOverview().scopes
			.flatMap(scope => scope.categories)
			.find(category => category.id === CustomizationMigrationCategoryId.UserData);

		assert.strictEqual(category?.migrateDisabled, true);
		editor.editorPreviewDisposables.dispose();
	});

	test('clears only configured location settings unused after the requested migrations', () => {
		const category = getCustomizationMigrationCategory(CustomizationMigrationCategoryId.ConfiguredLocations);
		const agentSettingId = 'chat.agentFilesLocations';
		const instructionsSettingId = 'chat.instructionsFilesLocations';
		const editor = createTestEditor(undefined, createConfigurationServiceStub({
			[ChatConfiguration.ChatCustomizationsMigrationEnabled]: true,
			[agentSettingId]: { '/custom/agents': true },
			[instructionsSettingId]: { '/custom/instructions': true },
		}));
		const customizations: MigratableConfiguration[] = [
			{
				uri: URI.file('/custom/reviewer.agent.md'),
				storage: PromptsStorage.user,
				type: PromptsType.agent,
				source: PromptFileSource.UserData,
			},
			{
				uri: URI.file('/custom/style.instructions.md'),
				storage: PromptsStorage.user,
				type: PromptsType.instructions,
				source: PromptFileSource.UserData,
			},
		];
		editor.setCustomizationsToMigrate(new Map([[category.id, customizations]]), new Map());

		assert.deepStrictEqual({
			all: editor.getConfiguredLocationSettingsToClear(category, customizations),
			instructionsOnly: editor.getConfiguredLocationSettingsToClear(category, [customizations[1]]),
		}, {
			all: [agentSettingId, instructionsSettingId],
			instructionsOnly: [instructionsSettingId],
		});
		editor.editorPreviewDisposables.dispose();
	});

	test('clears each configured location setting without changing its target', async () => {
		const updates: [string, unknown][] = [];
		const editor = createTestEditor(undefined, {
			updateValue: async (key: string, value: unknown) => { updates.push([key, value]); },
		} as unknown as IConfigurationService);

		await editor.clearConfiguredLocationSettings([
			'chat.agentFilesLocations',
			'chat.modeFilesLocations',
		]);

		assert.deepStrictEqual(updates, [
			['chat.agentFilesLocations', undefined],
			['chat.modeFilesLocations', undefined],
		]);
		editor.editorPreviewDisposables.dispose();
	});

	test('migration confirmations omit per-item source and destination paths', async () => {
		const editor = createTestEditor(undefined, createConfigurationServiceStub({
			[ChatConfiguration.ChatCustomizationsMigrationEnabled]: true,
		}));
		const prompt: MigratableConfiguration = {
			uri: URI.file('/workspace/.github/prompts/review.prompt.md'),
			storage: PromptsStorage.local,
			type: PromptsType.prompt,
			source: PromptFileSource.GitHubWorkspace,
			name: 'Review',
		};
		const server: IMcpServerCustomizationMigrationCandidate = {
			type: CustomizationMigrationType.McpServers,
			storage: PromptsStorage.local,
			id: 'server',
			name: 'Server',
			sourceUri: URI.file('/workspace/.vscode/mcp.json'),
			targetUri: URI.file('/workspace/.mcp.json'),
			projectedConfiguration: { type: McpServerType.LOCAL, command: 'node' },
		};
		editor.selectedCustomizationMigrationTargets.set(`${PromptsType.skill}:${PromptsStorage.local}`, {
			uri: URI.file('/workspace/.github/skills'),
			label: '.github/skills',
			source: PromptsStorage.local,
		});
		const confirmations: IConfirmation[] = [];
		editor.dialogService = {
			confirm: async confirmation => {
				confirmations.push(confirmation);
				return { confirmed: false };
			},
		};

		await editor.migrateSelectedCustomizations(getCustomizationMigrationCategory(CustomizationMigrationCategoryId.PromptFiles), [prompt]);
		await editor.migrateSelectedCustomizations(getCustomizationMigrationCategory(CustomizationMigrationCategoryId.McpServers), [server]);

		assert.deepStrictEqual(confirmations, [
			{
				type: 'question',
				message: 'Convert prompt files to skills?',
				detail: 'This converts 1 workspace prompt files into skills.\n\nUnsupported prompt-only headers are removed. Converted skills set disable-model-invocation: true, so the agent will not load them automatically; invoke them manually with /name.',
				primaryButton: 'Convert to Skills',
				checkbox: {
					label: 'Delete original prompt files after migration',
					checked: true,
				},
			},
			{
				type: 'question',
				message: 'Migrate 1 MCP server to .mcp.json?',
				detail: 'Eligible entries are removed from .vscode/mcp.json after they are written and verified in .mcp.json. Entries that cannot be migrated stay in place.',
				primaryButton: 'Migrate',
			},
		]);
		editor.editorPreviewDisposables.dispose();
	});

	test('confirms and executes selected MCP migration candidates', async () => {
		const editor = createTestEditor(undefined, createConfigurationServiceStub({
			[ChatConfiguration.ChatCustomizationsMigrationEnabled]: true,
		}));
		const server: IMcpServerCustomizationMigrationCandidate = {
			type: CustomizationMigrationType.McpServers,
			storage: PromptsStorage.local,
			id: 'mcp.config.ws0.server',
			name: 'server',
			sourceUri: URI.file('/workspace/.vscode/mcp.json'),
			targetUri: URI.file('/workspace/.mcp.json'),
			projectedConfiguration: { type: McpServerType.LOCAL, command: 'node' },
		};
		const migrated: IMcpServerCustomizationMigrationCandidate[][] = [];
		const notifications: string[] = [];
		let dashboardShown = 0;
		editor.showCustomizationMigrationDashboard = () => dashboardShown++;
		editor.dialogService = { confirm: async () => ({ confirmed: true }) };
		editor.customizationMigrationService = {
			migrateMcpServers: async (_sessionResource, candidates) => {
				migrated.push([...candidates]);
				return { migratedCount: candidates.length, failures: [] };
			},
			migratePluginMarketplaces: async () => ({ migratedCount: 0, failures: [] }),
		};
		editor.notificationService = {
			error: message => notifications.push(`error:${message}`),
			info: message => notifications.push(`info:${message}`),
			warn: message => notifications.push(`warn:${message}`),
		};
		editor.setCustomizationsToMigrate(new Map([[CustomizationMigrationCategoryId.McpServers, [server]]]), new Map());
		editor.refreshCustomizationMigrationInfo = async () => {
			editor.setCustomizationsToMigrate(new Map([[CustomizationMigrationCategoryId.McpServers, [server]]]), new Map());
		};

		await editor.migrateSelectedCustomizations(getCustomizationMigrationCategory(CustomizationMigrationCategoryId.McpServers), [server]);

		assert.deepStrictEqual({
			migrated,
			notifications,
			dashboardShown,
			inProgress: editor.customizationMigrationInProgress,
			writesInProgress: editor.customizationMigrationWritesInProgress,
			remainingCandidates: editor.getMigrationCandidates(getCustomizationMigrationCategory(CustomizationMigrationCategoryId.McpServers)),
		}, {
			migrated: [[server]],
			notifications: ['info:Migrated 1 MCP server.'],
			dashboardShown: 1,
			inProgress: false,
			writesInProgress: false,
			remainingCandidates: [],
		});
		editor.editorPreviewDisposables.dispose();
	});

	test('confirms MCP servers without registry updates like servers without removed properties', async () => {
		const editor = createTestEditor(undefined, createConfigurationServiceStub({
			[ChatConfiguration.ChatCustomizationsMigrationEnabled]: true,
		}));
		const server: IMcpServerCustomizationMigrationCandidate = {
			type: CustomizationMigrationType.McpServers,
			storage: PromptsStorage.local,
			id: 'mcp.config.ws0.server',
			name: 'server',
			sourceUri: URI.file('/workspace/.vscode/mcp.json'),
			targetUri: URI.file('/workspace/.mcp.json'),
			projectedConfiguration: { type: McpServerType.LOCAL, command: 'node' },
		};
		const confirmations: IConfirmation[] = [];
		editor.dialogService = {
			confirm: async confirmation => {
				confirmations.push(confirmation);
				return { confirmed: false };
			},
		};

		const category = getCustomizationMigrationCategory(CustomizationMigrationCategoryId.McpServers);
		for (const removedProperties of [{ gallery: false }, { version: '1.0.0' }, { gallery: false, version: '1.0.0' }]) {
			await editor.migrateSelectedCustomizations(category, [{ ...server, removedProperties }]);
		}

		const confirmation: IConfirmation = {
			type: 'question',
			message: 'Migrate 1 MCP server to .mcp.json?',
			detail: 'Eligible entries are removed from .vscode/mcp.json after they are written and verified in .mcp.json. Entries that cannot be migrated stay in place.',
			primaryButton: 'Migrate',
		};
		assert.deepStrictEqual(confirmations, [confirmation, confirmation, confirmation]);
		editor.editorPreviewDisposables.dispose();
	});

	for (const confirmed of [false, true]) {
		test(`${confirmed ? 'executes' : 'cancels'} MCP property removals only after a warning confirmation`, async () => {
			const editor = createTestEditor(undefined, createConfigurationServiceStub({
				[ChatConfiguration.ChatCustomizationsMigrationEnabled]: true,
			}));
			const server: IMcpServerCustomizationMigrationCandidate = {
				type: CustomizationMigrationType.McpServers,
				storage: PromptsStorage.local,
				id: 'mcp.config.ws0.server',
				name: 'server',
				sourceUri: URI.file('/workspace/.vscode/mcp.json'),
				targetUri: URI.file('/workspace/.mcp.json'),
				projectedConfiguration: { type: McpServerType.LOCAL, command: 'node' },
				removedProperties: { gallery: true, version: '1', dev: {}, sandboxEnabled: true },
			};
			const confirmations: IConfirmation[] = [];
			const calls: string[] = [];
			editor.dialogService = {
				confirm: async confirmation => {
					confirmations.push(confirmation);
					calls.push('confirm');
					return { confirmed };
				},
			};
			editor.customizationMigrationService = {
				migrateMcpServers: async () => {
					calls.push('migrate');
					return { migratedCount: 1, failures: [] };
				},
				migratePluginMarketplaces: async () => ({ migratedCount: 0, failures: [] }),
			};
			editor.notificationService = {
				error: () => calls.push('error'),
				warn: () => calls.push('warn'),
				info: () => calls.push('info'),
			};
			editor.showCustomizationMigrationDashboard = () => { };
			editor.refreshCustomizationMigrationInfo = async () => { };
			const category = getCustomizationMigrationCategory(CustomizationMigrationCategoryId.McpServers);
			const confirmation = category.getConfirmation([server], 'Copilot');
			await editor.migrateSelectedCustomizations(category, [server]);

			assert.deepStrictEqual({
				calls,
				confirmations,
				inProgress: editor.customizationMigrationInProgress,
				writesInProgress: editor.customizationMigrationWritesInProgress,
			}, {
				calls: confirmed ? ['confirm', 'migrate', 'info'] : ['confirm'],
				confirmations: [{
					type: 'warning',
					...confirmation,
				}],
				inProgress: false,
				writesInProgress: false,
			});
			editor.editorPreviewDisposables.dispose();
		});
	}

	test('copies plugin marketplaces after confirmation and returns to the dashboard', async () => {
		const configurationService = createConfigurationServiceStub({
			[ChatConfiguration.ChatCustomizationsMigrationEnabled]: true,
			[ChatConfiguration.PluginMarketplaces]: ['microsoft/vscode-team-kit'],
		});
		configurationService.inspectValues.applicationValue = ['microsoft/vscode-team-kit'];
		const editor = createTestEditor(undefined, configurationService);
		const marketplace: IPluginMarketplaceCustomizationMigrationCandidate = {
			type: CustomizationMigrationType.PluginMarketplaces,
			storage: PromptsStorage.user,
			name: 'microsoft/vscode-team-kit',
			source: 'microsoft/vscode-team-kit',
			canonicalId: 'https://github.com/microsoft/vscode-team-kit.git',
		};
		editor.setCustomizationsToMigrate(new Map([[CustomizationMigrationCategoryId.PluginMarketplaces, [marketplace]]]), new Map());
		const confirmations: IConfirmation[] = [];
		editor.dialogService = {
			confirm: async confirmation => {
				confirmations.push(confirmation);
				return { confirmed: true };
			},
		};
		const progressEvents: string[] = [];
		const progressOptions: {
			readonly location: ProgressLocation | string;
			readonly telemetry: NotificationTelemetry | undefined;
			readonly title: string | undefined;
			readonly cancellable: boolean | string | undefined;
			readonly activeCategory: CustomizationMigrationCategoryId | undefined;
		}[] = [];
		editor.progressService = {
			_serviceBrand: undefined,
			async withProgress(options, task) {
				progressOptions.push({
					location: options.location,
					telemetry: options.telemetry,
					title: typeof options.title === 'string' ? options.title : undefined,
					cancellable: options.cancellable,
					activeCategory: editor.activeCustomizationMigration?.categoryId,
				});
				progressEvents.push('progress:start');
				try {
					return await task(Progress.None);
				} finally {
					progressEvents.push('progress:end');
				}
			},
		};
		const migrated: IPluginMarketplaceCustomizationMigrationCandidate[][] = [];
		editor.customizationMigrationService = {
			migrateMcpServers: async () => ({ migratedCount: 0, failures: [] }),
			migratePluginMarketplaces: async (_sessionResource, candidates) => {
				progressEvents.push('migration');
				migrated.push([...candidates]);
				return { migratedCount: 1, failures: [] };
			},
		};
		editor.refreshCustomizationMigrationInfo = async () => {
			progressEvents.push(`refresh:${editor.activeCustomizationMigration?.categoryId}`);
		};
		let dashboardShown = 0;
		editor.showCustomizationMigrationDashboard = () => dashboardShown++;
		const notifications: string[] = [];
		editor.notificationService.info = message => notifications.push(message);
		const migrationCompleted: unknown[][] = [];
		editor.customizationMigrationTelemetryService.migrationCompleted = (...args) => migrationCompleted.push(args);
		editor.migrationFlowId = 'migration-flow-id';

		await editor.migrateSelectedCustomizations(getCustomizationMigrationCategory(CustomizationMigrationCategoryId.PluginMarketplaces), [marketplace]);

		assert.deepStrictEqual({
			confirmations,
			migrated,
			migrationCompleted,
			notifications,
			dashboardShown,
			progressOptions,
			progressEvents,
			activeMigration: editor.activeCustomizationMigration,
			remainingCandidates: editor.getMigrationCandidates(getCustomizationMigrationCategory(CustomizationMigrationCategoryId.PluginMarketplaces)),
		}, {
			confirmations: [{
				type: 'question',
				message: 'Migrate 1 plugin marketplace to Copilot?',
				detail: 'This adds the marketplace to Copilot. The Local agent will keep using the existing VS Code setting.',
				primaryButton: 'Migrate',
			}],
			migrated: [[marketplace]],
			migrationCompleted: [[CustomizationMigrationType.PluginMarketplaces, 1, 1, 0, [], 'migration-flow-id']],
			notifications: ['Migrated 1 plugin marketplace to Copilot.'],
			dashboardShown: 1,
			progressOptions: [{
				location: ProgressLocation.Notification,
				telemetry: NotificationTelemetryId.CustomizationMigration,
				title: 'Migrating 1 plugin marketplace...',
				cancellable: false,
				activeCategory: CustomizationMigrationCategoryId.PluginMarketplaces,
			}],
			progressEvents: [
				'progress:start',
				'migration',
				'refresh:pluginMarketplaces',
				'progress:end',
			],
			activeMigration: undefined,
			remainingCandidates: [],
		});
		editor.editorPreviewDisposables.dispose();
	});

	test('keeps migration hint attribution within its originating flow', async () => {
		const editor = createTestEditor(undefined, createConfigurationServiceStub({
			[ChatConfiguration.ChatCustomizationsMigrationEnabled]: true,
		}));
		let dashboardShown = 0;
		editor.refreshCustomizationMigrationInfo = async () => { };
		editor.showCustomizationMigrationDashboard = () => { dashboardShown++; };

		await editor.startCustomizationMigration(CustomizationMigrationCategoryId.PromptFiles, 'migration-flow-id');
		const attributedMigrationFlowId = editor.migrationFlowId;
		await editor.startCustomizationMigration(CustomizationMigrationCategoryId.McpServers);

		assert.deepStrictEqual({
			dashboardShown,
			attributedMigrationFlowId,
			resetMigrationFlowId: editor.migrationFlowId,
		}, {
			dashboardShown: 2,
			attributedMigrationFlowId: 'migration-flow-id',
			resetMigrationFlowId: undefined,
		});
		editor.editorPreviewDisposables.dispose();
	});

	test('returns to the migration homepage after a successful file migration', async () => {
		const editor = createTestEditor(undefined, createConfigurationServiceStub({
			[ChatConfiguration.ChatCustomizationsMigrationEnabled]: true,
		}));
		const prompt: MigratableConfiguration = {
			uri: URI.file('/workspace/.github/prompts/review.prompt.md'),
			storage: PromptsStorage.local,
			type: PromptsType.prompt,
			source: PromptFileSource.GitHubWorkspace,
		};
		editor.setCustomizationsToMigrate(new Map([[CustomizationMigrationCategoryId.PromptFiles, [prompt]]]), new Map());
		editor.selectedCustomizationMigrationTargets.set(`${PromptsType.skill}:${PromptsStorage.local}`, {
			uri: URI.file('/workspace/.github/skills'),
			label: '.github',
			source: PromptsStorage.local,
		});
		const confirmations: IConfirmation[] = [];
		editor.dialogService = {
			confirm: async confirmation => {
				confirmations.push(confirmation);
				return { confirmed: true };
			},
		};
		editor.runCustomizationMigration = async () => {
			editor.migrationFlowId = 'new-migration-flow-id';
			return {
				migratedCount: 1,
				failedCustomizationFileNames: [],
				failureReasons: [],
				nameConflicts: [],
				failures: [],
				unsupportedHeaderKeys: [],
				migratedCustomizations: [{ uri: URI.file('/workspace/.github/skills/review/SKILL.md'), type: PromptsType.skill }],
				migratedSources: [{ uri: prompt.uri, storage: prompt.storage }],
			};
		};
		editor.refreshCustomizationMigrationInfo = async () => {
			editor.setCustomizationsToMigrate(new Map([[CustomizationMigrationCategoryId.PromptFiles, [prompt]]]), new Map());
		};
		let dashboardShown = 0;
		editor.showCustomizationMigrationDashboard = () => dashboardShown++;
		editor.migrationFlowId = 'migration-flow-id';
		const migrationCompleted: unknown[][] = [];
		editor.customizationMigrationTelemetryService.migrationCompleted = (...args) => migrationCompleted.push(args);
		const notifications: string[] = [];
		editor.notificationService.info = message => notifications.push(message);

		await editor.migrateSelectedCustomizations(getCustomizationMigrationCategory(CustomizationMigrationCategoryId.PromptFiles), [prompt]);

		assert.deepStrictEqual({
			dashboardShown,
			migrationCompleted,
			notifications,
			confirmationDetails: confirmations.map(confirmation => confirmation.detail),
			remainingCandidates: editor.getMigrationCandidates(getCustomizationMigrationCategory(CustomizationMigrationCategoryId.PromptFiles)),
		}, {
			dashboardShown: 1,
			migrationCompleted: [[CustomizationMigrationType.PromptFiles, 1, 1, 0, [], 'migration-flow-id']],
			notifications: ['Converted 1 prompt files to skills.'],
			confirmationDetails: [
				'This converts 1 workspace prompt files into skills.\n\nUnsupported prompt-only headers are removed. Converted skills set disable-model-invocation: true, so the agent will not load them automatically; invoke them manually with /name.',
			],
			remainingCandidates: [],
		});
		editor.editorPreviewDisposables.dispose();
	});

	test('explains file migration name conflicts in the error notification', async () => {
		const editor = createTestEditor(undefined, createConfigurationServiceStub({
			[ChatConfiguration.ChatCustomizationsMigrationEnabled]: true,
		}));
		const prompt: MigratableConfiguration = {
			uri: URI.file('/workspace/.github/prompts/existing-target-test.prompt.md'),
			storage: PromptsStorage.local,
			type: PromptsType.prompt,
			source: PromptFileSource.GitHubWorkspace,
		};
		const targetUri = URI.file('/workspace/.github/skills/existing-target-test');
		editor.setCustomizationsToMigrate(new Map([[CustomizationMigrationCategoryId.PromptFiles, [prompt]]]), new Map());
		editor.selectedCustomizationMigrationTargets.set(`${PromptsType.skill}:${PromptsStorage.local}`, {
			uri: URI.file('/workspace/.github/skills'),
			label: '.github',
			source: PromptsStorage.local,
		});
		editor.dialogService = { confirm: async () => ({ confirmed: true }) };
		editor.runCustomizationMigration = async () => ({
			migratedCount: 0,
			failedCustomizationFileNames: ['existing-target-test.prompt.md'],
			failureReasons: [FileCustomizationMigrationFailureReason.TargetAlreadyExists],
			nameConflicts: [{ sourceFileName: 'existing-target-test.prompt.md', targetUri }],
			failures: [{
				sourceUri: prompt.uri,
				sourceFileName: 'existing-target-test.prompt.md',
				reasons: [FileCustomizationMigrationFailureReason.TargetAlreadyExists],
			}],
			unsupportedHeaderKeys: [],
			migratedCustomizations: [],
			migratedSources: [],
		});
		const notifications: string[] = [];
		editor.notificationService.error = message => notifications.push(message);

		await editor.migrateSelectedCustomizations(getCustomizationMigrationCategory(CustomizationMigrationCategoryId.PromptFiles), [prompt]);

		assert.deepStrictEqual(notifications, [
			'Could not migrate existing-target-test.prompt.md because a customization already exists at /workspace/.github/skills/existing-target-test. Rename or remove the existing customization, then try again.',
		]);
		editor.editorPreviewDisposables.dispose();
	});

	test('reports unrelated failures with the same basename as a name conflict', async () => {
		const editor = createTestEditor(undefined, createConfigurationServiceStub({
			[ChatConfiguration.ChatCustomizationsMigrationEnabled]: true,
		}));
		const conflictPrompt: MigratableConfiguration = {
			uri: URI.file('/workspace-a/.github/prompts/review.prompt.md'),
			storage: PromptsStorage.local,
			type: PromptsType.prompt,
			source: PromptFileSource.GitHubWorkspace,
		};
		const unreadablePrompt: MigratableConfiguration = {
			uri: URI.file('/workspace-b/.github/prompts/review.prompt.md'),
			storage: PromptsStorage.local,
			type: PromptsType.prompt,
			source: PromptFileSource.GitHubWorkspace,
		};
		const targetUri = URI.file('/workspace-a/.github/skills/review');
		editor.setCustomizationsToMigrate(new Map([[CustomizationMigrationCategoryId.PromptFiles, [conflictPrompt, unreadablePrompt]]]), new Map());
		editor.selectedCustomizationMigrationTargets.set(`${PromptsType.skill}:${PromptsStorage.local}`, {
			uri: URI.file('/workspace-a/.github/skills'),
			label: '.github',
			source: PromptsStorage.local,
		});
		editor.dialogService = { confirm: async () => ({ confirmed: true }) };
		editor.runCustomizationMigration = async () => ({
			migratedCount: 0,
			failedCustomizationFileNames: ['review.prompt.md', 'review.prompt.md'],
			failureReasons: [
				FileCustomizationMigrationFailureReason.TargetAlreadyExists,
				FileCustomizationMigrationFailureReason.SourceReadFailed,
			],
			nameConflicts: [{ sourceFileName: 'review.prompt.md', targetUri }],
			failures: [
				{
					sourceUri: conflictPrompt.uri,
					sourceFileName: 'review.prompt.md',
					reasons: [FileCustomizationMigrationFailureReason.TargetAlreadyExists],
				},
				{
					sourceUri: unreadablePrompt.uri,
					sourceFileName: 'review.prompt.md',
					reasons: [FileCustomizationMigrationFailureReason.SourceReadFailed],
				},
			],
			unsupportedHeaderKeys: [],
			migratedCustomizations: [],
			migratedSources: [],
		});
		const notifications: string[] = [];
		editor.notificationService.error = message => notifications.push(message);

		await editor.migrateSelectedCustomizations(getCustomizationMigrationCategory(CustomizationMigrationCategoryId.PromptFiles), [conflictPrompt, unreadablePrompt]);

		assert.deepStrictEqual(notifications, [
			'Could not migrate review.prompt.md because a customization already exists at /workspace-a/.github/skills/review. Rename or remove the existing customization, then try again.',
			'Failed to migrate 1 prompt files: review.prompt.md.',
		]);
		editor.editorPreviewDisposables.dispose();
	});

	test('includes prompt-to-skill consequences in migration Accessible View content', () => {
		const editor = createTestEditor(undefined, createConfigurationServiceStub({
			[ChatConfiguration.ChatCustomizationsMigrationEnabled]: true,
		}));
		const prompt: MigratableConfiguration = {
			uri: URI.file('/workspace/.github/prompts/review.prompt.md'),
			name: 'Review',
			storage: PromptsStorage.local,
			type: PromptsType.prompt,
			source: PromptFileSource.GitHubWorkspace,
		};
		editor.setCustomizationsToMigrate(new Map([[CustomizationMigrationCategoryId.PromptFiles, [prompt]]]), new Map());
		editor.viewMode = 'migration';
		const dashboard = document.body.appendChild(document.createElement('div'));
		const focusedElement = dashboard.appendChild(document.createElement('button'));
		editor.migrationDashboard = { element: dashboard, getGuidanceDetailAccessibilityContent: () => undefined };
		focusedElement.focus();

		assert.strictEqual(
			editor.getMigrationAccessibilityContent(),
			'Customization migrations\n\nConvert Prompt to Skills (Workspace): 1 prompt. High risk. Unsupported prompt-only headers are removed. Converted skills set disable-model-invocation: true, so the agent will not load them automatically; invoke them manually with /name.\nReview, selected, source /workspace/.github/prompts/review.prompt.md',
		);
		dashboard.remove();
		editor.editorPreviewDisposables.dispose();
	});

	test('groups the dashboard by location without filtering global candidates', () => {
		const editor = createTestEditor(undefined, createConfigurationServiceStub({
			[ChatConfiguration.ChatCustomizationsMigrationEnabled]: true,
			[PromptsConfig.AGENTS_LOCATION_KEY]: { '/custom/agents': true },
		}));
		const profile: MigratableConfiguration = {
			uri: URI.file('/profile/review.prompt.md'), type: PromptsType.prompt, storage: PromptsStorage.user, source: PromptFileSource.UserData,
		};
		const workspace: MigratableConfiguration = {
			...profile, uri: URI.file('/workspace/.github/prompts/review.prompt.md'), storage: PromptsStorage.local, source: PromptFileSource.GitHubWorkspace,
		};
		const configuredProfile: MigratableConfiguration = {
			...profile, uri: URI.file('/profile/custom/reviewer.agent.md'), type: PromptsType.agent, source: PromptFileSource.ConfigPersonal,
		};
		const configuredWorkspace: MigratableConfiguration = {
			...workspace, uri: URI.file('/workspace/custom/reviewer.agent.md'), type: PromptsType.agent, source: PromptFileSource.ConfigWorkspace,
		};
		const server: IMcpServerCustomizationMigrationCandidate = {
			type: CustomizationMigrationType.McpServers, id: 'server', name: 'server',
			storage: PromptsStorage.local,
			sourceUri: URI.file('/workspace/.vscode/mcp.json'), targetUri: URI.file('/workspace/.mcp.json'),
			projectedConfiguration: { type: McpServerType.LOCAL, command: 'node' },
		};
		const userServer: IMcpServerCustomizationMigrationCandidate = {
			...server,
			id: 'userServer',
			storage: PromptsStorage.user,
			sourceUri: URI.file('/profile/mcp.json'),
			targetUri: URI.file('/home/.copilot/mcp-config.json'),
		};
		editor.mcpServerMigrationExclusions = [{
			...userServer,
			id: 'excluded',
			reason: McpServerCustomizationMigrationFailureReason.UnrepresentableConfiguration,
			details: ['Requires user interaction.'],
		}];
		editor.customizationsByMigrationCategory = new Map([
			[CustomizationMigrationCategoryId.PromptFiles, [profile, workspace]],
			[CustomizationMigrationCategoryId.UserData, [{ ...profile, type: PromptsType.agent }]],
			[CustomizationMigrationCategoryId.McpServers, [server, userServer]],
			[CustomizationMigrationCategoryId.ConfiguredLocations, [configuredProfile, configuredWorkspace]],
		]);
		const prompts = getCustomizationMigrationCategory(CustomizationMigrationCategoryId.PromptFiles);
		assert.deepStrictEqual({
			scopes: editor.getCustomizationMigrationDashboardOverview().scopes.map(scope => ({
				label: scope.label, count: scope.count,
				categories: scope.categories.map(category => [category.label, category.countLabel]),
			})),
			profile: editor.getMigrationCandidates(prompts, PromptsStorage.user),
			workspace: editor.getMigrationCandidates(prompts, PromptsStorage.local),
			all: editor.getMigrationCandidates(prompts),
			mcpProfile: editor.getMigrationCandidates(getCustomizationMigrationCategory(CustomizationMigrationCategoryId.McpServers), PromptsStorage.user),
			manualReview: editor.getCustomizationMigrationDashboardOverview().manualReviewItems?.map(item => ({
				label: item.label,
				reason: item.manualReviewReason,
				mcpServerId: item.mcpServerId,
				resource: item.resource?.path,
			})),
		}, {
			scopes: [
				{ label: 'Your profile', count: 4, categories: [['Convert Prompt to Skills', '1 prompt'], ['User Data', '1 agent'], ['Custom location settings', '1 customization'], ['MCP Servers', '1 server']] },
				{ label: 'vscode', count: 3, categories: [['Convert Prompt to Skills', '1 prompt'], ['Custom location settings', '1 customization'], ['MCP Servers', '1 server']] },
			],
			profile: [profile], workspace: [workspace], all: [profile, workspace], mcpProfile: [userServer],
			manualReview: [{
				label: 'server',
				reason: 'Requires user interaction.',
				mcpServerId: 'excluded',
				resource: '/profile/mcp.json',
			}],
		});
		editor.editorPreviewDisposables.dispose();
	});

	test('opens dashboard customizations in their embedded editor or detail page', async () => {
		const editor = createTestEditor();
		const opened: [URI, string, PromptsType, AICustomizationSource, boolean | undefined, string | undefined][] = [];
		const mcpDetails: { readonly detail: IMcpServerDetailInput; readonly migrationItemId?: string; readonly storage?: PromptsStorage }[] = [];
		editor.showEmbeddedEditor = async (uri, displayName, promptType, source, isWorkspaceFile, _isReadOnly, migrationDetail) => {
			opened.push([uri, displayName, promptType, source, isWorkspaceFile, migrationDetail?.item.id]);
		};
		editor.showEmbeddedMcpDetail = async (detail, _origin, migrationDetail) => {
			mcpDetails.push({ detail, migrationItemId: migrationDetail?.item.id, storage: migrationDetail?.storage });
		};
		const file = URI.file('/profile/review.prompt.md');
		const mcp = URI.file('/workspace/.vscode/mcp.json');

		await editor.openMigrationCustomization({
			id: 'file',
			label: 'review',
			scopeLabel: 'User',
			sourceLabel: '/profile/review.prompt.md',
			resource: file,
			promptType: PromptsType.prompt,
		}, PromptsStorage.user);
		await editor.openMigrationCustomization({
			id: 'mcp',
			label: 'server',
			scopeLabel: 'Workspace',
			sourceLabel: '/workspace/.vscode/mcp.json',
			resource: mcp,
			mcpServerId: 'server',
		}, PromptsStorage.local);

		assert.deepStrictEqual({
			file: opened.map(args => [
				(args[0] as URI).path,
				args[1],
				args[2],
				args[3],
				args[4],
				args[5],
			]),
			mcp: mcpDetails.map(({ detail, migrationItemId, storage }) => ({
				id: detail.id,
				name: detail.name,
				compatibilityId: detail.compatibilityId,
				source: detail.source?.uri.path,
				migrationItemId,
				storage,
			})),
		}, {
			file: [['/profile/review.prompt.md', 'review', PromptsType.prompt, PromptsStorage.user, false, 'file']],
			mcp: [{ id: 'server', name: 'server', compatibilityId: 'server', source: '/workspace/.vscode/mcp.json', migrationItemId: 'mcp', storage: PromptsStorage.local }],
		});
		editor.editorPreviewDisposables.dispose();
	});

	test('shows prompt migration consequences in the migration detail warning', () => {
		const editor = createTestEditor();
		editor.currentMigrationDetail = {
			item: {
				id: 'prompt',
				label: 'review',
				scopeLabel: 'User',
				sourceLabel: '/profile/review.prompt.md',
				promptType: PromptsType.prompt,
			},
			storage: PromptsStorage.user,
		};
		editor.updateMigrationDetailWarning();
		const promptDisplay = editor.editorMigrationDetailWarning?.style.display;
		editor.currentMigrationDetail = {
			item: {
				id: 'agent',
				label: 'review',
				scopeLabel: 'User',
				sourceLabel: '/profile/review.agent.md',
				promptType: PromptsType.agent,
			},
			storage: PromptsStorage.user,
		};
		editor.updateMigrationDetailWarning();

		assert.deepStrictEqual({
			promptDisplay,
			agentDisplay: editor.editorMigrationDetailWarning?.style.display,
		}, {
			promptDisplay: '',
			agentDisplay: 'none',
		});
		editor.editorPreviewDisposables.dispose();
	});

	test('shows the migrations sidebar entry only while migrations are pending', async () => {
		const editor = createTestEditor(undefined, createConfigurationServiceStub({
			[ChatConfiguration.ChatCustomizationsMigrationEnabled]: true,
		}));
		editor.dialogService = { confirm: async () => ({ confirmed: true }) };
		editor.migrationShortcutContainer = document.createElement('div');
		editor.migrationShortcutButton = document.createElement('button');
		editor.migrationShortcutCount = document.createElement('span');
		editor.layoutSidebar = () => { };
		const states: (string | null)[][] = [];
		editor.updateSidebarMigrationShortcut();
		states.push([editor.migrationShortcutContainer.style.display, editor.migrationShortcutCount.textContent]);
		editor.customizationsByMigrationCategory.set(CustomizationMigrationCategoryId.McpServers, [{
			type: CustomizationMigrationType.McpServers, id: 'server', name: 'server',
			storage: PromptsStorage.local,
			sourceUri: URI.file('/workspace/.vscode/mcp.json'), targetUri: URI.file('/workspace/.mcp.json'),
			projectedConfiguration: { type: McpServerType.LOCAL, command: 'node' },
		}]);
		editor.updateSidebarMigrationShortcut();
		states.push([editor.migrationShortcutContainer.style.display, editor.migrationShortcutCount.textContent]);
		await editor.ignoreMigrationCategory(CustomizationMigrationCategoryId.McpServers, PromptsStorage.local);
		states.push([editor.migrationShortcutContainer.style.display, editor.migrationShortcutCount.textContent]);
		editor.customizationsByMigrationCategory.clear();
		editor.updateSidebarMigrationShortcut();
		states.push([editor.migrationShortcutContainer.style.display, editor.migrationShortcutCount.textContent]);
		editor.harnessService.activeHarness.set('local', undefined);
		editor.updateSidebarMigrationShortcut();
		states.push([editor.migrationShortcutContainer.style.display, editor.migrationShortcutCount.textContent]);
		assert.deepStrictEqual(states, [['none', ''], ['', '1'], ['none', ''], ['none', ''], ['none', '']]);
		editor.editorPreviewDisposables.dispose();
	});

	test('mixed user data migration chooses one destination root', async () => {
		const editor = createTestEditor();
		const sessionResource = editor.harnessService.activeSessionResource.get();
		let pickerInvocationCount = 0;
		const pickedFolders: ICustomizationSourceFolder[] = [];
		editor.quickInputService = {
			pick: async items => {
				pickerInvocationCount++;
				pickedFolders.push(...items.flatMap(item => item.folder ? [item.folder] : []));
				return items[0];
			},
		};
		const customizations = [
			{
				uri: URI.file('/user-data/prompts/reviewer.agent.md'),
				storage: PromptsStorage.user,
				type: PromptsType.agent,
				source: PromptFileSource.UserData,
			},
			{
				uri: URI.file('/user-data/prompts/review.instructions.md'),
				storage: PromptsStorage.user,
				type: PromptsType.instructions,
				source: PromptFileSource.UserData,
			},
		] as const satisfies readonly MigratableConfiguration[];
		const availableSourceFolders = new Map<PromptsType, readonly ICustomizationSourceFolder[]>([
			[PromptsType.agent, [
				{ uri: URI.file('/home/test/.copilot/agents'), label: 'Copilot', source: PromptsStorage.user, destinationGroupId: 'copilot' },
				{ uri: URI.file('/home/test/.claude/agents'), label: 'Claude', source: PromptsStorage.user, destinationGroupId: 'claude' },
			]],
			[PromptsType.instructions, [
				{ uri: URI.file('/home/test/.copilot/instructions'), label: 'Copilot', source: PromptsStorage.user, destinationGroupId: 'copilot' },
				{ uri: URI.file('/home/test/.claude/rules'), label: 'Claude', source: PromptsStorage.user, destinationGroupId: 'claude' },
			]],
		]);

		store.add(toDisposable(() => editor.editorPreviewDisposables.dispose()));
		const targetFolders = await editor.resolveCustomizationMigrationTargetFolders(customizations, availableSourceFolders, sessionResource);

		assert.deepStrictEqual({
			pickerInvocationCount,
			pickerFolders: pickedFolders.map(folder => folder.uri.path),
			agentTarget: targetFolders?.get(PromptsType.agent)?.get(PromptsStorage.user)?.uri.path,
			instructionsTarget: targetFolders?.get(PromptsType.instructions)?.get(PromptsStorage.user)?.uri.path,
		}, {
			pickerInvocationCount: 1,
			pickerFolders: ['/home/test/.copilot/agents', '/home/test/.claude/agents'],
			agentTarget: '/home/test/.copilot/agents',
			instructionsTarget: '/home/test/.copilot/instructions',
		});
	});

	test('automatic migration target does not constrain a later folder choice', async () => {
		const editor = createTestEditor();
		const sessionResource = editor.harnessService.activeSessionResource.get();
		let pickerInvocationCount = 0;
		editor.quickInputService = {
			pick: async items => {
				pickerInvocationCount++;
				return items[1];
			},
		};
		const customizations = [
			{
				uri: URI.file('/user-data/prompts/reviewer.agent.md'),
				storage: PromptsStorage.user,
				type: PromptsType.agent,
				source: PromptFileSource.UserData,
			},
			{
				uri: URI.file('/user-data/prompts/review.instructions.md'),
				storage: PromptsStorage.user,
				type: PromptsType.instructions,
				source: PromptFileSource.UserData,
			},
		] as const satisfies readonly MigratableConfiguration[];
		const availableSourceFolders = new Map<PromptsType, readonly ICustomizationSourceFolder[]>([
			[PromptsType.agent, [
				{ uri: URI.file('/home/test/.copilot/agents'), label: 'Copilot', source: PromptsStorage.user, destinationGroupId: 'copilot' },
			]],
			[PromptsType.instructions, [
				{ uri: URI.file('/home/test/.copilot/instructions'), label: 'Copilot', source: PromptsStorage.user, destinationGroupId: 'copilot' },
				{ uri: URI.file('/home/test/.claude/rules'), label: 'Claude', source: PromptsStorage.user, destinationGroupId: 'claude' },
			]],
		]);

		store.add(toDisposable(() => editor.editorPreviewDisposables.dispose()));
		const targetFolders = await editor.resolveCustomizationMigrationTargetFolders(customizations, availableSourceFolders, sessionResource);

		assert.deepStrictEqual({
			pickerInvocationCount,
			agentTarget: targetFolders?.get(PromptsType.agent)?.get(PromptsStorage.user)?.uri.path,
			instructionsTarget: targetFolders?.get(PromptsType.instructions)?.get(PromptsStorage.user)?.uri.path,
		}, {
			pickerInvocationCount: 1,
			agentTarget: '/home/test/.copilot/agents',
			instructionsTarget: '/home/test/.claude/rules',
		});
	});

	test('offers scenario-specific recovery for unavailable migration destinations', async () => {
		const editor = createTestEditor();
		const prompts: { severity: Severity; message: string; label: string; run(): void | Promise<void> }[] = [];
		const errors: string[] = [];
		const commands: { commandId: string; args: readonly unknown[] }[] = [];
		let readiness: 'loading' | 'ready' | 'unavailable' = 'loading';
		let refreshCount = 0;
		let closeCount = 0;
		editor.closeCustomizationEditor = async () => {
			closeCount++;
			return true;
		};
		editor.commandService = {
			executeCommand: async (commandId, ...args) => {
				commands.push({ commandId, args });
				return undefined;
			},
		};
		editor.refreshCustomizationMigrationInfo = async () => {
			refreshCount++;
		};
		editor.harnessService.findHarnessById = id => ({
			id,
			label: 'Copilot',
			icon: Codicon.copilot,
			itemProvider: {
				onDidChange: Event.None,
				provideChatSessionCustomizations: async () => [],
				getSourceFolderReadiness: () => readiness,
			},
		});
		editor.notificationService.prompt = (severity, message, choices) => {
			prompts.push({ severity, message, label: choices[0].label, run: choices[0].run });
		};
		editor.notificationService.error = message => errors.push(message);
		const customization: MigratableConfiguration = {
			uri: URI.file('/workspace/.github/prompts/review.prompt.md'),
			storage: PromptsStorage.local,
			type: PromptsType.prompt,
			source: PromptFileSource.GitHubWorkspace,
		};

		store.add(toDisposable(() => editor.editorPreviewDisposables.dispose()));
		const untitledSession = URI.parse('agent-host-copilotcli:/untitled-2');
		editor.harnessService.activeSessionResource.set(untitledSession, undefined);
		await editor.resolveCustomizationMigrationTargetFolders([customization], new Map(), untitledSession);
		await prompts[0].run();

		const activeSession = URI.parse('agent-host-copilotcli:/session');
		editor.harnessService.activeSessionResource.set(activeSession, undefined);
		await editor.resolveCustomizationMigrationTargetFolders([customization], new Map(), activeSession);
		await prompts[1].run();

		readiness = 'unavailable';
		await editor.resolveCustomizationMigrationTargetFolders([customization], new Map(), activeSession);
		await prompts[2].run();

		readiness = 'ready';
		await editor.resolveCustomizationMigrationTargetFolders([customization], new Map(), activeSession);

		assert.deepStrictEqual({
			prompts: prompts.map(prompt => ({
				severity: prompt.severity,
				message: prompt.message,
				label: prompt.label,
			})),
			errors,
			commands,
			closeCount,
			refreshCount,
		}, {
			prompts: [{
				severity: Severity.Error,
				message: 'Copilot needs an active session before it can report a writable skills folder for this workspace. Start a new session, send a message, then try the migration again.',
				label: 'Start new session',
			}, {
				severity: Severity.Error,
				message: 'Copilot is still loading writable skills folders for this workspace. Wait for the session to finish starting, then try again.',
				label: 'Retry',
			}, {
				severity: Severity.Error,
				message: 'Could not load writable skills folders from Copilot for this workspace. Check the active agent connection, then try again.',
				label: 'Retry',
			}],
			errors: [
				'Copilot does not provide a writable skills folder for this workspace. Select a different agent target or configure a supported destination before migrating.',
			],
			commands: [{
				commandId: 'workbench.action.chat.openNewSessionSidebar.agent-host-copilotcli',
				args: [],
			}],
			closeCount: 1,
			refreshCount: 2,
		});
	});

	test('migrates workspace customizations into their own workspace folder', async () => {
		const editor = createTestEditor();
		const workspaceFolders: ICustomizationSourceFolder[] = [
			{ uri: URI.file('/workspace-a/.github/skills'), label: '.github/skills', source: PromptsStorage.local, workspaceGroupId: 'workspace-a' },
			{ uri: URI.file('/workspace-b/.github/skills'), label: '.github/skills', source: PromptsStorage.local, workspaceGroupId: 'workspace-b' },
		];
		editor.customizationMigrationTargetFoldersByType = new Map([[PromptsType.skill, workspaceFolders]]);
		const targetFolders = new Map<PromptsType, ReadonlyMap<PromptsStorage, ICustomizationSourceFolder>>([
			[PromptsType.skill, new Map([[PromptsStorage.local, workspaceFolders[0]]])],
		]);
		const promptIn = (root: string): MigratableConfiguration => ({
			uri: URI.file(`${root}/.github/prompts/review.prompt.md`),
			storage: PromptsStorage.local,
			type: PromptsType.prompt,
			source: PromptFileSource.GitHubWorkspace,
			workspaceGroupId: root.slice(1),
		});
		const customFolder: ICustomizationSourceFolder = { uri: URI.file('/custom/skills'), label: '/custom/skills', source: PromptsStorage.local };

		store.add(toDisposable(() => editor.editorPreviewDisposables.dispose()));
		assert.deepStrictEqual({
			firstWorkspaceFolder: editor.getEffectiveCustomizationMigrationTargetFolder(promptIn('/workspace-a'), targetFolders)?.uri.path,
			otherWorkspaceFolder: editor.getEffectiveCustomizationMigrationTargetFolder(promptIn('/workspace-b'), targetFolders)?.uri.path,
			customFolder: editor.getEffectiveCustomizationMigrationTargetFolder(
				promptIn('/workspace-b'),
				new Map([[PromptsType.skill, new Map([[PromptsStorage.local, customFolder]])]]),
			)?.uri.path,
		}, {
			firstWorkspaceFolder: '/workspace-a/.github/skills',
			otherWorkspaceFolder: '/workspace-b/.github/skills',
			customFolder: '/custom/skills',
		});
	});

	test('does not infer migration destination groups from folder parents', async () => {
		const editor = createTestEditor();
		const sessionResource = editor.harnessService.activeSessionResource.get();
		let pickerInvocationCount = 0;
		editor.quickInputService = {
			pick: async items => {
				pickerInvocationCount++;
				return items[0];
			},
		};
		const customizations = [
			{
				uri: URI.file('/user-data/prompts/reviewer.agent.md'),
				storage: PromptsStorage.user,
				type: PromptsType.agent,
				source: PromptFileSource.UserData,
			},
			{
				uri: URI.file('/user-data/prompts/review.instructions.md'),
				storage: PromptsStorage.user,
				type: PromptsType.instructions,
				source: PromptFileSource.UserData,
			},
		] as const satisfies readonly MigratableConfiguration[];
		const availableSourceFolders = new Map<PromptsType, readonly ICustomizationSourceFolder[]>([
			[PromptsType.agent, [
				{ uri: URI.file('/home/test/.copilot/agents'), label: 'Copilot', source: PromptsStorage.user },
				{ uri: URI.file('/home/test/.claude/agents'), label: 'Claude', source: PromptsStorage.user },
			]],
			[PromptsType.instructions, [
				{ uri: URI.file('/home/test/.copilot/instructions'), label: 'Copilot', source: PromptsStorage.user },
				{ uri: URI.file('/home/test/.claude/rules'), label: 'Claude', source: PromptsStorage.user },
			]],
		]);

		store.add(toDisposable(() => editor.editorPreviewDisposables.dispose()));
		await editor.resolveCustomizationMigrationTargetFolders(customizations, availableSourceFolders, sessionResource);

		assert.strictEqual(pickerInvocationCount, 2);
	});
});
