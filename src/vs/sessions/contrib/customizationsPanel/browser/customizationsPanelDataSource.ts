/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { cancelOnDispose } from '../../../../base/common/cancellation.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { FileAccess } from '../../../../base/common/network.js';
import { equals } from '../../../../base/common/objects.js';
import { autorun, derived, derivedObservableWithCache, IObservable, IReader, observableFromEvent, observableSignalFromEvent, observableValue } from '../../../../base/common/observable.js';
import { isEqual } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { SYNCED_CUSTOMIZATION_SCHEME } from '../../../../platform/agentHost/common/agentHostCustomizationUri.js';
import { getCustomizationScopeEnablement, withCustomizationEnablement } from '../../../../platform/agentHost/common/customizationEnablement.js';
import { readRuntimePluginEnablement, type IRuntimePluginEnablement } from '../../../../platform/agentHost/common/meta/pluginEnablementMeta.js';
import { CustomizationEnablementKind, CustomizationType, McpServerStatus, type Customization, type CustomizationEnablement, type PluginCustomization } from '../../../../platform/agentHost/common/state/protocol/state.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { CustomizationMarketplaceConfiguration } from '../../../../platform/customizationMarketplace/common/customizationMarketplaceSources.js';
import { ExtensionIdentifier } from '../../../../platform/extensions/common/extensions.js';
import { ILabelService } from '../../../../platform/label/common/label.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { observableConfigValue } from '../../../../platform/observable/common/platformObservableUtils.js';
import { getPluginManagedByOrganizationMessage, getPluginPolicyEnablement, setAgentHostPluginEnablement } from '../../../../workbench/contrib/chat/browser/agentPluginActions.js';
import { getMcpServerDisplayLabel, IAgentHostCustomizationService } from '../../../../workbench/contrib/chat/browser/agentSessions/agentHost/agentHostCustomizationService.js';
import { AGENT_HOST_COPILOT_CLI_SESSION_TYPE, countEnabledCustomizationTools, IAgentHostToolSetEnablementService, ICountableToolSet, isCopilotCliSessionType } from '../../../../workbench/contrib/chat/browser/agentSessions/agentHost/agentHostToolSetEnablementService.js';
import { AICustomizationManagementEditor } from '../../../../workbench/contrib/chat/browser/aiCustomization/aiCustomizationManagementEditor.js';
import { AICustomizationManagementEditorInput } from '../../../../workbench/contrib/chat/browser/aiCustomization/aiCustomizationManagementEditorInput.js';
import { ICopilotConnectorsService } from '../../../../workbench/contrib/chat/browser/aiCustomization/copilotConnectorsService.js';
import { createInstalledPluginItem, getAgentHostMcpServerGroup, getClientBundledMcpServerEntry, getMcpEntryGroup, getMcpInstalledEntryIcon, IMcpInstalledEntry, isMcpServerCollectionVisible, McpEntryGroup } from '../../../../workbench/contrib/chat/browser/aiCustomization/mcpListWidget.js';
import { AICustomizationManagementSection, IAICustomizationWorkspaceService } from '../../../../workbench/contrib/chat/common/aiCustomizationWorkspaceService.js';
import { ICustomizationHarnessService } from '../../../../workbench/contrib/chat/common/customizationHarnessService.js';
import { ICustomizationMarketplaceInstallService } from '../../../../workbench/contrib/chat/common/customizationMarketplaceInstallService.js';
import { ContributionEnablementState, isContributionEnabled } from '../../../../workbench/contrib/chat/common/enablement.js';
import { isAgentHostTarget } from '../../../../workbench/contrib/chat/common/chatSessionsService.js';
import { IAgentPlugin, IAgentPluginService, setAgentPluginEnablement } from '../../../../workbench/contrib/chat/common/plugins/agentPluginService.js';
import { ILanguageModelToolsService } from '../../../../workbench/contrib/chat/common/tools/languageModelToolsService.js';
import { ExtensionState, IExtensionsWorkbenchService } from '../../../../workbench/contrib/extensions/common/extensions.js';
import { IMcpRegistry } from '../../../../workbench/contrib/mcp/common/mcpRegistryTypes.js';
import { IMcpServer, IMcpService, IMcpWorkbenchService, MCP_PLUGIN_COLLECTION_ID_PREFIX, McpConnectionState } from '../../../../workbench/contrib/mcp/common/mcpTypes.js';
import { IAgentHostMcpServer } from '../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import { CustomizationsPanelMcpServerState, CustomizationsPanelScope, getEnablementWrites, ICustomizationsPanelEnablement, ICustomizationsPanelExtension, ICustomizationsPanelInput, ICustomizationsPanelMcpServer, ICustomizationsPanelPlugin, ICustomizationsPanelRow } from '../common/customizationsPanelModel.js';

