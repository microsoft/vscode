/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ISessionAgentMergeService, SessionAgentMergeService } from '../../../../../workbench/contrib/sessions/browser/sessionAgentMerge.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { DataTransfers } from '../../../../../base/browser/dnd.js';
import { Disposable, IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { constObservable, IObservable } from '../../../../../base/common/observable.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { ExtUri } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { mock, upcastPartial } from '../../../../../base/test/common/mock.js';
import { IActionViewItemFactory, IActionViewItemService } from '../../../../../platform/actions/browser/actionViewItemService.js';
import { IMenuService, MenuId } from '../../../../../platform/actions/common/actions.js';
import { MenuService } from '../../../../../platform/actions/common/menuService.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ContextKeyService } from '../../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { HoverService } from '../../../../../platform/hover/browser/hoverService.js';
import { createDecorator } from '../../../../../platform/instantiation/common/instantiation.js';
import { IListService, ListService } from '../../../../../platform/list/browser/listService.js';
import { ILayoutService } from '../../../../../platform/layout/browser/layoutService.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { IMarkdownRendererService, MarkdownRendererService } from '../../../../../platform/markdown/browser/markdownRenderer.js';
import { InMemoryStorageService, IStorageService } from '../../../../../platform/storage/common/storage.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { IAgentHostConnectionsService } from '../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { getEntryAddress, IRemoteAgentHostConnectionInfo, IRemoteAgentHostEntry, IRemoteAgentHostService, RemoteAgentHostConnectionStatus, RemoteAgentHostEntryType, RemoteAgentHostsEnabledSettingId } from '../../../../../platform/agentHost/common/remoteAgentHostService.js';
import { agentHostAuthority } from '../../../../../platform/agentHost/common/agentHostUri.js';
import { IMissionControlEnvironmentService, IMissionControlHost } from '../../../../../platform/agentHost/common/missionControlEnvironment.js';
import { IAutomationDescriptor, IAutomationRun } from '../../../../../workbench/contrib/chat/common/automations/automation.js';
import { IAutomationDialogService } from '../../../../../workbench/contrib/chat/common/automations/automationDialogService.js';
import { ChatAutomationsEnabledContext } from '../../../../../workbench/contrib/chat/common/automations/automationsEnabled.js';
import { IAutomationRunner } from '../../../../../workbench/contrib/chat/common/automations/automationRunner.js';
import { AutomationCatalogueState, IAutomationProviderDescriptor, IAutomationService } from '../../../../../workbench/contrib/chat/common/automations/automationService.js';
import { setShowDisabledAutomations } from '../../../../../workbench/contrib/chat/common/automations/automationViewState.js';
import { IChatService } from '../../../../../workbench/contrib/chat/common/chatService/chatService.js';
import { IChatModel, IChatRequestModel } from '../../../../../workbench/contrib/chat/common/model/chatModel.js';
import { ChatContextKeys } from '../../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { ContributionEnablementState } from '../../../../../workbench/contrib/chat/common/enablement.js';
import { IAgentPlugin, IAgentPluginService } from '../../../../../workbench/contrib/chat/common/plugins/agentPluginService.js';
import { IVoicePlaybackService } from '../../../../../workbench/contrib/chat/common/voicePlaybackService.js';
import { IChatSessionAttentionService } from '../../../../../workbench/contrib/chat/common/sessionObserver/chatSessionObserver.js';
import { navigationServiceOf, stubSessionHosts, testGridPanes } from '../../../../../workbench/contrib/sessions/test/browser/sessionHostTestUtils.js';
import { ComponentFixtureContext, createEditorServices, defineComponentFixture, defineThemedFixtureGroup, registerWorkbenchServices, waitForFixtureDomCondition } from '../../../../../workbench/test/browser/componentFixtures/fixtureUtils.js';
import { CustomViewNode } from '../../../../browser/parts/customViewNode.js';
import { CustomViewService } from '../../../../services/customView/browser/customViewService.js';
import { ICustomViewService } from '../../../../../workbench/contrib/sessions/browser/customView.js';
import { ISessionsListModelService } from '../../../../../workbench/contrib/sessions/browser/sessionsListModelService.js';
import { ISessionsProvidersService } from '../../../../../workbench/contrib/sessions/browser/sessionsProvidersService.js';
import { ISessionsService } from '../../../../../workbench/contrib/sessions/browser/sessionsService.js';
import { ISessionsNavigationService } from '../../../../../workbench/contrib/sessions/browser/sessionsNavigationService.js';
import { IChat, ISession, SessionStatus } from '../../../../../workbench/services/sessions/common/session.js';
import { ISessionsManagementService } from '../../../../../workbench/contrib/sessions/common/sessionsManagement.js';
import { AUTOMATIONS_CUSTOM_VIEW_ID } from '../../../../../workbench/contrib/sessions/browser/automationsConstants.js';
import { ENVIRONMENT_PICKER_MANAGE_REMOTES_SETTING, ENVIRONMENT_PICKER_SETTING } from '../../../../../workbench/contrib/sessions/common/chatConstants.js';
import { AutomationsCustomViewContribution } from '../../browser/views/automationsView.js';
import { registerAutomationHistoryFixtureMenus } from '../../../automations/test/browser/automationsTableTestUtils.js';
import '../../../../browser/media/style.css';

const WORKSPACE = URI.parse('file:///workspaces/vscode');
const ITestAgentSessionsService = createDecorator<object>('agentSessions');
registerAutomationHistoryFixtureMenus();

class FixtureActionViewItemService extends Disposable implements IActionViewItemService {

	declare _serviceBrand: undefined;

	private readonly providers = new Map<string, IActionViewItemFactory>();
	private readonly changeEmitter = this._register(new Emitter<MenuId>());
	readonly onDidChange = this.changeEmitter.event;

	register(menu: MenuId, commandId: string | MenuId, provider: IActionViewItemFactory, event?: Event<unknown>): IDisposable {
		const key = this.getKey(menu, commandId);
		if (this.providers.has(key)) {
			throw new Error(`Duplicate action view item provider for ${key}`);
		}
		this.providers.set(key, provider);
		const listener = event?.(() => this.changeEmitter.fire(menu));
		return toDisposable(() => {
			listener?.dispose();
			this.providers.delete(key);
		});
	}

	lookUp(menu: MenuId, commandId: string | MenuId): IActionViewItemFactory | undefined {
		return this.providers.get(this.getKey(menu, commandId));
	}

	private getKey(menu: MenuId, commandId: string | MenuId): string {
		return `${menu.id}/${commandId instanceof MenuId ? commandId.id : commandId}`;
	}
}

class FixtureAutomationService extends mock<IAutomationService>() {

	override readonly automations: IObservable<readonly IAutomationDescriptor[]>;
	override readonly runs: IObservable<readonly IAutomationRun[]>;
	override readonly catalogueState: IObservable<AutomationCatalogueState>;
	override readonly unavailableProviders: IObservable<readonly IAutomationProviderDescriptor[]>;
	override readonly availableProviders = constObservable<readonly IAutomationProviderDescriptor[]>([]);
	override historyState: IObservable<AutomationCatalogueState> = constObservable('ready');
	override async refresh(): Promise<void> { }
	override canStopRun(run: IAutomationRun): boolean { return run.status === 'pending' || run.status === 'running'; }

	constructor(automations: readonly IAutomationDescriptor[], runs: readonly IAutomationRun[], catalogueState: AutomationCatalogueState, unavailableProviders: readonly IAutomationProviderDescriptor[]) {
		super();
		this.automations = constObservable(automations);
		this.runs = constObservable(runs);
		this.catalogueState = constObservable(catalogueState);
		this.unavailableProviders = constObservable(unavailableProviders);
	}

	override canRunAutomation(): boolean { return true; }
	override canUpdateAutomation(): boolean { return true; }
	override canDeleteAutomation(): boolean { return true; }
}

class FixtureRemoteAgentHostService extends mock<IRemoteAgentHostService>() {

	override readonly onDidChangeConnections = Event.None;
	override readonly onDidChangeConfiguredEntries = Event.None;
	override readonly configuredEntries: readonly IRemoteAgentHostEntry[];
	override readonly connections: readonly IRemoteAgentHostConnectionInfo[];

	constructor(entries: readonly IRemoteAgentHostEntry[]) {
		super();
		const tunnelCount = entries.filter(entry => entry.connection.type === RemoteAgentHostEntryType.Tunnel).length;
		const fillerEntries = Array.from({ length: tunnelCount > 0 ? Math.max(0, 5 - tunnelCount) : 0 }, (_, index): IRemoteAgentHostEntry => ({
			name: `Remote host ${tunnelCount + index + 1}`,
			connection: {
				type: RemoteAgentHostEntryType.Tunnel,
				tunnelId: `fixture-${tunnelCount + index + 1}`,
				clusterId: 'test',
			},
		}));
		this.configuredEntries = [...entries, ...fillerEntries];
		this.connections = this.configuredEntries.map(entry => ({
			name: entry.name,
			address: getEntryAddress(entry),
			status: RemoteAgentHostConnectionStatus.disconnected,
		}));
	}
}

class FixtureSessionsManagementService extends mock<ISessionsManagementService>() {

	private readonly sessions = new Map<string, ISession>();
	override readonly onDidDeleteSession = Event.None;
	override readonly onDidChangeSessions = Event.None;

	constructor(runs: readonly IAutomationRun[]) {
		super();
		for (const [index, run] of runs.entries()) {
			if (!run.sessionResource) {
				continue;
			}
			const resource = run.sessionResource;
			const updatedAt = constObservable(new Date(run.completedAt ?? run.startedAt));
			const status = constObservable(run.status === 'failed'
				? SessionStatus.Error
				: run.status === 'completed'
					? SessionStatus.Completed
					: SessionStatus.InProgress);
			this.sessions.set(run.sessionResource.toString(), upcastPartial<ISession>({
				resource,
				sessionId: `fixture-session-${index + 1}`,
				providerId: 'fixture',
				sessionType: 'fixture',
				icon: Codicon.account,
				createdAt: new Date(run.startedAt),
				workspace: constObservable({
					uri: WORKSPACE,
					label: 'vscode',
					icon: Codicon.folder,
					folders: [],
					requiresWorkspaceTrust: false,
					isVirtualWorkspace: false,
				}),
				isQuickChat: constObservable(false),
				title: constObservable(`Run ${index + 1}`),
				updatedAt,
				isRead: constObservable(index !== 0),
				capabilities: constObservable({ supportsMultipleChats: false, supportsDelete: true }),
				status,
				modelId: constObservable(undefined),
				mode: constObservable(undefined),
				loading: constObservable(false),
				isArchived: constObservable(false),
				description: constObservable(undefined),
				lastTurnEnd: constObservable(undefined),
				chats: constObservable<readonly IChat[]>([]),
				mainChat: constObservable(upcastPartial<IChat>({
					updatedAt,
					status,
					isRead: constObservable(index !== 0),
					changes: constObservable([]),
					changesets: constObservable([]),
				})),
			}));
		}
	}

	override getSession(resource: URI): ISession | undefined {
		return this.sessions.get(resource.toString());
	}

	override getSessions(): ISession[] {
		return [...this.sessions.values()];
	}

	override async markAllRead(): Promise<void> { }
}

interface IAutomationsFixtureData {
	readonly automations: readonly IAutomationDescriptor[];
	readonly runs: readonly IAutomationRun[];
}

interface IAutomationsFixtureOptions {
	readonly width: number;
	readonly height: number;
	readonly populated: boolean;
	readonly data?: IAutomationsFixtureData;
	readonly showDisabled?: boolean;
	readonly catalogueState?: AutomationCatalogueState;
	readonly unavailableProviders?: readonly IAutomationProviderDescriptor[];
	readonly pluginTemplate?: boolean;
	readonly showDropTarget?: boolean;
	readonly cloud?: boolean;
	readonly repositoryOnly?: boolean;
	readonly nativeCloud?: boolean;
	readonly followUp?: boolean;
	readonly historyState?: AutomationCatalogueState;
	readonly emptyHistory?: boolean;
	readonly remoteEntries?: readonly IRemoteAgentHostEntry[];
	readonly githubEnvironments?: readonly IMissionControlHost[];
	readonly interaction?: 'cardHover' | 'cardActionHover' | 'cardActionOpen' | 'cardActionFocus' | 'cardFocus' | 'templateHover' | 'templateSectionHover';
}

const TUNNEL_ENTRIES: readonly IRemoteAgentHostEntry[] = [
	{ name: 'Remote build host', connection: { type: RemoteAgentHostEntryType.Tunnel, tunnelId: 'build', clusterId: 'test' } },
	{ name: 'Remote test host', connection: { type: RemoteAgentHostEntryType.Tunnel, tunnelId: 'test', clusterId: 'test' } },
];
const GITHUB_ENVIRONMENT_ENTRY: IRemoteAgentHostEntry = {
	name: 'GitHub Environment',
	connection: {
		type: RemoteAgentHostEntryType.CloudSandbox,
		address: 'cloudsandbox:environment',
		environmentId: 'environment',
		environmentKind: 'user-local',
	},
};
const remoteProviderId = (entry: IRemoteAgentHostEntry) => `agenthost-${agentHostAuthority(getEntryAddress(entry))}`;
const UNAVAILABLE_PROVIDERS: readonly IAutomationProviderDescriptor[] = [
	{ id: remoteProviderId(TUNNEL_ENTRIES[0]), label: TUNNEL_ENTRIES[0].name, unavailableReasonCode: 'disconnected' },
	{ id: remoteProviderId(TUNNEL_ENTRIES[1]), label: TUNNEL_ENTRIES[1].name, unavailableReasonCode: 'disconnected' },
	{ id: 'windows-host', label: 'Windows host', unavailableReasonCode: 'disabled' },
	{ id: 'linux-host', label: 'Linux host', unavailableReasonCode: 'unsupported' },
	{ id: 'mac-host', label: 'Mac host', unavailableReasonCode: 'incompatible' },
];

export default defineThemedFixtureGroup({ path: 'sessions/automations/' }, {
	...Object.fromEntries((['Empty', 'Enabled', 'Mixed', 'Disabled'] as const).flatMap(personal =>
		(['Empty', 'Enabled', 'Mixed', 'Disabled'] as const).flatMap(shared =>
			[false, true].map(showDisabled => [
				`MatrixPersonal${personal}Shared${shared}ShowDisabled${showDisabled ? 'On' : 'Off'}`,
				defineComponentFixture({
					render: ctx => renderAutomations(ctx, {
						width: 1000, height: 900, populated: false, showDisabled,
						data: {
							automations: [...createStateAutomations('user', personal), ...createStateAutomations('repository', shared)],
							runs: [],
						},
					}),
				}),
			]),
		),
	)),
	Populated: defineComponentFixture({
		labels: { kind: 'screenshot' },
		additionalThemes: ['darkHighContrast'],
		render: ctx => renderAutomations(ctx, { width: 1000, height: 720, populated: true }),
	}),
	RepositoryOnly: defineComponentFixture({
		labels: { kind: 'screenshot' },
		additionalThemes: ['darkHighContrast'],
		render: ctx => renderAutomations(ctx, { width: 1000, height: 720, populated: true, repositoryOnly: true }),
	}),
	Empty: defineComponentFixture({
		labels: { kind: 'screenshot' },
		additionalThemes: ['darkHighContrast'],
		render: ctx => renderAutomations(ctx, { width: 1000, height: 520, populated: false }),
	}),
	PluginTemplates: defineComponentFixture({
		labels: { kind: 'screenshot' },
		render: ctx => renderAutomations(ctx, { width: 1000, height: 620, populated: false, pluginTemplate: true }),
	}),
	PluginTemplatesPopulated: defineComponentFixture({
		labels: { kind: 'screenshot' },
		render: ctx => renderAutomations(ctx, { width: 1000, height: 720, populated: true, pluginTemplate: true }),
	}),
	DropTarget: defineComponentFixture({
		labels: { kind: 'screenshot' },
		render: ctx => renderAutomations(ctx, { width: 1000, height: 620, populated: true, showDropTarget: true }),
	}),
	NarrowEmpty: defineComponentFixture({
		labels: { kind: 'screenshot' },
		render: ctx => renderAutomations(ctx, { width: 520, height: 620, populated: false }),
	}),
	ShortEmpty: defineComponentFixture({
		labels: { kind: 'screenshot' },
		render: ctx => renderAutomations(ctx, { width: 1000, height: 360, populated: false }),
	}),
	Loading: defineComponentFixture({
		render: ctx => renderAutomations(ctx, { width: 1000, height: 620, populated: false, catalogueState: 'loading' }),
	}),
	Unavailable: defineComponentFixture({
		labels: { kind: 'screenshot' },
		additionalThemes: ['darkHighContrast'],
		expectedVisualDescriptions: ['The unavailable empty state has no disconnected icon. No automations yet is followed by its description, then an italic remote detection count and Manage Remotes link.'],
		render: ctx => renderAutomations(ctx, { width: 1000, height: 620, populated: false, catalogueState: 'unavailable', unavailableProviders: [UNAVAILABLE_PROVIDERS[0]], remoteEntries: TUNNEL_ENTRIES }),
	}),
	GitHubEnvironmentUnavailable: defineComponentFixture({
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['A disconnected GitHub Environment does not add a warning or remote count to the normal No automations yet empty state.'],
		render: ctx => renderAutomations(ctx, {
			width: 1000,
			height: 620,
			populated: false,
			catalogueState: 'unavailable',
			unavailableProviders: [{ id: remoteProviderId(GITHUB_ENVIRONMENT_ENTRY), label: GITHUB_ENVIRONMENT_ENTRY.name, unavailableReasonCode: 'disconnected' }],
			githubEnvironments: [{ id: 'environment', name: GITHUB_ENVIRONMENT_ENTRY.name, kind: 'user-local', status: 'offline' }],
		}),
	}),
	UnavailableMultipleReasons: defineComponentFixture({
		labels: { kind: 'screenshot' },
		render: ctx => renderAutomations(ctx, { width: 1000, height: 620, populated: false, catalogueState: 'unavailable', unavailableProviders: UNAVAILABLE_PROVIDERS, remoteEntries: TUNNEL_ENTRIES }),
	}),
	NarrowUnavailable: defineComponentFixture({
		labels: { kind: 'screenshot' },
		render: ctx => renderAutomations(ctx, { width: 520, height: 620, populated: false, catalogueState: 'unavailable' }),
	}),
	PartialLoading: defineComponentFixture({
		render: ctx => renderAutomations(ctx, { width: 1000, height: 720, populated: true, catalogueState: 'loading' }),
	}),
	PartialUnavailable: defineComponentFixture({
		labels: { kind: 'screenshot' },
		additionalThemes: ['darkHighContrast'],
		expectedVisualDescriptions: ['The unavailable banner below the automation cards shows an italic remote detection count followed by a Manage Remotes text link instead of the disconnected-host warning.'],
		render: ctx => renderAutomations(ctx, { width: 1000, height: 720, populated: true, catalogueState: 'unavailable', unavailableProviders: [UNAVAILABLE_PROVIDERS[0]], remoteEntries: TUNNEL_ENTRIES }),
	}),
	PartialDisconnectedRemotes: defineComponentFixture({
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['The unavailable banner shows an italic remote detection count followed by a Manage Remotes text link without listing the disconnected hosts.'],
		render: ctx => renderAutomations(ctx, { width: 1000, height: 720, populated: true, catalogueState: 'unavailable', unavailableProviders: UNAVAILABLE_PROVIDERS.slice(0, 2), remoteEntries: TUNNEL_ENTRIES }),
	}),
	NarrowPartialDisconnectedRemotes: defineComponentFixture({
		labels: { kind: 'screenshot' },
		expectedVisualDescriptions: ['At a narrow width, the unavailable banner keeps the italic remote detection count and Manage Remotes link readable without clipping either.'],
		render: ctx => renderAutomations(ctx, { width: 520, height: 720, populated: true, catalogueState: 'unavailable', unavailableProviders: UNAVAILABLE_PROVIDERS.slice(0, 2), remoteEntries: TUNNEL_ENTRIES }),
	}),
	PartialUnavailableMultipleReasons: defineComponentFixture({
		labels: { kind: 'screenshot' },
		render: ctx => renderAutomations(ctx, {
			width: 1000,
			height: 720,
			populated: true,
			catalogueState: 'unavailable',
			unavailableProviders: UNAVAILABLE_PROVIDERS,
			remoteEntries: TUNNEL_ENTRIES,
		}),
	}),
	PartialError: defineComponentFixture({
		labels: { kind: 'screenshot' },
		render: ctx => renderAutomations(ctx, { width: 1000, height: 720, populated: true, catalogueState: 'error' }),
	}),
	Error: defineComponentFixture({
		labels: { kind: 'screenshot' },
		render: ctx => renderAutomations(ctx, { width: 1000, height: 620, populated: false, catalogueState: 'error' }),
	}),
	Narrow: defineComponentFixture({
		labels: { kind: 'screenshot' },
		render: ctx => renderAutomations(ctx, { width: 520, height: 720, populated: true }),
	}),
	CardHover: defineComponentFixture({
		labels: { kind: 'screenshot' },
		additionalThemes: ['darkHighContrast', 'lightHighContrast'],
		render: ctx => renderAutomations(ctx, { width: 1000, height: 720, populated: true, interaction: 'cardHover' }),
	}),
	CardActionHover: defineComponentFixture({
		labels: { kind: 'screenshot' },
		additionalThemes: ['darkHighContrast', 'lightHighContrast'],
		expectedVisualDescriptions: ['The pointer is over the More Actions control. In high contrast themes, only the action has a dashed active-contrast boundary; the parent card does not.'],
		render: ctx => renderAutomations(ctx, { width: 1000, height: 720, populated: true, interaction: 'cardActionHover' }),
	}),
	CardActionOpen: defineComponentFixture({
		labels: { kind: 'screenshot' },
		additionalThemes: ['darkHighContrast', 'lightHighContrast'],
		expectedVisualDescriptions: ['The More Actions control is open. In high contrast themes, only the action has a solid active-contrast boundary; the parent card does not.'],
		render: ctx => renderAutomations(ctx, { width: 1000, height: 720, populated: true, interaction: 'cardActionOpen' }),
	}),
	CardActionFocus: defineComponentFixture({
		labels: { kind: 'screenshot' },
		additionalThemes: ['darkHighContrast', 'lightHighContrast'],
		expectedVisualDescriptions: ['The More Actions control has keyboard focus while the pointer remains over the card. In high contrast themes, only the action has a solid focus boundary; the parent card does not.'],
		render: ctx => renderAutomations(ctx, { width: 1000, height: 720, populated: true, interaction: 'cardActionFocus' }),
	}),
	CardFocus: defineComponentFixture({
		labels: { kind: 'screenshot' },
		additionalThemes: ['darkHighContrast', 'lightHighContrast'],
		expectedVisualDescriptions: ['The real automation card button has keyboard focus. In high contrast themes, the card has a two-stroke inset solid focus boundary and the production prompt hover is visible.'],
		render: ctx => renderAutomations(ctx, { width: 1000, height: 720, populated: true, interaction: 'cardFocus' }),
	}),
	TemplateHover: defineComponentFixture({
		labels: { kind: 'screenshot' },
		additionalThemes: ['darkHighContrast', 'lightHighContrast'],
		render: ctx => renderAutomations(ctx, { width: 1000, height: 620, populated: false, interaction: 'templateHover' }),
	}),
	TemplateSectionHover: defineComponentFixture({
		labels: { kind: 'screenshot' },
		additionalThemes: ['darkHighContrast', 'lightHighContrast'],
		expectedVisualDescriptions: ['The pointer is over the Built-in Templates disclosure. In high contrast themes, a dashed active-contrast outline surrounds the section header.'],
		render: ctx => renderAutomations(ctx, { width: 1000, height: 620, populated: false, interaction: 'templateSectionHover' }),
	}),
	CloudHistory: defineComponentFixture({
		additionalThemes: ['darkHighContrast'],
		render: ctx => renderAutomations(ctx, { width: 1000, height: 850, populated: true, cloud: true }),
	}),
	NativeCloudHistory: defineComponentFixture({
		render: ctx => renderAutomations(ctx, { width: 1000, height: 850, populated: true, cloud: true, nativeCloud: true }),
	}),
	NativeCloudFollowUp: defineComponentFixture({
		render: ctx => renderAutomations(ctx, { width: 1000, height: 850, populated: true, cloud: true, nativeCloud: true, followUp: true }),
	}),
	CloudHistoryError: defineComponentFixture({
		render: ctx => renderAutomations(ctx, { width: 1000, height: 850, populated: true, cloud: true, historyState: 'error' }),
	}),
	CloudHistoryInitialError: defineComponentFixture({
		render: ctx => renderAutomations(ctx, { width: 1000, height: 620, populated: true, cloud: true, historyState: 'error', emptyHistory: true }),
	}),
	CloudHistoryLoading: defineComponentFixture({
		render: ctx => renderAutomations(ctx, { width: 520, height: 850, populated: true, cloud: true, historyState: 'loading' }),
	}),
});

async function renderAutomations(ctx: ComponentFixtureContext, options: IAutomationsFixtureOptions): Promise<void> {
	const data = options.data ?? (options.repositoryOnly ? createRepositoryOnlyData() : options.cloud ? createCloudData() : options.populated ? createPopulatedData() : { automations: [], runs: [] });
	const configurationService = new TestConfigurationService({
		chat: { automations: { enabled: true } },
		[RemoteAgentHostsEnabledSettingId]: true,
		[ENVIRONMENT_PICKER_SETTING]: true,
		[ENVIRONMENT_PICKER_MANAGE_REMOTES_SETTING]: true,
	});
	const contextKeyService = new ContextKeyService(configurationService);
	const actionViewItemService = new FixtureActionViewItemService();
	const customViewService = ctx.disposableStore.add(new CustomViewService(new NullLogService(), ctx.disposableStore.add(new InMemoryStorageService())));
	const runs = options.emptyHistory ? [] : data.runs;
	const automationService = new FixtureAutomationService(data.automations, runs, options.catalogueState ?? 'ready', options.unavailableProviders ?? []);
	const remoteAgentHostService = new FixtureRemoteAgentHostService(options.remoteEntries ?? []);
	automationService.historyState = constObservable(options.historyState ?? 'ready');
	const sessionsManagementService = new FixtureSessionsManagementService(options.cloud && !options.nativeCloud ? [] : runs);
	const agentPluginService = new class extends mock<IAgentPluginService>() {
		override readonly plugins = constObservable(options.pluginTemplate ? [
			new class extends mock<IAgentPlugin>() {
				override readonly uri = URI.file('/plugins/repository-maintenance');
				override readonly label = 'Repository maintenance';
				override readonly enablement = constObservable(ContributionEnablementState.EnabledProfile);
				override readonly automations = constObservable([{
					uri: URI.file('/plugins/repository-maintenance/automations/dependency-review.automation.md'),
					blueprint: {
						version: 1 as const,
						id: 'dependency-review',
						name: 'Dependency review',
						description: 'Review dependency health and suggest focused updates.',
						prompt: 'Review this repository dependencies and recommend focused updates.',
						schedule: { interval: 'weekly' as const, scheduleHour: 9, scheduleMinute: 0, scheduleDay: 1 },
					},
				}]);
			}(),
		] : []);
	}();
	ChatAutomationsEnabledContext.bindTo(contextKeyService).set(true);
	ChatContextKeys.enabled.bindTo(contextKeyService).set(true);

	const instantiationService = createEditorServices(ctx.disposableStore, {
		colorTheme: ctx.theme,
		additionalServices: reg => {
			registerWorkbenchServices(reg);
			if (options.interaction === 'cardFocus') {
				reg.definePartialInstance(ILayoutService, { getContainer: () => ctx.container });
				reg.define(IHoverService, class extends HoverService {
					override showInstantHover(options: Parameters<IHoverService['showInstantHover']>[0]) {
						return super.showInstantHover({ ...options, container: ctx.container }, false);
					}
				});
			}
			reg.defineInstance(IActionViewItemService, actionViewItemService);
			reg.define(IListService, ListService);
			reg.define(IMarkdownRendererService, MarkdownRendererService);
			reg.defineInstance(IAgentHostConnectionsService, new class extends mock<IAgentHostConnectionsService>() { }());
			reg.define(IMenuService, MenuService);
			reg.defineInstance(IConfigurationService, configurationService);
			if (options.showDisabled !== undefined) {
				const storageService = ctx.disposableStore.add(new InMemoryStorageService());
				setShowDisabledAutomations(storageService, options.showDisabled);
				reg.defineInstance(IStorageService, storageService);
			}
			reg.defineInstance(IContextKeyService, contextKeyService);
			reg.defineInstance(IFileService, new class extends mock<IFileService>() { }());
			reg.defineInstance(IUriIdentityService, new class extends mock<IUriIdentityService>() {
				override readonly extUri = new ExtUri(() => true);
			}());
			reg.defineInstance(IAutomationService, automationService);
			reg.defineInstance(IRemoteAgentHostService, remoteAgentHostService);
			reg.defineInstance(IMissionControlEnvironmentService, new class extends mock<IMissionControlEnvironmentService>() {
				override readonly enabled = true;
				override readonly hosts = constObservable(options.githubEnvironments ?? []);
			}());
			reg.defineInstance(IAutomationRunner, new class extends mock<IAutomationRunner>() { }());
			reg.defineInstance(IAutomationDialogService, new class extends mock<IAutomationDialogService>() { }());
			reg.defineInstance(IAgentPluginService, agentPluginService);
			reg.defineInstance(ICustomViewService, customViewService);
			reg.defineInstance(ISessionsManagementService, sessionsManagementService);
			const sessionsService = new class extends mock<ISessionsService>() {
				readonly gridShown = constObservable([]);
				override readonly slotPanes = testGridPanes(this.gridShown);
				readonly activeSession = constObservable(undefined);
				override async openSession(): Promise<void> { }
			}();
			reg.defineInstance(ISessionsService, sessionsService);
			reg.defineInstance(ISessionsNavigationService, navigationServiceOf(sessionsService));
			reg.defineInstance(ISessionsListModelService, new class extends mock<ISessionsListModelService>() {
				override readonly onDidChange = Event.None;
				override isSessionPinned(): boolean { return false; }
				override getStatusIcon() { return Codicon.circleSmallFilled; }
			}());
			reg.define(ISessionAgentMergeService, SessionAgentMergeService);
			reg.defineInstance(ISessionsProvidersService, new class extends mock<ISessionsProvidersService>() {
				override readonly onDidChangeProviders = Event.None;
				override getProviders() { return []; }
			}());
			reg.defineInstance(IChatSessionAttentionService, new class extends mock<IChatSessionAttentionService>() { override readonly onDidChangeAttention = Event.None; override getAttention() { return undefined; } }());
			reg.defineInstance(IVoicePlaybackService, new class extends mock<IVoicePlaybackService>() {
				override readonly pendingResponseVersion = constObservable(0);
				override hasPendingResponse() { return false; }
			}());
			reg.defineInstance(IChatService, new class extends mock<IChatService>() {
				override readonly chatModels = constObservable(options.followUp ? [upcastPartial<IChatModel>({
					sessionResource: data.runs[2].sessionResource!,
					requestInProgress: constObservable(true),
					lastRequestObs: constObservable(upcastPartial<IChatRequestModel>({ timestamp: Date.now() })),
					requestNeedsInput: constObservable(undefined),
					onDidChange: Event.None,
					getRequests: () => [],
				})] : []);
			}());
			reg.defineInstance(ITestAgentSessionsService, {
				model: {
					observeSession: () => constObservable(undefined),
				},
			});
		},
	});
	stubSessionHosts(instantiationService, ctx.disposableStore);

	ctx.container.classList.add('monaco-workbench');
	if (options.interaction === 'cardActionHover' || options.interaction === 'cardActionOpen' || options.interaction === 'cardActionFocus') {
		ctx.container.classList.add('agent-sessions-workbench');
	}
	ctx.container.style.width = `${options.width}px`;
	ctx.container.style.height = `${options.height}px`;
	ctx.container.style.setProperty('--session-view-background', 'var(--vscode-agentsPanel-background, var(--vscode-sideBar-background))');
	ctx.container.style.setProperty('--session-view-foreground', 'var(--vscode-agentsPanel-foreground, var(--vscode-sideBar-foreground))');
	ctx.container.style.backgroundColor = 'var(--session-view-background)';

	ctx.disposableStore.add(instantiationService.createInstance(AutomationsCustomViewContribution));
	customViewService.showCustomView(AUTOMATIONS_CUSTOM_VIEW_ID);
	const descriptor = customViewService.activeCustomView.get();
	if (!descriptor) {
		throw new Error('Automations custom view was not registered');
	}

	const node = ctx.disposableStore.add(instantiationService.createInstance(CustomViewNode, descriptor));
	node.element.style.height = '100%';
	ctx.container.appendChild(node.element);
	node.layout(options.width, options.height);
	if (options.interaction === 'cardHover') {
		node.element.querySelector<HTMLElement>('.automations-card')?.classList.add('hovered');
	} else if (options.interaction === 'cardActionHover' || options.interaction === 'cardActionOpen' || options.interaction === 'cardActionFocus') {
		const card = node.element.querySelector<HTMLElement>('.automations-card');
		const actions = card?.querySelector<HTMLElement>('.automations-card-actions');
		const action = card?.querySelector<HTMLElement>('.automations-card-more-actions-button');
		if (!card || !actions || !action) {
			throw new Error('Automation card action was not rendered');
		}
		card.classList.add('hovered');
		actions.classList.add(options.interaction === 'cardActionFocus' ? 'focus-within' : 'hovered');
		action.classList.add(options.interaction === 'cardActionFocus' ? 'focus-visible' : 'hovered');
		if (options.interaction === 'cardActionOpen') {
			actions.classList.add('menu-open');
			action.setAttribute('aria-expanded', 'true');
		} else if (options.interaction === 'cardActionFocus') {
			ctx.focus({ focus: () => action.focus({ focusVisible: true }) });
		}
	} else if (options.interaction === 'cardFocus') {
		const main = node.element.querySelector<HTMLElement>('.automations-card-main');
		if (!main) {
			throw new Error('Automation card was not rendered');
		}
		ctx.focus({ focus: () => main.focus({ focusVisible: true }) });
		if (ctx.overrideFocus) {
			await waitForFixtureDomCondition(ctx.container.ownerDocument.body, () => ctx.container.ownerDocument.querySelector('.monaco-hover') !== null, ctx.disposableStore);
		}
	} else if (options.interaction === 'templateHover') {
		node.element.querySelector<HTMLElement>('.automations-template-card')?.classList.add('hovered');
	} else if (options.interaction === 'templateSectionHover') {
		node.element.querySelector<HTMLElement>('.automations-template-section-summary')?.classList.add('hovered');
	}
	if (options.showDropTarget) {
		const dataTransfer = new DataTransfer();
		dataTransfer.setData(DataTransfers.RESOURCES, JSON.stringify([URI.file('/shared/review.automation.md').toString()]));
		node.element.querySelector<HTMLElement>('.automations-cards-widget')?.dispatchEvent(new DragEvent('dragenter', {
			bubbles: true,
			cancelable: true,
			dataTransfer,
		}));
	}
}

function createCloudData(): IAutomationsFixtureData {
	const automations = createPopulatedData().automations.slice(0, 2).map((automation, index) => ({
		...automation,
		enabled: index === 0,
		targetDisplay: { label: 'example/private-project', icon: Codicon.cloud },
		externalResource: URI.parse(`https://github.com/example/private-project/agents/automations/${automation.id}`),
		schedule: { ...automation.schedule, interval: 'daily' as const, scheduleHour: 9, timeZone: 'UTC' as const },
	}));
	const runs: IAutomationRun[] = (['pending', 'running', 'completed', 'failed'] as const).map((status, index) => ({
		id: `cloud-run-${index}`, automationId: automations[0].id, status, trigger: 'external',
		startedAt: new Date(new Date().setHours(9, index * 10, 0, 0)).toISOString(),
		externalResource: URI.parse(`https://github.com/example/private-project/tasks/task-${index}`),
		...(index > 0 ? { sessionResource: URI.parse(`copilot-cloud-agent:/task/task-${index}`) } : {}),
		...(status === 'running' ? { needsInput: true, statusDescription: 'Needs input on GitHub' } : {}),
		...(status === 'failed' ? { errorMessage: 'Cancelled' } : {}),
	}));
	return { automations, runs };
}

function createRepositoryOnlyData(): IAutomationsFixtureData {
	return {
		automations: createPopulatedData().automations.slice(0, 2).map(automation => ({
			...automation,
			ownership: 'repository',
			isCreatedByCurrentUser: true,
			targetDisplay: { label: 'example/private-project', icon: Codicon.cloud },
		})),
		runs: [],
	};
}

function createStateAutomations(ownership: 'user' | 'repository', state: 'Empty' | 'Enabled' | 'Mixed' | 'Disabled'): IAutomationDescriptor[] {
	const enabledStates = state === 'Empty' ? [] : state === 'Mixed' ? [true, false] : [state === 'Enabled'];
	const label = ownership === 'user' ? 'Personal' : 'Shared';
	return enabledStates.map(enabled => createAutomation({
		id: `${ownership}-${enabled ? 'enabled' : 'disabled'}`,
		name: `${label} ${enabled ? 'enabled' : 'disabled'}`,
		prompt: 'Review recent changes and suggest focused improvements.',
		schedule: { interval: 'hourly', scheduleHour: 0, scheduleMinute: 0, scheduleDay: 0 },
		ownership,
		enabled,
		isCreatedByCurrentUser: true,
		targetDisplay: { label: ownership === 'user' ? 'vscode' : 'example/project', icon: Codicon.folder },
	}));
}

function createPopulatedData(): IAutomationsFixtureData {
	const today = new Date();
	today.setHours(9, 15, 0, 0);
	const yesterday = new Date(today);
	yesterday.setDate(today.getDate() - 1);
	yesterday.setHours(15, 30, 0, 0);

	const automations: readonly IAutomationDescriptor[] = [
		createAutomation({
			id: 'daily-review',
			name: 'Daily code review',
			prompt: 'Review recent changes for correctness, missing tests, and regressions.',
			schedule: { interval: 'manual', scheduleHour: 9, scheduleMinute: 0, scheduleDay: 0 },
		}),
		createAutomation({
			id: 'dependency-audit',
			name: 'Dependency audit',
			prompt: 'Check dependencies for available security updates and summarize recommended changes, including their impact and any migration steps needed before upgrading.',
			schedule: { interval: 'weekly', scheduleHour: 10, scheduleMinute: 30, scheduleDay: 1 },
			enabled: false,
		}),
		createAutomation({
			id: 'issue-triage',
			name: 'Issue triage',
			prompt: 'Review new issues, group duplicates, and suggest labels for the maintainers.',
			schedule: { interval: 'hourly', scheduleHour: 0, scheduleMinute: 0, scheduleDay: 0 },
			target: { kind: 'quickChat', providerId: 'fixture', sessionTypeId: 'fixture' },
		}),
	];

	const runs: readonly IAutomationRun[] = [
		createRun('daily-review-starting', 'daily-review', 'pending', today, undefined, false),
		createRun('daily-review-run', 'daily-review', 'completed', today),
		createRun('dependency-audit-run', 'dependency-audit', 'running', today),
		createRun('issue-triage-run', 'issue-triage', 'failed', yesterday, 'The repository could not be reached.', false),
	];

	return { automations, runs };
}

function createAutomation(overrides: Partial<IAutomationDescriptor>): IAutomationDescriptor {
	const now = new Date().toISOString();
	return {
		id: 'automation',
		name: 'Automation',
		prompt: 'Run the automation.',
		schedule: { interval: 'manual', scheduleHour: 0, scheduleMinute: 0, scheduleDay: 0 },
		target: { kind: 'workspace', folderUri: WORKSPACE, isolation: { kind: 'default' } },
		enabled: true,
		createdAt: now,
		updatedAt: now,
		...overrides,
	};
}

function createRun(id: string, automationId: string, status: IAutomationRun['status'], startedAt: Date, errorMessage?: string, hasSession = true): IAutomationRun {
	return {
		id,
		automationId,
		status,
		trigger: 'schedule',
		sessionResource: hasSession ? URI.parse(`vscode-chat-session://fixture/${id}`) : undefined,
		startedAt: startedAt.toISOString(),
		completedAt: status === 'completed' || status === 'failed' ? startedAt.toISOString() : undefined,
		errorMessage,
	};
}
