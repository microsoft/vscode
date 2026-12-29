/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../base/common/codicons.js';
import { constObservable, derived, IObservable, ISettableObservable, observableValue } from '../../../../base/common/observable.js';
import { IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { IChatSessionContext } from './activeChatSessionService.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { AICustomizationManagementSection, AICustomizationScope, AICustomizationSource, BUILTIN_STORAGE } from './aiCustomizationWorkspaceService.js';
import { PromptsType, Target } from './promptSyntax/promptTypes.js';
import { AGENT_MD_FILENAME } from './promptSyntax/config/promptFileLocations.js';
import { IAgentSource, IChatPromptSlashCommand, ICustomAgent, IPromptsService, IResolvedChatPromptSlashCommand, matchesSessionType, PromptsStorage } from './promptSyntax/service/promptsService.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { SessionType } from './chatSessionsService.js';
import { CustomAgent } from './promptSyntax/service/promptsServiceImpl.js';
import { ExtensionIdentifier } from '../../../../platform/extensions/common/extensions.js';
import { getCanonicalPluginCommandId } from './plugins/agentPluginService.js';
import { getChatSessionType, LocalChatSessionUri } from './model/chatUri.js';
import { type CustomizationDisabledReason } from '../../../../platform/agentHost/common/customizationEnablement.js';
import { isAgentBuiltinCustomizationUri } from '../../../../platform/agentHost/common/agentHostCustomizationUri.js';
import { CustomizationEnablementKind } from '../../../../platform/agentHost/common/state/protocol/state.js';
import type { IMcpServerCustomizationMigrationCandidate, IMcpServerCustomizationMigrationResult, McpServerCustomizationMigration } from './promptSyntax/service/customizationMigrationService.js';
import type { ICustomizationMarketplaceInstallProvider } from './customizationMarketplaceInstallService.js';
import type { ICustomizationMarketplaceSourcePage, ICustomizationMarketplaceSourceQuery, ICustomizationMarketplaceSourceRecoveryAction } from '../../../../platform/customizationMarketplace/common/customizationMarketplaceService.js';
import type { IMcpServerConfiguration } from '../../../../platform/mcp/common/mcpPlatformTypes.js';
import type { AgentModelCatalogStatus } from '../../../../platform/agentHost/common/agentModelCatalogStatus.js';
import type { ICustomizationHarness, ICustomizationHarnessOperations } from './customizationHarness/customizationHarness.js';


export const ICustomizationHarnessService = createDecorator<ICustomizationHarnessService>('customizationHarnessService');

/**
 * Override for a management section's create-button behavior.
 */
export interface ISectionOverride {
	/**
	 * Label for the primary button. Required when `commandId` or `rootFile`
	 * is set. Ignored otherwise (the widget uses its default label).
	 */
	readonly label?: string;
	/** When set, the primary button invokes this command (e.g. hooks quick pick). */
	readonly commandId?: string;
	/** When set, the primary button creates this file at the workspace root. */
	readonly rootFile?: string;
	/**
	 * Custom type label for the dropdown workspace/user create actions
	 * (e.g. "Rule" instead of "Instruction"). When undefined, the
	 * section's default type label is used.
	 */
	readonly typeLabel?: string;
	/**
	 * Root-level file shortcuts added to the dropdown (e.g. `['AGENTS.md']`).
	 * Each entry creates a "New {filename}" action that creates the file at
	 * the workspace root. Harnesses that don't support a file simply omit it.
	 */
	readonly rootFileShortcuts?: readonly string[];
	/**
	 * File extension override for new files created under this section.
	 * When set, files are created with this extension (e.g. `.md` for
	 * Claude rules) instead of the default for the prompt type
	 * (e.g. `.instructions.md`).
	 */
	readonly fileExtension?: string;
}

export interface ICustomizationItemAction {
	readonly id: string;
	readonly label: string;
	readonly tooltip?: string;
	readonly icon?: ThemeIcon;
	readonly enabled?: boolean;
	/** Checked state for an action that can also be presented as an inline toggle. */
	readonly checked?: boolean;
	/** Scope targeted by an inline enablement toggle or scope-changing action. */
	readonly scope?: 'global' | 'workspace';
	run(): void | Promise<void>;
}

export type CustomizationMcpServerCompatibilityKind = 'supported' | 'partiallySupported' | 'unsupported' | 'unknown';

export interface ICustomizationMcpServerCompatibility {
	readonly id: string;
	readonly kind: CustomizationMcpServerCompatibilityKind;
	/** Localized reasons for non-supported compatibility states. */
	readonly details?: readonly string[];
}

export interface ICustomizationMcpServerCompatibilityScope extends IDisposable {
	readonly servers: IObservable<readonly ICustomizationMcpServerCompatibility[]>;
	/** Whether the current server compatibility assessment has settled. */
	readonly isResolved: IObservable<boolean>;
}

export interface ICustomizationMcpServerCompatibilityProvider {
	acquire(sessionResource: URI): ICustomizationMcpServerCompatibilityScope | undefined;
}

export interface ICustomizationMcpServerMigrationProvider {
	computeMigration(sessionResource: URI, token: CancellationToken): Promise<McpServerCustomizationMigration>;
	migrate(sessionResource: URI, candidates: readonly IMcpServerCustomizationMigrationCandidate[]): Promise<IMcpServerCustomizationMigrationResult>;
}

export interface ICustomizationMarketplaceSearchProvider {
	/**
	 * Returns `undefined` when the provider cannot search in the current session,
	 * allowing the workbench to use its compatibility catalog transport.
	 */
	query(sessionResource: URI, options: ICustomizationMarketplaceSourceQuery, token: CancellationToken): Promise<ICustomizationMarketplaceSourcePage | undefined>;
	/** Retrieves an ordered saved feed using the same authentication and installation authority as search. */
	getFeed?(sessionResource: URI, feedId: string, token: CancellationToken): Promise<ICustomizationMarketplaceSourcePage>;
	/** Optional explicit recovery for the provider's current source failure. */
	getRecoveryAction?(): ICustomizationMarketplaceSourceRecoveryAction | undefined;
}

export interface ICustomizationMarketplaceInfo {
	readonly name: string;
	readonly source: string;
	readonly isDefault: boolean;
	readonly managed: boolean;
	readonly available: boolean;
	/** Set when the user's GitHub Team provides this marketplace. */
	readonly team?: boolean;
	/**
	 * Whether installed plugins from this marketplace auto-update. Undefined when unknown or owned elsewhere,
	 * for example for built-in or Team marketplaces.
	 */
	readonly autoUpdate?: boolean;
	/** Set when the admin determines `autoUpdate` through managed settings, so the user can't change it. */
	readonly autoUpdateManaged?: boolean;
}

export interface ICustomizationMarketplaceRemoveResult {
	readonly removed: boolean;
	readonly dependentPlugins?: readonly string[];
}

export interface ICustomizationMarketplaceRefreshResult {
	readonly name: string;
	readonly success: boolean;
	readonly error?: string;
}

export interface ICustomizationMarketplaceManagementProvider {
	/**
	 * Fires when provider state that may affect the marketplace list changes. Consumers should
	 * list marketplaces again and treat an identical list as unchanged, because this also fires
	 * for unrelated customization activity such as MCP server status changes.
	 */
	readonly onDidChange: Event<void>;
	/**
	 * Fires when marketplace contents may have changed even if the marketplace list is identical,
	 * for example after a marketplace is added, removed, or refreshed.
	 */
	readonly onDidChangeMarketplaces: Event<void>;
	list(sessionResource: URI): Promise<readonly ICustomizationMarketplaceInfo[]>;
	/** Omit the session for a global mutation through the owning provider. */
	add(sessionResource: URI | undefined, source: string): Promise<ICustomizationMarketplaceInfo>;
	queryMarketplace(sessionResource: URI, marketplace: ICustomizationMarketplaceInfo, options: ICustomizationMarketplaceSourceQuery, token: CancellationToken): Promise<ICustomizationMarketplaceSourcePage>;
	remove(sessionResource: URI, name: string, force?: boolean): Promise<ICustomizationMarketplaceRemoveResult>;
	refresh(sessionResource: URI, name?: string): Promise<readonly ICustomizationMarketplaceRefreshResult[]>;
	/** Persists the marketplace's auto-update preference, which the harness runtime applies itself. */
	setAutoUpdate?(name: string, enabled: boolean): Promise<void>;
}

/**
 * Update availability for one installed plugin. When `error` is set, availability is unknown and
 * must not be presented as up to date.
 */
export interface ICustomizationPluginUpdateCheck {
	readonly name: string;
	readonly marketplace: string;
	readonly updateAvailable: boolean;
	readonly installedVersion?: string;
	readonly latestVersion?: string;
	readonly error?: string;
}

export interface ICustomizationPluginUpdateResult {
	readonly name: string;
	readonly marketplace: string;
	readonly success: boolean;
	readonly previousVersion?: string;
	readonly newVersion?: string;
	readonly changed?: boolean;
	readonly warnings?: readonly string[];
	readonly error?: string;
}

/** Checks for and applies plugin updates through the harness that owns plugin installation state. */
export interface ICustomizationPluginUpdateProvider {
	/** Fires when update availability may have changed, for example after plugins or marketplaces changed. */
	readonly onDidChangeUpdates: Event<void>;
	/** Compares installed plugins with cached catalogs without fetching. Requires an active session. */
	checkForUpdates(sessionResource: URI): Promise<readonly ICustomizationPluginUpdateCheck[]>;
	/** Refreshes marketplace catalogs, then compares installed plugins with them. */
	refreshAndCheckForUpdates(sessionResource: URI, marketplace?: string): Promise<readonly ICustomizationPluginUpdateCheck[]>;
	/** Updates the given `name@marketplace` specs, or every installed plugin when omitted. */
	update(plugins?: readonly string[], sessionResource?: URI): Promise<readonly ICustomizationPluginUpdateResult[]>;
}

export interface ICustomizationMcpConfigurationProvider {
	/** Names a provider-owned destination that does not require a client-side configuration file. */
	readonly label?: string;
	addGlobal(name: string, config: IMcpServerConfiguration): Promise<void>;
}

export interface ICustomizationPluginInstallProvider {
	installFromSource(sessionResource: URI, source: string): Promise<void>;
}

/**
 * Describes a single harness option for the UI toggle.
 */
export interface IHarnessDescriptor {
	/**
	 * The harness/session-type identifier.
	 */
	readonly id: string;
	readonly label: string;
	readonly icon: ThemeIcon;
	/**
	 * Name of the agent without qualifiers such as the remote host, used to
	 * label the customizations built into the agent. Defaults to {@link label}.
	 */
	readonly agentLabel?: string;
	/**
	 * The target whose custom agent format this harness supports.
	 */
	readonly customAgentTarget?: Target;
	/** Authoritative model discovery state when supplied by the harness. */
	readonly modelCatalogueStatus?: IObservable<AgentModelCatalogStatus | undefined>;
	/**
	 * Management sections that should be hidden when this harness is active.
	 * For example, Claude does not support prompt files so the Prompts
	 * section is hidden.
	 */
	readonly hiddenSections?: readonly string[];
	/**
	 * When `true`, the "Generate with AI" sparkle button is hidden and replaced
	 * with a plain "New X" manual-creation button (like sessions).
	 */
	readonly hideGenerateButton?: boolean;
	/**
	 * Customization types that keep the "Generate with AI" button even when
	 * {@link hideGenerateButton} is `true`.
	 */
	readonly showGenerateButtonFor?: readonly PromptsType[];
	/**
	 * Per-section overrides for the create button behavior.
	 *
	 * A `commandId` entry replaces the button entirely with a command invocation.
	 *
	 * A `rootFile` entry makes the primary button create a specific file
	 * at the workspace root (e.g. Claude instructions → `CLAUDE.md`).
	 * When combined with `typeLabel`, the dropdown create actions use
	 * that label instead of the section's default (e.g. "Rule" instead
	 * of "Instruction").
	 */
	readonly sectionOverrides?: ReadonlyMap<string, ISectionOverride>;
	/**
	 * The chat agent ID that must be registered for this harness to appear.
	 * When `undefined`, the harness is always available (e.g. Local).
	 */
	readonly requiredAgentId?: string;
	/**
	 * When set, this harness is backed by an extension-contributed provider
	 * that can supply customization items directly (bypassing promptsService
	 * discovery and filtering).
	 */
	readonly itemProvider?: ICustomizationItemProvider;
	/**
	 * When `true`, the "Troubleshoot" action is available in item context
	 * menus. This opens chat with the `/troubleshoot` command pre-filled
	 * for the selected customization.
	 */
	readonly supportsTroubleshoot?: boolean;
	/**
	 * When set, this harness uses an opt-out sync model where all eligible
	 * local customizations are synced by default. The UI shows disable
	 * affordances when this harness is active.
	 */
	readonly syncProvider?: ICustomizationSyncProvider;
	/**
	 * Optional plugin-management actions shown in the Plugins section add menu.
	 * Harnesses can use these to add environment-specific commands alongside
	 * the default install-from-source action (for example, configuring plugins on
	 * a remote agent host). The create action remains a separate toolbar button.
	 */
	readonly pluginActions?: readonly ICustomizationItemAction[];
	/**
	 * Local MCP collection identifiers that do not apply to this harness.
	 * Host-published MCP servers remain visible even when their local counterpart
	 * belongs to a hidden collection.
	 */
	readonly hiddenMcpServerCollectionIds?: readonly string[];
	/**
	 * Supplies harness-specific compatibility for MCP servers in the active session.
	 */
	readonly mcpServerCompatibilityProvider?: ICustomizationMcpServerCompatibilityProvider;
	/**
	 * Supplies harness-specific MCP server migration behavior.
	 */
	readonly mcpServerMigrationProvider?: ICustomizationMcpServerMigrationProvider;
	/** Provisionally routes harness-owned global MCP configuration. */
	readonly mcpConfigurationProvider?: ICustomizationMcpConfigurationProvider;
	/** Installs plugin sources through the harness instead of VS Code's plugin configuration. */
	readonly pluginInstallProvider?: ICustomizationPluginInstallProvider;
	/** Supplies authoritative installation inventory and mutations for this harness. */
	readonly marketplaceInstallProvider?: ICustomizationMarketplaceInstallProvider;
	/** Supplies a harness-native replacement for the public customization catalog. */
	readonly marketplaceSearchProvider?: ICustomizationMarketplaceSearchProvider;
	/** Supplies authoritative marketplace inventory and mutations for this harness. */
	readonly marketplaceManagementProvider?: ICustomizationMarketplaceManagementProvider;
	/**
	 * The harness's customization operations. The Plugins section uses them for installed plugins; they will
	 * replace the operation providers above as the other sections move to them.
	 */
	readonly operations?: ICustomizationHarness;
	/** Checks for and applies plugin updates through the harness runtime. */
	readonly pluginUpdateProvider?: ICustomizationPluginUpdateProvider;
}

/** Organization control over a single customization. */
export interface ICustomizationOrganizationControl {
	/**
	 * Enabled state the organization requires. Undefined when the organization
	 * supplies the customization without locking its enablement.
	 */
	readonly requiredEnabled?: boolean;
}

/**
 * Identifies who supplied a built-in or account customization.
 * `label` is optional for `harness`, which defaults to the active harness name.
 */
export interface ICustomizationOrigin {
	readonly kind: 'vscode' | 'harness' | 'account';
	readonly label?: string;
}

/**
 * Represents a customization item provided by any source.
 */
export interface ICustomizationItem {
	/** Optional stable identity used by list widgets when URI alone is not unique. */
	readonly itemKey?: string;
	readonly uri: URI;
	readonly type: string;
	readonly name: string;
	readonly description?: string;
	/** Customization source (local, user, extension, plugin, builtin). Set by providers that know the source. */
	readonly source: AICustomizationSource;
	/** The extension identifier that contributed this customization, if any. */
	readonly extensionId: string | undefined;
	/** The URI of the plugin that contributed this customization, if any. */
	readonly pluginUri: URI | undefined;
	/** Human-readable name of the plugin that contributed this customization, if any. */
	readonly pluginLabel?: string;
	/** Server-reported loading status for this customization. */
	readonly status?: 'loading' | 'loaded' | 'degraded' | 'error';
	/** Human-readable status detail (e.g. error message or warning). */
	readonly statusMessage?: string;
	/** Whether this customization is active, independent of whether its enablement can be changed. */
	readonly enabled?: boolean;
	/** Host-published reason for a disabled customization. */
	readonly disabledReason?: CustomizationDisabledReason;
	/** Set when the user's organization manages this customization. */
	readonly organizationControl?: ICustomizationOrganizationControl;
	/** Set when the user's GitHub Team provides this customization. Provenance only; it doesn't restrict enablement. */
	readonly teamProvided?: boolean;
	/** When set, items with the same groupKey are displayed under a shared collapsible header. */
	readonly groupKey?: string;
	/**
	 * Internal display grouping derived from the source or parent configuration.
	 * When omitted, the normalizer derives it from {@link source}.
	 */
	readonly scope?: AICustomizationScope;
	/**
	 * Supplier of a built-in or account customization, used to subgroup items
	 * within their scope. Plugin and extension origins come from
	 * {@link pluginUri} and {@link extensionId}.
	 */
	readonly origin?: ICustomizationOrigin;
	/** Set when the item was synced from this client to a remote agent environment. */
	readonly delivery?: 'syncedFromClient';
	/** Human-readable name of the extension that contributed this customization, if any. */
	readonly extensionLabel?: string;
	/** When set, shows a small inline badge next to the item name (e.g. an applyTo glob pattern). */
	readonly badge?: string;
	/** Tooltip shown when hovering the badge. */
	readonly badgeTooltip?: string;
	/**
	 * Whether this customization item can be invoked by the user.
	 * Relevant for prompt / skill and custom agents
	 */
	readonly userInvocable?: boolean;
	readonly argumentHint?: string;
	/** Optional inline/context-menu actions specific to this item. */
	readonly actions?: readonly ICustomizationItemAction[];
}

export type AgentFileToolAvailability = 'available' | 'unavailable' | 'disabled';

export interface IAgentFileToolInventoryEntry {
	readonly name: string;
	readonly description?: string;
	readonly availability: AgentFileToolAvailability;
}

export function isPluginCustomizationItem(item: { readonly type: string }): boolean {
	return item.type === 'plugin' || item.type === AICustomizationManagementSection.Plugins;
}

/**
 * Legacy group keys that providers used to emit for agent-host provenance.
 * They are not storage groups; they map to {@link ICustomizationItem.delivery}.
 */
const LEGACY_SYNCED_FROM_CLIENT_GROUP_KEY = 'remote-client';
const LEGACY_HOST_GROUP_KEY = 'remote-host';

/**
 * Returns whether an item was synced from this client to a remote agent
 * environment, honoring the legacy `remote-client` group key.
 */
export function isSyncedFromClientCustomizationItem(item: Pick<ICustomizationItem, 'delivery' | 'groupKey'>): boolean {
	return item.delivery === 'syncedFromClient' || item.groupKey === LEGACY_SYNCED_FROM_CLIENT_GROUP_KEY;
}

/**
 * Returns whether a group key is a legacy agent-host provenance key rather
 * than a display group.
 */
export function isLegacyDeliveryGroupKey(groupKey: string | undefined): boolean {
	return groupKey === LEGACY_SYNCED_FROM_CLIENT_GROUP_KEY || groupKey === LEGACY_HOST_GROUP_KEY;
}

export function getCustomizationDisabledLabel(reason: CustomizationDisabledReason | undefined): string {
	if (reason?.source === 'plugin') {
		return localize('customizationDisabledPlugin', "Disabled (Plugin)");
	}
	switch (reason?.scope) {
		case CustomizationEnablementKind.Workspace:
			return localize('customizationDisabledWorkspace', "Disabled (Workspace)");
		case CustomizationEnablementKind.Session:
			return localize('customizationDisabledSession', "Disabled (Session)");
		case CustomizationEnablementKind.Global:
		case undefined:
			return localize('customizationDisabled', "Disabled");
	}
}

/**
 * Provider interface for extension-contributed harnesses that supply
 * customization items directly from their SDK.
 */
export interface ICustomizationItemProvider {
	/**
	 * Event that fires when the provider's customizations change.
	 */
	readonly onDidChange: Event<void>;
	/**
	 * Provide the customization items this harness supports.
	 *
	 * @param sessionResource URI of the chat session whose
	 *   customizations should be included. Providers that surface
	 *   session-scoped state (e.g. an agent host) should read from
	 *   this session.
	 */
	provideChatSessionCustomizations(sessionResource: URI, token: CancellationToken): Promise<ICustomizationItem[] | undefined>;

	/**
	 * Provide the custom agents this harness supports.
	 *
	 * @param sessionResource URI of the chat session whose
	 *   customizations should be included. Providers that surface
	 *   session-scoped state (e.g. an agent host) should read from
	 *   this session.
	 */
	provideCustomAgents?(sessionResource: URI, token: CancellationToken): Promise<readonly ICustomAgent[]>;

	/**
	 * Provides the tools accepted by custom agent files for this harness session.
	 * `undefined` means the dynamic inventory is not authoritative yet and must not be used for unknown-value diagnostics.
	 */
	provideAgentFileTools?(sessionResource: URI, token: CancellationToken): Promise<readonly IAgentFileToolInventoryEntry[] | undefined>;

	/**
	 * Provide the directories where new customization files of the given
	 * type can be created for this session. The result includes both
	 * workspace-scoped and user-scoped folders; the caller is responsible
	 * for partitioning them by storage target.
	 *
	 * @param sessionResource URI of the chat session whose
	 *   creation locations should be returned.
	 */
	provideSourceFolders?(sessionResource: URI, type: PromptsType, token: CancellationToken): Promise<readonly ICustomizationSourceFolder[] | undefined>;

	/**
	 * Provide messages about the customizations of the given type as a whole, such as
	 * files that failed to load, shown above the section's list rather than as items.
	 */
	provideSectionNotices?(sessionResource: URI, type: PromptsType, token: CancellationToken): Promise<readonly ICustomizationSectionNotice[] | undefined>;

	/**
	 * Returns the readiness of the most recent source-folder discovery for this session.
	 * Providers that do not expose this treat a completed empty result as authoritative.
	 */
	getSourceFolderReadiness?(sessionResource: URI): CustomizationSourceFolderReadiness;

	/**
	 * Returns the opaque workspace group containing a customization.
	 */
	getWorkspaceGroupId?(sessionResource: URI, resource: URI): string | undefined;
}

export type CustomizationSourceFolderReadiness = 'loading' | 'ready' | 'unavailable';

/**
 * A message about a section's customizations as a whole, such as files that failed to load.
 */
export interface ICustomizationSectionNotice {
	readonly severity: 'warning' | 'error';
	/** Short summary, such as "Some hook files could not be loaded". */
	readonly title: string;
	/** Details, one per line. */
	readonly message: string;
}

/**
 * A directory where new customization files of a given type can be created.
 */
export interface ICustomizationSourceFolder {
	readonly uri: URI;
	/** Display label for the picker when multiple folders are offered. */
	readonly label: string;
	/** Customization source for this folder (typically 'local' or 'user' for writable creation locations). */
	readonly source: AICustomizationSource;
	/** Opaque provider-defined identity shared by folders that belong to the same destination. */
	readonly destinationGroupId?: string;
	/** Opaque provider-defined identity shared by folders that belong to the same workspace root. */
	readonly workspaceGroupId?: string;
}

/**
 * Provider interface for harnesses that use an opt-out sync model.
 *
 * Every eligible local customization is synced by default; the user
 * can disable individual items. The persisted set captures only the
 * user's opt-outs.
 */
export interface ICustomizationSyncProvider {
	readonly onDidChange: Event<void>;
	isDisabled(uri: URI): boolean;
	setDisabled(uri: URI, disabled: boolean): void;
}

/**
 * Service that manages the active customization harness and provides
 * per-type storage source filters based on the selected harness.
 *
 * The default (core) registration exposes a single "VS Code" harness
 * that shows all storage sources. The sessions window overrides this
 * to provide CLI-scoped harnesses.
 */
export interface ICustomizationHarnessService {
	readonly _serviceBrand: undefined;

	/**
	 * The resource used for customization queries, including harness-specific untitled lookups.
	 * Use `IActiveChatSessionService` to determine whether the current composer has a session.
	 */
	readonly activeSessionResource: IObservable<URI>;

	/**
	 * The currently active harness.
	 */
	readonly activeHarness: IObservable<string>;

	/**
	 * The customization operations of the active harness, bound to {@link activeSessionResource}; `undefined` when
	 * the harness has none. Read it with a reader: the binding is released when the harness or session changes and
	 * when nothing observes it anymore, so a value read without one may already be released.
	 */
	readonly activeOperations: IObservable<ICustomizationHarnessOperations | undefined>;

	/**
	 * All harnesses available in this window.
	 * When only one harness is available the UI should hide the toggle.
	 */
	readonly availableHarnesses: IObservable<readonly IHarnessDescriptor[]>;

	/**
	 * Finds the descriptor of the harness with the given id, or `undefined` if no such harness exists.
	 * @param sessionType The harness id (sessionType)
	 */
	findHarnessById(sessionType: string): IHarnessDescriptor | undefined;

	/**
	 * Finds the harness descriptor that owns the given session resource.
	 */
	getDescriptorForSession(sessionResource: URI): IHarnessDescriptor | undefined;

	/**
	 * Pins customization queries to an explicit session until the binding is disposed.
	 */
	bindSession(sessionResource: URI): IDisposable;

	/**
	 * Returns the descriptor of the currently active harness.
	 */
	getActiveDescriptor(): IHarnessDescriptor;

	/**
	 * Registers an external harness contributed by an extension.
	 * The harness appears in the UI toggle alongside static harnesses.
	 * Returns a disposable that removes the harness when disposed.
	 */
	registerExternalHarness(descriptor: IHarnessDescriptor): IDisposable;


	/**
	 * Fires when one of the provided slash commands changes.
	 */
	readonly onDidChangeSlashCommands: Event<{ readonly sessionType: string }>;

	/**
	 * Fires when one of the provided custom agents changes.
	 */
	readonly onDidChangeCustomAgents: Event<{ readonly sessionType: string }>;

	/**
	 * Returns the prompt and skill slash commands for the given session type.
	 * Provider-backed harnesses contribute their own items directly; the default
	 * VS Code harness falls back to the core prompts service.
	 *
	 * @param sessionResource URI of the chat session whose customizations
	 *   should be considered. Forwarded to the underlying
	 *   {@link ICustomizationItemProvider.provideChatSessionCustomizations}.
	 */
	getSlashCommands(sessionResource: URI, token: CancellationToken): Promise<readonly IChatPromptSlashCommand[]>;

	/**
	 * Returns the custom agents for the given session type.
	 * Provider-backed harnesses select items via their own provider and resolve
	 * details via the core prompts service.
	 *
	 * @param sessionResource URI of the chat session whose customizations
	 *   should be considered. Forwarded to the underlying
	 *   {@link ICustomizationItemProvider.provideChatSessionCustomizations}.
	 */
	getCustomAgents(sessionResource: URI, token: CancellationToken): Promise<readonly ICustomAgent[]>;

	/**
	 * Resolves a slash command to its full metadata, including the parsed prompt file for prompt commands.
	 * Provider-backed harnesses resolve their own items directly; the default VS Code harness falls back to the core prompts service.
	 *
	 * @param sessionResource URI of the chat session whose customizations
	 *   should be considered when looking up the slash command.
	 */
	resolvePromptSlashCommand(name: string, sessionResource: URI, token: CancellationToken): Promise<IResolvedChatPromptSlashCommand | undefined>;

	/**
	 * Returns the best session resource to use for a harness lookup.
	 * Implementations should prefer the most recently used session for the
	 * given harness and fall back to an untitled session resource.
	 */
	getSessionResourceForHarness(harnessId: string): URI;
}

// #region Shared descriptor constants

/**
 * Empty descriptor returned when no harness is registered yet.
 */
const EMPTY_DESCRIPTOR: IHarnessDescriptor = {
	id: '',
	label: '',
	icon: Codicon.sparkle,
};


// #endregion

// #region Harness descriptor factories

/**
 * Builds the full source list from the base set (local, user, plugin)
 * plus any additional sources specific to the window type.
 *
 * Core passes `[PromptsStorage.extension]`; sessions passes its
 * BUILTIN_STORAGE constant.
 */

/**
 * Creates a "VS Code" harness descriptor that shows all storage sources
 * with no user-root restrictions.
 */
export function createVSCodeHarnessDescriptor(): IHarnessDescriptor {
	return {
		id: SessionType.Local,
		label: localize('harness.local', "Local"),
		icon: ThemeIcon.fromId(Codicon.vm.id),
		supportsTroubleshoot: true,
		hiddenSections: [AICustomizationManagementSection.Tools],
		sectionOverrides: new Map([
			[AICustomizationManagementSection.Instructions, {
				rootFileShortcuts: [AGENT_MD_FILENAME],
			}],
		]),
	};
}

// #endregion

// #region Base implementation

/**
 * Reusable base implementation of {@link ICustomizationHarnessService}.
 * Concrete registrations only need to supply the list of harness
 * descriptors and a default harness id.
 */
export class CustomizationHarnessServiceBase implements ICustomizationHarnessService {
	declare readonly _serviceBrand: undefined;
	private readonly _onDidChangeSlashCommands = new Emitter<{ readonly sessionType: string }>();
	readonly onDidChangeSlashCommands = this._onDidChangeSlashCommands.event;
	private readonly _onDidChangeCustomAgents = new Emitter<{ readonly sessionType: string }>();
	readonly onDidChangeCustomAgents = this._onDidChangeCustomAgents.event;
	private readonly _providerListeners: IDisposable[] = [];
	private _isDisposed = false;

	private readonly _sessionBinding = observableValue<{ readonly resource: URI } | undefined>(this, undefined);
	private readonly _activeSessionResource: IObservable<URI>;
	readonly activeSessionResource: IObservable<URI>;

	private readonly _activeHarness: IObservable<string>;
	readonly activeHarness: IObservable<string>;
	readonly activeOperations: IObservable<ICustomizationHarnessOperations | undefined>;

	private readonly _staticHarnesses: readonly IHarnessDescriptor[];
	private readonly _externalHarnesses: IHarnessDescriptor[] = [];
	private readonly _availableHarnesses: ISettableObservable<readonly IHarnessDescriptor[]>;
	readonly availableHarnesses: IObservable<readonly IHarnessDescriptor[]>;

	constructor(
		staticHarnesses: readonly IHarnessDescriptor[],
		defaultHarness: string,
		private readonly promptsService: IPromptsService,
		sessionContext: IObservable<IChatSessionContext | undefined> = constObservable(undefined),
	) {
		this._staticHarnesses = staticHarnesses;
		this.promptsService = promptsService;
		const defaultResource = this.getSessionResourceForHarness(defaultHarness);
		this._activeSessionResource = derived(this, reader => {
			const binding = this._sessionBinding.read(reader);
			if (binding) {
				return binding.resource;
			}
			const context = sessionContext.read(reader);
			return context?.sessionResource ?? (context?.sessionType ? this.getUntitledSessionResource(context.sessionType) : defaultResource);
		});
		this.activeSessionResource = this._activeSessionResource;
		this._activeHarness = derived(this, reader => {
			const context = sessionContext.read(reader);
			return this._sessionBinding.read(reader) || context?.sessionResource
				? getChatSessionType(this._activeSessionResource.read(reader))
				: context?.sessionType ?? defaultHarness;
		});
		this.activeHarness = this._activeHarness;
		this._availableHarnesses = observableValue<readonly IHarnessDescriptor[]>(this, [...this._staticHarnesses]);
		this.availableHarnesses = this._availableHarnesses;
		// Registering an unrelated harness keeps the same operations, so their binding survives it.
		const activeHarnessOperations = derived(this, reader => {
			const id = this._activeHarness.read(reader);
			return this._availableHarnesses.read(reader).find(harness => harness.id === id)?.operations;
		});
		this.activeOperations = derived(this, reader => {
			const harness = activeHarnessOperations.read(reader);
			return harness ? reader.store.add(harness.acquire(this._activeSessionResource.read(reader))).object : undefined;
		});
		this._rebindProviderListeners();
	}

	private _getAllHarnesses(): readonly IHarnessDescriptor[] {
		// External harnesses shadow static ones with the same id so that
		// extension-contributed harnesses can upgrade a built-in entry.
		const externalIds = new Set(this._externalHarnesses.map(h => h.id));
		return [
			...this._staticHarnesses.filter(h => !externalIds.has(h.id)),
			...this._externalHarnesses,
		];
	}

	private _refreshAvailableHarnesses(): void {
		if (this._isDisposed) {
			return;
		}
		this._availableHarnesses.set(this._getAllHarnesses(), undefined);
		this._rebindProviderListeners();
	}

	private _rebindProviderListeners(): void {
		for (const listener of this._providerListeners) {
			listener.dispose();
		}
		this._providerListeners.length = 0;
		for (const harness of this._getAllHarnesses()) {
			const provider = harness.itemProvider;
			if (!provider) {
				this._providerListeners.push(this.promptsService.onDidChangeSlashCommands(() => this._onDidChangeSlashCommands.fire({ sessionType: harness.id })));
				this._providerListeners.push(this.promptsService.onDidChangeCustomAgents(() => this._onDidChangeCustomAgents.fire({ sessionType: harness.id })));
			} else {
				this._providerListeners.push(provider.onDidChange(() => this._onDidChangeSlashCommands.fire({ sessionType: harness.id })));
				this._providerListeners.push(provider.onDidChange(() => this._onDidChangeCustomAgents.fire({ sessionType: harness.id })));
			}
		}
	}

	dispose(): void {
		this._isDisposed = true;
		for (const listener of this._providerListeners) {
			listener.dispose();
		}
		this._providerListeners.length = 0;
		this._onDidChangeSlashCommands.dispose();
		this._onDidChangeCustomAgents.dispose();
	}

	registerExternalHarness(descriptor: IHarnessDescriptor): IDisposable {
		this._externalHarnesses.push(descriptor);
		this._refreshAvailableHarnesses();
		return {
			dispose: () => {
				if (this._isDisposed) {
					return;
				}
				const idx = this._externalHarnesses.indexOf(descriptor);
				if (idx >= 0) {
					this._externalHarnesses.splice(idx, 1);
					this._refreshAvailableHarnesses();
				}
			}
		};
	}

	findHarnessById(id: string): IHarnessDescriptor | undefined {
		return this._getAllHarnesses().find(h => h.id === id);
	}

	getDescriptorForSession(sessionResource: URI): IHarnessDescriptor | undefined {
		return this.findHarnessById(getChatSessionType(sessionResource));
	}

	bindSession(sessionResource: URI): IDisposable {
		const binding = { resource: sessionResource };
		this._sessionBinding.set(binding, undefined);
		return toDisposable(() => {
			if (this._sessionBinding.get() === binding) {
				this._sessionBinding.set(undefined, undefined);
			}
		});
	}

	getActiveDescriptor(): IHarnessDescriptor {
		const descriptor = this.findHarnessById(this._activeHarness.get());
		return descriptor ?? EMPTY_DESCRIPTOR;
	}

	async getSlashCommands(sessionResource: URI, token: CancellationToken): Promise<readonly IChatPromptSlashCommand[]> {
		const sessionType = getChatSessionType(sessionResource);
		const harness = this.findHarnessById(sessionType);
		if (!harness || !harness.itemProvider) {
			const commands = await this.promptsService.getPromptSlashCommands(token);
			return commands.filter(command => matchesSessionType(command.sessionTypes, sessionType));
		}

		const items = await harness.itemProvider.provideChatSessionCustomizations(sessionResource, token);
		if (!items) {
			return [];
		}
		const result: IChatPromptSlashCommand[] = [];
		for (const item of items) {
			if ((item.enabled !== false) && (item.type === PromptsType.prompt || item.type === PromptsType.skill)) {
				// `IChatPromptSlashCommand.storage` is `PromptsStorage`, so coerce
				// the wider provider-supplied storage (which may be `BUILTIN_STORAGE`)
				// down to the closest narrow value.
				const storage = item.source;
				const narrowStorage: PromptsStorage = storage !== undefined && storage !== BUILTIN_STORAGE
					? storage as PromptsStorage
					: PromptsStorage.local;
				result.push({
					uri: item.uri,
					type: item.type as PromptsType.prompt | PromptsType.skill,
					name: item.pluginUri ? getCanonicalPluginCommandId({ uri: item.pluginUri, label: item.pluginLabel }, item.name) : item.name,
					description: item.description,
					argumentHint: item.argumentHint,
					userInvocable: item.userInvocable ?? true,
					storage: narrowStorage,
					sessionTypes: [sessionType],
				});
			}
		}
		return result;
	}

	async getCustomAgents(sessionResource: URI, token: CancellationToken): Promise<readonly ICustomAgent[]> {
		const sessionType = getChatSessionType(sessionResource);
		const harness = this.findHarnessById(sessionType);
		if (!harness || !harness.itemProvider) {
			const allAgents = await this.promptsService.getCustomAgents(token);
			return allAgents.filter(agent => matchesSessionType(agent.sessionTypes, sessionType));
		}

		if (harness.itemProvider.provideCustomAgents) {
			return harness.itemProvider.provideCustomAgents(sessionResource, token);
		}


		const items = await harness.itemProvider.provideChatSessionCustomizations(sessionResource, token);
		if (!items || token.isCancellationRequested) {
			return [];
		}

		const getSource = (item: ICustomizationItem): IAgentSource => {
			if (item.source === PromptsStorage.extension && item.extensionId) {
				return { storage: PromptsStorage.extension, extensionId: new ExtensionIdentifier(item.extensionId) };
			} else if (item.source === PromptsStorage.plugin && item.pluginUri) {
				return { storage: PromptsStorage.plugin, pluginUri: item.pluginUri };
			} else if (item.source === PromptsStorage.user) {
				return { storage: PromptsStorage.user };
			}
			return { storage: PromptsStorage.local };
		};

		const result: ICustomAgent[] = [];
		for (const item of items) {
			if (item.type === PromptsType.agent) {
				const promptFile = await this.promptsService.parseNew(item.uri, token);
				const extra = {
					name: item.name,
					description: item.description,
					sessionTypes: [sessionType],
					hooks: undefined,
					source: getSource(item),
					type: PromptsType.agent,
					enabled: item.enabled !== false,
				};
				result.push(CustomAgent.fromParsedPromptFile(promptFile, extra));
			}
		}
		return result;
	}

	public async resolvePromptSlashCommand(name: string, sessionResource: URI, token: CancellationToken): Promise<IResolvedChatPromptSlashCommand | undefined> {
		const commands = await this.getSlashCommands(sessionResource, token);
		const command = commands.find(cmd => cmd.name === name);
		if (command) {
			if (isAgentBuiltinCustomizationUri(command.uri)) {
				return command;
			}
			const parsedPromptFile = await this.promptsService.parseNew(command.uri, token);
			return {
				...command,
				userInvocable: parsedPromptFile.header?.userInvocable ?? command.userInvocable,
				argumentHint: parsedPromptFile.header?.argumentHint ?? command.argumentHint,
				parsedPromptFile,
			};
		}
		return undefined;
	}

	getSessionResourceForHarness(harnessId: string): URI {
		const activeSessionResource = this._activeSessionResource?.get();
		if (activeSessionResource && getChatSessionType(activeSessionResource) === harnessId) {
			return activeSessionResource;
		}
		return this.getUntitledSessionResource(harnessId);
	}

	private getUntitledSessionResource(harnessId: string): URI {
		if (harnessId === SessionType.Local) {
			return LocalChatSessionUri.getNewSessionUri();
		}

		return URI.from({ scheme: harnessId, path: '/untitled-2' });
	}
}

// #endregion