/**
 * What the Customizations panel shows and does. The panel reads {@link input} and routes every
 * action through here, so a fixture can render it without the services behind it.
 */
export interface ICustomizationsPanelDataSource {
	readonly input: IObservable<ICustomizationsPanelInput>;
	setEnabled(row: ICustomizationsPanelRow, scope: CustomizationsPanelScope, enabled: boolean): Promise<void>;
	/** Clears the row's workspace decision so the workspace follows the user decision. */
	useUserSetting(row: ICustomizationsPanelRow): Promise<void>;
	signIn(row: ICustomizationsPanelRow): Promise<void>;
	showOutput(row: ICustomizationsPanelRow): Promise<void>;
	showDetails(row: ICustomizationsPanelRow): Promise<void>;
	/** Opens the row's section in Customizations. */
	manage(row: ICustomizationsPanelRow): Promise<void>;
}

type PanelTarget =
	| { readonly kind: 'hostPlugin'; readonly session: URI; readonly customization: PluginCustomization; readonly local: IAgentPlugin | undefined; readonly clientUri: URI | undefined }
	| { readonly kind: 'hostMcp'; readonly session: URI; readonly server: IAgentHostMcpServer; readonly localId: string | undefined }
	| { readonly kind: 'localPlugin'; readonly plugin: IAgentPlugin }
	| { readonly kind: 'localMcp'; readonly server: IMcpServer }
	| { readonly kind: 'extension'; readonly toolSets: readonly { readonly id: string; readonly toolIds: readonly string[] }[] };

interface IPanelState {
	readonly session: URI;
	readonly input: ICustomizationsPanelInput;
	readonly targets: ReadonlyMap<string, PanelTarget>;
}

interface IResolvedRuntimePlugin {
	/** The published state this was resolved from. */
	readonly published: IRuntimePluginEnablement | undefined;
	readonly customization: Customization;
}

interface IResolvedRuntimePlugins {
	readonly session: URI;
	readonly plugins: ReadonlyMap<string, IResolvedRuntimePlugin>;
}

const PLUGIN_ID_PREFIX = 'plugin:';
const MCP_ID_PREFIX = 'mcp:';
const EXTENSION_ID_PREFIX = 'extension:';

function getSourceLabel(group: McpEntryGroup): string {
	switch (group) {
		case 'workspace': return localize('customizationsPanel.source.workspace', "Workspace");
		case 'application': return localize('customizationsPanel.source.builtIn', "Built-in");
		default: return localize('customizationsPanel.source.user', "User");
	}
}

function getMarketplaceLabel(): string {
	return localize('customizationsPanel.source.marketplace', "Marketplace");
}

function getWorkspaceDecision(enablement: readonly CustomizationEnablement[] | undefined): boolean | undefined {
	return enablement?.find(decision => decision.kind === CustomizationEnablementKind.Workspace)?.enabled;
}

function isSyntheticBundle(customization: Customization): boolean {
	try {
		return URI.parse(customization.uri).scheme === SYNCED_CUSTOMIZATION_SCHEME;
	} catch {
		return false;
	}
}

/**
 * A runtime that retries a failed server reports it as starting before it fails again. Keeping it
 * failed until it runs or stops keeps its row's status icon and action from flickering. A
 * server that needs sign-in isn't held: the host already holds that, and a start after sign-in is real.
 */
function getStartingMcpServerState(previous: CustomizationsPanelMcpServerState | undefined): CustomizationsPanelMcpServerState {
	return previous === 'failed' ? 'failed' : 'running';
}

function getHostMcpServerState(server: IAgentHostMcpServer, previous: CustomizationsPanelMcpServerState | undefined): CustomizationsPanelMcpServerState {
	if (!server.enabled || server.waitingForSessionStart) {
		return 'stopped';
	}
	switch (server.status) {
		case McpServerStatus.AuthRequired: return server.authenticating ? 'running' : 'signInRequired';
		case McpServerStatus.Error: return 'failed';
		case McpServerStatus.Stopped: return 'stopped';
		case McpServerStatus.Starting: return getStartingMcpServerState(previous);
		default: return 'running';
	}
}

function getLocalMcpServerState(server: IMcpServer, reader: IReader, previous: CustomizationsPanelMcpServerState | undefined): CustomizationsPanelMcpServerState {
	switch (server.connectionState.read(reader).state) {
		case McpConnectionState.Kind.Error: return 'failed';
		case McpConnectionState.Kind.Stopped: return 'stopped';
		case McpConnectionState.Kind.Starting: return getStartingMcpServerState(previous);
		default: return 'running';
	}
}

function getMcpServerStates(input: ICustomizationsPanelInput): ReadonlyMap<string, CustomizationsPanelMcpServerState> {
	return new Map([...input.mcpServers, ...input.plugins.flatMap(plugin => plugin.mcpServers)].map(server => [server.id, server.state]));
}

function getRuntimeServerIcon(server: IMcpServer | undefined, reader: IReader) {
	const icon = server?.serverMetadata.read(reader)?.icons.getUrl(20);
	return icon && { dark: FileAccess.uriToBrowserUri(icon.dark), light: FileAccess.uriToBrowserUri(icon.light ?? icon.dark) };
}

/**
 * Reads the active session's plugins, MCP servers and tool-contributing extensions the way the
 * Customizations editor does. Agent host sessions use the host's view, including the plugins and
 * servers this window publishes to it; other sessions use this window's plugins and servers, whose
 * enablement is user-level only.
 */
export class CustomizationsPanelDataSource extends Disposable implements ICustomizationsPanelDataSource {

	private readonly _resolvedRuntimePlugins = observableValue<IResolvedRuntimePlugins | undefined>(this, undefined);
	private readonly _state: IObservable<IPanelState>;
	private readonly _connectorIcons: IObservable<ReadonlyMap<string, URI | undefined>>;
	readonly input: IObservable<ICustomizationsPanelInput>;

	constructor(
		@ICustomizationHarnessService private readonly _harnessService: ICustomizationHarnessService,
		@IAgentHostCustomizationService private readonly _agentHostCustomizations: IAgentHostCustomizationService,
		@IAgentPluginService private readonly _agentPluginService: IAgentPluginService,
		@IMcpService private readonly _mcpService: IMcpService,
		@IMcpWorkbenchService private readonly _mcpWorkbenchService: IMcpWorkbenchService,
		@IMcpRegistry private readonly _mcpRegistry: IMcpRegistry,
		@ICustomizationMarketplaceInstallService private readonly _marketplaceInstallService: ICustomizationMarketplaceInstallService,
		@ILanguageModelToolsService private readonly _toolsService: ILanguageModelToolsService,
		@IAgentHostToolSetEnablementService private readonly _toolSetEnablementService: IAgentHostToolSetEnablementService,
		@IExtensionsWorkbenchService private readonly _extensionsWorkbenchService: IExtensionsWorkbenchService,
		@IAICustomizationWorkspaceService private readonly _workspaceService: IAICustomizationWorkspaceService,
		@IEditorService private readonly _editorService: IEditorService,
		@ILabelService private readonly _labelService: ILabelService,
		@INotificationService private readonly _notificationService: INotificationService,
		@ICopilotConnectorsService connectorsService: ICopilotConnectorsService,
		@IConfigurationService configurationService: IConfigurationService,
		@ILogService logService: ILogService,
	) {
		super();

		const customizationsChanged = observableSignalFromEvent(this, this._agentHostCustomizations.onDidChangeCustomizations);
		const mcpLocalServersChanged = observableSignalFromEvent(this, this._mcpWorkbenchService.onChange);
		const extensionsChanged = observableSignalFromEvent(this, this._extensionsWorkbenchService.onChange);

		const connectorsEnabled = observableConfigValue(CustomizationMarketplaceConfiguration.CopilotConnectorsEnabled, false, configurationService);
		const catalogKnown = observableFromEvent(this, connectorsService.onDidChange, () => connectorsService.connectionStateKnown);
		const accountChanged = observableSignalFromEvent(this, connectorsService.onDidChangeAccount);
		const hostServers = derived(this, reader => {
			const session = this._harnessService.activeSessionResource.read(reader);
			customizationsChanged.read(reader);
			return isAgentHostTarget(session.scheme) ? this._agentHostCustomizations.getMcpServers(session) : [];
		});
		const hasConnectors = hostServers.map(servers => servers.some(server => !!server.connectorName));
		this._connectorIcons = observableFromEvent(this, connectorsService.onDidChange, () => new Map(connectorsService.connectors.map(connector => [connector.name, connector.icon])));
		this._register(autorun(reader => {
			if (!hasConnectors.read(reader) || !connectorsEnabled.read(reader) || catalogKnown.read(reader)) {
				return;
			}
			accountChanged.read(reader);
			const token = cancelOnDispose(reader.store);
			connectorsService.getConnectors(token).catch(error => {
				if (!isCancellationError(error)) {
					logService.warn('[CustomizationsPanel] Unable to load connector artwork', error);
				}
			});
		}));
		this._resolveRuntimePlugins(customizationsChanged);

		this._state = derivedObservableWithCache<IPanelState>(this, (reader, last) => {
			const session = this._harnessService.activeSessionResource.read(reader);
			customizationsChanged.read(reader);
			mcpLocalServersChanged.read(reader);
			const targets = new Map<string, PanelTarget>();
			const previousStates = last && isEqual(last.session, session) ? getMcpServerStates(last.input) : new Map<string, CustomizationsPanelMcpServerState>();
			const customizations = this._agentHostCustomizations.getCustomizations(session);
			const isHostSession = isAgentHostTarget(session.scheme);
			const items = isHostSession
				? this._readHostItems(reader, session, customizations, hostServers.read(reader), targets, previousStates)
				: this._readLocalItems(reader, targets, previousStates);
			return {
				session,
				input: { ...items, extensions: this._readExtensions(reader, extensionsChanged, session.scheme, targets) },
				targets,
			};
		});
		this.input = this._state.map(state => state.input);
	}

	/**
	 * Projects runtime plugin activation for the session's chat, which only the host can resolve. The last
	 * result is kept while the next one resolves, so unrelated changes don't show plugins as pending.
	 */
	private _resolveRuntimePlugins(customizationsChanged: IObservable<void>): void {
		let sequence = 0;
		this._register(autorun(reader => {
			const session = this._harnessService.activeSessionResource.read(reader);
			customizationsChanged.read(reader);
			const runtimePlugins = this._agentHostCustomizations.getCustomizations(session)
				.filter(customization => customization.type === CustomizationType.Plugin && readRuntimePluginEnablement(customization));
			const current = ++sequence;
			if (!runtimePlugins.length || !this._agentHostCustomizations.resolveRuntimePluginEnablement) {
				this._resolvedRuntimePlugins.set(undefined, undefined);
				return;
			}
			const published = new Map(runtimePlugins.map(customization => [customization.id, readRuntimePluginEnablement(customization)]));
			this._agentHostCustomizations.resolveRuntimePluginEnablement(session, runtimePlugins).then(resolved => {
				if (current === sequence && !this._store.isDisposed) {
					this._resolvedRuntimePlugins.set({
						session,
						plugins: new Map(resolved.map(customization => [customization.id, { published: published.get(customization.id), customization }])),
					}, undefined);
				}
			}, () => { /* the host logs inventory failures and the panel keeps the published state */ });
		}));
	}

	private _readHostItems(reader: IReader, session: URI, customizations: readonly Customization[], hostServers: readonly IAgentHostMcpServer[], targets: Map<string, PanelTarget>, previousStates: ReadonlyMap<string, CustomizationsPanelMcpServerState>): Omit<ICustomizationsPanelInput, 'extensions'> {
		const workingDirectories = this._agentHostCustomizations.getWorkingDirectories(session);
		const workspaceUri = workingDirectories.length > 0 ? this._agentHostCustomizations.getClientWorkingDirectoryUris(session)[0] : undefined;
		const hasWorkspace = workspaceUri !== undefined;
		const localPlugins = this._agentPluginService.plugins.read(reader);
		const installations = this._marketplaceInstallService.installations.read(reader);
		const resolvedRuntimePlugins = this._resolvedRuntimePlugins.read(reader);
		const canSetRuntimePlugins = this._agentHostCustomizations.canSetRuntimePluginEnablement?.(session) === true;
		const localServers = this._mcpWorkbenchService.local;
		const runtimeServers = this._mcpService.servers.read(reader);
		const collections = this._mcpRegistry.collections.read(reader);

		const readServer = (server: IAgentHostMcpServer, parent: ICustomizationsPanelPlugin | undefined): ICustomizationsPanelMcpServer => {
			const entry = getClientBundledMcpServerEntry(server, localServers, runtimeServers, collections);
			const localId = entry?.type === 'server-item' ? entry.server.id : entry?.type === 'builtin-item' ? entry.localServer?.definition.id : undefined;
			const record = parent ? undefined : installations.findByTarget({ kind: 'mcp', id: localId ?? server.id });
			const connectorIcon = server.connectorName
				? this._connectorIcons.read(reader).get(server.connectorName) ?? installations.findByTarget({ kind: 'copilotConnector', name: server.connectorName })?.resource.icon
				: undefined;
			const id = MCP_ID_PREFIX + server.id;
			targets.set(id, { kind: 'hostMcp', session, server, localId });
			return {
				id,
				name: (server.displayName === undefined ? record?.resource.displayName : undefined) ?? getMcpServerDisplayLabel(server),
				icon: connectorIcon ?? record?.resource.icon ?? (entry && getMcpInstalledEntryIcon(entry)) ?? getRuntimeServerIcon(entry?.localServer, reader),
				source: parent?.name ?? (record && !record.uncatalogued ? getMarketplaceLabel() : server.sourcePluginName ?? getSourceLabel(entry ? getMcpEntryGroup(entry) : getAgentHostMcpServerGroup(server))),
				enablement: {
					user: localId !== undefined ? this._mcpService.enablementModel.readProfileEnabled(localId, reader) : getCustomizationScopeEnablement(server).global,
					workspace: getWorkspaceDecision(server.enablement),
					workspaceSupported: hasWorkspace && server.disabledReason?.source !== 'plugin',
				},
				state: getHostMcpServerState(server, previousStates.get(id)),
			};
		};

		const plugins: ICustomizationsPanelPlugin[] = [];
		const pluginIds = new Set<string>();
		for (const published of customizations) {
			if (published.type !== CustomizationType.Plugin || isSyntheticBundle(published)) {
				continue;
			}
			const lastResolved = resolvedRuntimePlugins && isEqual(resolvedRuntimePlugins.session, session) ? resolvedRuntimePlugins.plugins.get(published.id) : undefined;
			const publishedRuntime = readRuntimePluginEnablement(published);
			// A result resolved from an older published state (such as before a toggle) is stale until the next one arrives.
			const resolved = lastResolved && equals(lastResolved.published, publishedRuntime) ? lastResolved.customization : undefined;
			const customization = (resolved?.type === CustomizationType.Plugin ? resolved : published) as PluginCustomization;
			const clientUri = this._agentHostCustomizations.getClientPluginUri(session, customization);
			const local = clientUri && localPlugins.find(plugin => isEqual(plugin.uri, clientUri));
			const record = installations.findByTarget({ kind: 'plugin', uri: clientUri ?? URI.parse(customization.uri), name: customization.name });
			const runtime = readRuntimePluginEnablement(customization);
			const lastActivation = lastResolved && readRuntimePluginEnablement(lastResolved.customization)?.effectiveEnabled;
			const activationKnown = runtime?.effectiveEnabled !== undefined || lastActivation !== undefined;
			const policyEnabled = local ? getPluginPolicyEnablement(local, reader) : undefined;

			let enablement: ICustomizationsPanelEnablement;
			let readOnlyReason: string | undefined;
			if (runtime) {
				enablement = {
					user: runtime.globalEnabled,
					workspace: typeof runtime.repositoryEnabled === 'boolean' ? runtime.repositoryEnabled : undefined,
					workspaceSupported: hasWorkspace && runtime.repositorySupported,
				};
				if (runtime.managedDesiredEnabled !== undefined) {
					readOnlyReason = getPluginManagedByOrganizationMessage();
				} else if (!canSetRuntimePlugins || !activationKnown) {
					readOnlyReason = localize('customizationsPanel.pluginPending', "Available when the session starts");
				}
			} else {
				enablement = {
					user: local && customization.clientId !== undefined
						? this._agentPluginService.enablementModel.readProfileEnabled(local.uri.toString(), reader)
						: getCustomizationScopeEnablement(customization).global,
					workspace: getWorkspaceDecision(customization.enablement),
					workspaceSupported: hasWorkspace,
				};
				if (policyEnabled !== undefined) {
					readOnlyReason = getPluginManagedByOrganizationMessage();
				}
			}

			const id = PLUGIN_ID_PREFIX + customization.id;
			targets.set(id, { kind: 'hostPlugin', session, customization, local, clientUri });
			const plugin: ICustomizationsPanelPlugin = {
				id,
				name: customization.name,
				icon: record?.resource.icon,
				source: runtime || local?.fromMarketplace || record ? getMarketplaceLabel() : getSourceLabel('user'),
				enablement,
				effectiveEnabled: runtime?.managedDesiredEnabled !== undefined
					? runtime.effectiveEnabled ?? runtime.managedDesiredEnabled
					: policyEnabled,
				readOnlyReason,
				mcpServers: [],
			};
			plugins.push({ ...plugin, mcpServers: hostServers.filter(server => server.pluginId === customization.id && !server.isClientBundled).map(server => readServer(server, plugin)) });
			pluginIds.add(customization.id);
		}

		return {
			workspaceLabel: workspaceUri ? this._labelService.getUriBasenameLabel(workspaceUri) : undefined,
			plugins,
			mcpServers: hostServers
				.filter(server => server.isClientBundled || server.pluginId === undefined || !pluginIds.has(server.pluginId))
				.map(server => readServer(server, undefined)),
		};
	}

	private _readLocalItems(reader: IReader, targets: Map<string, PanelTarget>, previousStates: ReadonlyMap<string, CustomizationsPanelMcpServerState>): Omit<ICustomizationsPanelInput, 'extensions'> {
		const installations = this._marketplaceInstallService.installations.read(reader);
		const servers = this._mcpService.servers.read(reader);
		const localServers = this._mcpWorkbenchService.local;
		const collections = this._mcpRegistry.collections.read(reader);
		const hiddenCollectionIds = this._harnessService.getActiveDescriptor().hiddenMcpServerCollectionIds;

		const readServer = (server: IMcpServer, parent: ICustomizationsPanelPlugin | undefined): ICustomizationsPanelMcpServer => {
			const record = parent ? undefined : installations.findByTarget({ kind: 'mcp', id: server.definition.id });
			const workbenchServer = localServers.find(candidate => candidate.id === server.definition.id);
			const collectionSource = collections.find(collection => collection.id === server.collection.id)?.source;
			const entry: IMcpInstalledEntry = workbenchServer
				? { type: 'server-item', server: workbenchServer, localServer: server }
				: { type: 'builtin-item', id: server.definition.id, label: server.definition.label, description: '', collectionId: server.collection.id, extensionId: collectionSource instanceof ExtensionIdentifier ? collectionSource : undefined, localServer: server };
			const id = MCP_ID_PREFIX + server.definition.id;
			targets.set(id, { kind: 'localMcp', server });
			return {
				id,
				name: server.definition.label,
				icon: record?.resource.icon ?? getMcpInstalledEntryIcon(entry) ?? getRuntimeServerIcon(server, reader),
				source: parent?.name ?? (record && !record.uncatalogued ? getMarketplaceLabel() : getSourceLabel(getMcpEntryGroup(entry))),
				enablement: { user: this._mcpService.enablementModel.readProfileEnabled(server.definition.id, reader), workspace: undefined, workspaceSupported: false },
				state: getLocalMcpServerState(server, reader, previousStates.get(id)),
			};
		};

		const plugins = this._agentPluginService.plugins.read(reader).map(local => {
			const record = installations.findByTarget({ kind: 'plugin', uri: local.uri, name: local.label });
			const id = PLUGIN_ID_PREFIX + local.uri.toString();
			const policyEnabled = getPluginPolicyEnablement(local, reader);
			targets.set(id, { kind: 'localPlugin', plugin: local });
			const plugin: ICustomizationsPanelPlugin = {
				id,
				name: local.label,
				icon: record?.resource.icon,
				source: local.fromMarketplace || record ? getMarketplaceLabel() : getSourceLabel('user'),
				enablement: { user: isContributionEnabled(local.enablement.read(reader)), workspace: undefined, workspaceSupported: false },
				effectiveEnabled: policyEnabled,
				readOnlyReason: policyEnabled !== undefined ? getPluginManagedByOrganizationMessage() : undefined,
				mcpServers: [],
			};
			const collectionId = MCP_PLUGIN_COLLECTION_ID_PREFIX + local.uri.toString();
			return { ...plugin, mcpServers: servers.filter(server => server.collection.id === collectionId).map(server => readServer(server, plugin)) };
		});

		return {
			workspaceLabel: undefined,
			plugins,
			mcpServers: servers
				.filter(server => !server.collection.id.startsWith(MCP_PLUGIN_COLLECTION_ID_PREFIX) && isMcpServerCollectionVisible(server.collection.id, hiddenCollectionIds))
				.map(server => readServer(server, undefined)),
		};
	}

	/** Extension tool sets switch for the user, in the same state as the Tools section of Customizations. */
	private _readExtensions(reader: IReader, extensionsChanged: IObservable<void>, sessionType: string, targets: Map<string, PanelTarget>): ICustomizationsPanelExtension[] {
		extensionsChanged.read(reader);
		if (!isCopilotCliSessionType(sessionType)) {
			return [];
		}
		const state = this._toolSetEnablementService.observe(AGENT_HOST_COPILOT_CLI_SESSION_TYPE).read(reader);
		const byExtension = new Map<string, { extensionId: string; toolSets: { id: string; toolIds: string[] }[]; countableToolSets: ICountableToolSet[]; toolIds: Set<string> }>();
		for (const toolSet of this._toolsService.toolSets.read(reader)) {
			if (toolSet.source.type !== 'extension' || toolSet.deprecated) {
				continue;
			}
			const toolIds = Array.from(new Set(Array.from(toolSet.getTools(reader), tool => tool.id)));
			if (!toolIds.length) {
				continue;
			}
			const key = toolSet.source.extensionId.value.toLowerCase();
			const group = byExtension.get(key) ?? { extensionId: toolSet.source.extensionId.value, toolSets: [], countableToolSets: [], toolIds: new Set<string>() };
			group.toolSets.push({ id: toolSet.id, toolIds });
			group.countableToolSets.push(toolSet);
			for (const toolId of toolIds) {
				group.toolIds.add(toolId);
			}
			byExtension.set(key, group);
		}

		const extensions: ICustomizationsPanelExtension[] = [];
		for (const [key, group] of byExtension) {
			const installed = this._extensionsWorkbenchService.local.find(extension => ExtensionIdentifier.equals(extension.identifier.id, group.extensionId));
			if (!installed || installed.state === ExtensionState.Uninstalling || installed.state === ExtensionState.Uninstalled) {
				continue;
			}
			const id = EXTENSION_ID_PREFIX + key;
			targets.set(id, { kind: 'extension', toolSets: group.toolSets });
			extensions.push({
				id,
				name: installed.displayName,
				icon: installed.iconUrl ? URI.parse(installed.iconUrl) : undefined,
				publisher: installed.publisherDisplayName || undefined,
				enabledTools: countEnabledCustomizationTools(group.countableToolSets, state, reader),
				totalTools: group.toolIds.size,
			});
		}
		return extensions;
	}

	private _getTarget(row: ICustomizationsPanelRow): PanelTarget | undefined {
		return this._state.get().targets.get(row.id);
	}

	async setEnabled(row: ICustomizationsPanelRow, scope: CustomizationsPanelScope, enabled: boolean): Promise<void> {
		await this._run(async () => {
			const target = this._getTarget(row);
			if (target?.kind === 'extension') {
				for (const toolSet of target.toolSets) {
					this._toolSetEnablementService.setToolSetEnabled(AGENT_HOST_COPILOT_CLI_SESSION_TYPE, toolSet.id, toolSet.toolIds, enabled);
				}
				return;
			}
			if (target && row.enablement) {
				await this._write(target, getEnablementWrites(row.enablement, scope, enabled));
			}
		});
	}

	async useUserSetting(row: ICustomizationsPanelRow): Promise<void> {
		await this._run(async () => {
			const target = this._getTarget(row);
			if (target && row.enablement?.workspace !== undefined) {
				await this._write(target, [{ scope: 'workspace', enabled: undefined }]);
			}
		});
	}

	/**
	 * Applies writes in order. A host write replaces the item's whole decision list, so each write
	 * builds on the list the previous one produced rather than on the published one.
	 */
	private async _write(target: PanelTarget, writes: readonly { readonly scope: CustomizationsPanelScope; readonly enabled: boolean | undefined }[]): Promise<void> {
		switch (target.kind) {
			case 'hostPlugin': {
				const { session, customization } = target;
				if (readRuntimePluginEnablement(customization)) {
					for (const write of writes) {
						await this._agentHostCustomizations.setRuntimePluginEnablement?.(session, customization.id, write.scope === 'user' ? 'global' : 'repository', write.enabled ?? null);
					}
					return;
				}
				let current = customization.enablement;
				for (const write of writes) {
					if (write.scope === 'user' && write.enabled !== undefined) {
						await setAgentHostPluginEnablement(this._agentHostCustomizations, this._agentPluginService, session, { ...customization, enablement: current }, CustomizationEnablementKind.Global, write.enabled);
						// A client-published plugin keeps its user decision in this window, not on the host.
						if (customization.clientId === undefined) {
							current = withCustomizationEnablement(current, CustomizationEnablementKind.Global, { kind: CustomizationEnablementKind.Global, enabled: write.enabled });
						}
					} else if (write.scope === 'workspace') {
						this._agentHostCustomizations.setCustomizationEnablement(session, customization.id, current, CustomizationEnablementKind.Workspace, write.enabled);
					}
				}
				return;
			}
			case 'hostMcp': {
				const { session, server, localId } = target;
				let current = server.enablement;
				for (const write of writes) {
					if (write.scope === 'user' && write.enabled !== undefined) {
						if (localId !== undefined) {
							this._mcpService.enablementModel.setEnabled(localId, write.enabled ? ContributionEnablementState.EnabledProfile : ContributionEnablementState.DisabledProfile);
						} else {
							this._agentHostCustomizations.setCustomizationEnablement(session, server.id, current, CustomizationEnablementKind.Global, write.enabled);
							current = withCustomizationEnablement(current, CustomizationEnablementKind.Global, { kind: CustomizationEnablementKind.Global, enabled: write.enabled });
						}
					} else if (write.scope === 'workspace') {
						this._agentHostCustomizations.setCustomizationEnablement(session, server.id, current, CustomizationEnablementKind.Workspace, write.enabled);
					}
				}
				return;
			}
			case 'localPlugin': {
				const write = writes.find(write => write.scope === 'user');
				if (write?.enabled !== undefined) {
					await setAgentPluginEnablement(target.plugin, this._agentPluginService.enablementModel, write.enabled ? ContributionEnablementState.EnabledProfile : ContributionEnablementState.DisabledProfile);
				}
				return;
			}
			case 'localMcp': {
				const write = writes.find(write => write.scope === 'user');
				if (write?.enabled !== undefined) {
					this._mcpService.enablementModel.setEnabled(target.server.definition.id, write.enabled ? ContributionEnablementState.EnabledProfile : ContributionEnablementState.DisabledProfile);
				}
				return;
			}
		}
	}

	async signIn(row: ICustomizationsPanelRow): Promise<void> {
		await this._run(async () => {
			const target = this._getTarget(row);
			if (target?.kind === 'hostMcp') {
				await this._agentHostCustomizations.authenticateMcpServer(target.session, target.server.id);
			}
		});
	}

	async showOutput(row: ICustomizationsPanelRow): Promise<void> {
		await this._run(async () => {
			const target = this._getTarget(row);
			if (target?.kind === 'hostMcp') {
				await this._agentHostCustomizations.showMcpServerLog(target.session, target.server.id);
			} else if (target?.kind === 'localMcp') {
				await target.server.showOutput();
			}
		});
	}

	async showDetails(row: ICustomizationsPanelRow): Promise<void> {
		await this._run(async () => {
			const target = this._getTarget(row);
			const pane = target && await this._openEditor();
			if (!pane) {
				return;
			}
			switch (target.kind) {
				case 'hostPlugin':
				case 'localPlugin': {
					const local = target.kind === 'hostPlugin' ? target.local : target.plugin;
					if (local) {
						// Select Plugins first, as the editor does for a connector's details, so its navigation and Back button lead there.
						pane.selectSectionById(AICustomizationManagementSection.Plugins, { preserveFocus: true });
						await pane.showPluginDetail(createInstalledPluginItem(local));
					} else if (target.kind === 'hostPlugin' && target.clientUri) {
						await pane.revealInstalledCustomization({ section: AICustomizationManagementSection.Plugins, name: row.name, uri: target.clientUri });
					} else if (target.kind === 'hostPlugin') {
						pane.selectSectionById(AICustomizationManagementSection.Plugins);
					}
					return;
				}
				case 'hostMcp':
					await pane.revealInstalledCustomization({ section: AICustomizationManagementSection.McpServers, name: target.server.name, mcpServerId: target.localId ?? target.server.id, mcpConnectorName: target.server.connectorName });
					return;
				case 'localMcp':
					await pane.revealInstalledCustomization({ section: AICustomizationManagementSection.McpServers, name: row.name, mcpServerId: target.server.definition.id });
					return;
				case 'extension':
					pane.selectSectionById(AICustomizationManagementSection.Tools);
					return;
			}
		});
	}

	async manage(row: ICustomizationsPanelRow): Promise<void> {
		await this._run(async () => {
			const pane = await this._openEditor();
			pane?.selectSectionById(row.kind === 'plugin'
				? AICustomizationManagementSection.Plugins
				: row.kind === 'mcpServer' ? AICustomizationManagementSection.McpServers : AICustomizationManagementSection.Tools);
		});
	}

	private async _openEditor(): Promise<AICustomizationManagementEditor | undefined> {
		this._workspaceService.setActiveSessionResource?.(undefined);
		const input = AICustomizationManagementEditorInput.getOrCreate();
		const targetLabels = this._workspaceService.activeTargetLabels?.get();
		input.setTargetLabels(
			targetLabels?.harness ?? this._harnessService.getActiveDescriptor().label,
			targetLabels?.workspace ?? this._workspaceService.activeProjectLabel.get(),
			targetLabels?.environment,
		);
		const pane = await this._editorService.openEditor(input, { pinned: true });
		return pane instanceof AICustomizationManagementEditor ? pane : undefined;
	}

	private async _run(action: () => Promise<unknown>): Promise<void> {
		try {
			await action();
		} catch (error) {
			this._notificationService.error(error);
		}
	}
}
