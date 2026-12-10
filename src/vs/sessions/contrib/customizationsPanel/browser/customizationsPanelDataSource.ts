/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { cancelOnDispose } from '../../../../base/common/cancellation.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { FileAccess } from '../../../../base/common/network.js';
import { autorun, derived, derivedObservableWithCache, IObservable, IReader, observableFromEvent, observableSignalFromEvent } from '../../../../base/common/observable.js';
import { isEqual } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { McpServerStatus } from '../../../../platform/agentHost/common/state/protocol/state.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { CustomizationMarketplaceConfiguration } from '../../../../platform/customizationMarketplace/common/customizationMarketplaceSources.js';
import { ExtensionIdentifier } from '../../../../platform/extensions/common/extensions.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { observableConfigValue } from '../../../../platform/observable/common/platformObservableUtils.js';
import { getMcpServerDisplayLabel, IAgentHostCustomizationService } from '../../../../workbench/contrib/chat/browser/agentSessions/agentHost/agentHostCustomizationService.js';
import { AICustomizationManagementEditor } from '../../../../workbench/contrib/chat/browser/aiCustomization/aiCustomizationManagementEditor.js';
import { AICustomizationManagementEditorInput } from '../../../../workbench/contrib/chat/browser/aiCustomization/aiCustomizationManagementEditorInput.js';
import { ICopilotConnectorsService } from '../../../../workbench/contrib/chat/browser/aiCustomization/copilotConnectorsService.js';
import { getAgentHostMcpServerGroup, getClientBundledMcpServerEntry, getMcpEntryGroup, getMcpInstalledEntryIcon, IMcpInstalledEntry, isMcpServerCollectionVisible, McpEntryGroup } from '../../../../workbench/contrib/chat/browser/aiCustomization/mcpListWidget.js';
import { AICustomizationManagementSection, IAICustomizationWorkspaceService } from '../../../../workbench/contrib/chat/common/aiCustomizationWorkspaceService.js';
import { ICustomizationHarnessService } from '../../../../workbench/contrib/chat/common/customizationHarnessService.js';
import { ICustomizationMarketplaceInstallService } from '../../../../workbench/contrib/chat/common/customizationMarketplaceInstallService.js';
import { isContributionEnabled } from '../../../../workbench/contrib/chat/common/enablement.js';
import { isAgentHostTarget } from '../../../../workbench/contrib/chat/common/chatSessionsService.js';
import { IMcpRegistry } from '../../../../workbench/contrib/mcp/common/mcpRegistryTypes.js';
import { IMcpServer, IMcpService, IMcpWorkbenchService, McpConnectionState } from '../../../../workbench/contrib/mcp/common/mcpTypes.js';
import { IAgentHostMcpServer } from '../../../../workbench/contrib/sessions/common/agentHostSessionsProvider.js';
import { IEditorService } from '../../../../workbench/services/editor/common/editorService.js';
import { CustomizationsPanelMcpServerState, ICustomizationsPanelInput, ICustomizationsPanelMcpServer, ICustomizationsPanelRow } from '../common/customizationsPanelModel.js';

export interface ICustomizationsPanelDataSource {
	readonly input: IObservable<ICustomizationsPanelInput>;
	setEnabled(row: ICustomizationsPanelRow, enabled: boolean): Promise<void>;
	signIn(row: ICustomizationsPanelRow): Promise<void>;
	showOutput(row: ICustomizationsPanelRow): Promise<void>;
	showDetails(row: ICustomizationsPanelRow): Promise<void>;
	manage(row: ICustomizationsPanelRow): Promise<void>;
}

type PanelTarget =
	| { readonly kind: 'hostMcp'; readonly session: URI; readonly server: IAgentHostMcpServer; readonly localId: string | undefined }
	| { readonly kind: 'localMcp'; readonly server: IMcpServer };

interface IPanelState {
	readonly session: URI;
	readonly input: ICustomizationsPanelInput;
	readonly targets: ReadonlyMap<string, PanelTarget>;
}

const MCP_ID_PREFIX = 'mcp:';

function getSourceLabel(group: McpEntryGroup): string {
	switch (group) {
		case 'workspace': return localize('customizationsPanel.source.workspace', "Workspace");
		case 'application': return localize('customizationsPanel.source.builtIn', "Built-in");
		default: return localize('customizationsPanel.source.user', "User");
	}
}

function getStartingMcpServerState(previous: CustomizationsPanelMcpServerState | undefined): CustomizationsPanelMcpServerState {
	// Keep a failed server's status visible while the runtime retries it.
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

function getRuntimeServerIcon(server: IMcpServer | undefined, reader: IReader) {
	const icon = server?.serverMetadata.read(reader)?.icons.getUrl(20);
	return icon && { dark: FileAccess.uriToBrowserUri(icon.dark), light: FileAccess.uriToBrowserUri(icon.light ?? icon.dark) };
}

/** Reads the active session's MCP inventory and delegates session enablement to its owning service. */
export class CustomizationsPanelDataSource extends Disposable implements ICustomizationsPanelDataSource {

	private readonly _state: IObservable<IPanelState>;
	private readonly _connectorIcons: IObservable<ReadonlyMap<string, URI | undefined>>;
	readonly input: IObservable<ICustomizationsPanelInput>;

	constructor(
		@ICustomizationHarnessService private readonly _harnessService: ICustomizationHarnessService,
		@IAgentHostCustomizationService private readonly _agentHostCustomizations: IAgentHostCustomizationService,
		@IMcpService private readonly _mcpService: IMcpService,
		@IMcpWorkbenchService private readonly _mcpWorkbenchService: IMcpWorkbenchService,
		@IMcpRegistry private readonly _mcpRegistry: IMcpRegistry,
		@ICustomizationMarketplaceInstallService private readonly _marketplaceInstallService: ICustomizationMarketplaceInstallService,
		@IAICustomizationWorkspaceService private readonly _workspaceService: IAICustomizationWorkspaceService,
		@IEditorService private readonly _editorService: IEditorService,
		@INotificationService private readonly _notificationService: INotificationService,
		@ICopilotConnectorsService connectorsService: ICopilotConnectorsService,
		@IConfigurationService configurationService: IConfigurationService,
		@ILogService logService: ILogService,
	) {
		super();

		const customizationsChanged = observableSignalFromEvent(this, this._agentHostCustomizations.onDidChangeCustomizations);
		const mcpLocalServersChanged = observableSignalFromEvent(this, this._mcpWorkbenchService.onChange);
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

		this._state = derivedObservableWithCache<IPanelState>(this, (reader, last) => {
			const session = this._harnessService.activeSessionResource.read(reader);
			customizationsChanged.read(reader);
			mcpLocalServersChanged.read(reader);
			const targets = new Map<string, PanelTarget>();
			const previousStates = new Map(last && isEqual(last.session, session) ? last.input.mcpServers.map(server => [server.id, server.state] as const) : []);
			if (isAgentHostTarget(session.scheme)) {
				const mcpServers = this._readHostItems(reader, session, hostServers.read(reader), targets, previousStates);
				return { session, input: { sessionResource: session.toString(), mcpServers }, targets };
			}
			const mcpServers = this._readLocalItems(reader, targets, previousStates);
			const readOnlyReason = localize('customizationsPanel.sessionEnablementUnavailable', "This agent can't turn servers on or off per session");
			return { session, input: { sessionResource: session.toString(), mcpServers, readOnlyReason }, targets };
		});
		this.input = this._state.map(state => state.input);
	}

	private _readHostItems(reader: IReader, session: URI, servers: readonly IAgentHostMcpServer[], targets: Map<string, PanelTarget>, previousStates: ReadonlyMap<string, CustomizationsPanelMcpServerState>): ICustomizationsPanelMcpServer[] {
		const installations = this._marketplaceInstallService.installations.read(reader);
		const localServers = this._mcpWorkbenchService.local;
		const runtimeServers = this._mcpService.servers.read(reader);
		const collections = this._mcpRegistry.collections.read(reader);

		return servers.map(server => {
			const entry = getClientBundledMcpServerEntry(server, localServers, runtimeServers, collections);
			const localId = entry?.type === 'server-item' ? entry.server.id : entry?.type === 'builtin-item' ? entry.localServer?.definition.id : undefined;
			const record = installations.findByTarget({ kind: 'mcp', id: localId ?? server.id });
			const connectorIcon = server.connectorName
				? this._connectorIcons.read(reader).get(server.connectorName) ?? installations.findByTarget({ kind: 'copilotConnector', name: server.connectorName })?.resource.icon
				: undefined;
			const blockedByPlugin = server.disabledReason?.source === 'plugin' ? server.disabledReason.plugin : undefined;
			const readOnlyReason = server.waitingForSessionStart
				? localize('customizationsPanel.serverPending', "Available when the session starts")
				: blockedByPlugin ? localize('customizationsPanel.pluginDisabled', "Disabled because the {0} plugin is off", blockedByPlugin.name) : undefined;
			const id = MCP_ID_PREFIX + server.id;
			targets.set(id, { kind: 'hostMcp', session, server, localId });
			return {
				id,
				name: (server.displayName === undefined ? record?.resource.displayName : undefined) ?? getMcpServerDisplayLabel(server),
				icon: connectorIcon ?? record?.resource.icon ?? (entry && getMcpInstalledEntryIcon(entry)) ?? getRuntimeServerIcon(entry?.localServer, reader),
				source: server.sourcePluginName ?? (record && !record.uncatalogued ? localize('customizationsPanel.source.marketplace', "Marketplace") : getSourceLabel(entry ? getMcpEntryGroup(entry) : getAgentHostMcpServerGroup(server))),
				enabled: server.enabled && !readOnlyReason,
				readOnlyReason,
				state: getHostMcpServerState(server, previousStates.get(id)),
			};
		});
	}

	private _readLocalItems(reader: IReader, targets: Map<string, PanelTarget>, previousStates: ReadonlyMap<string, CustomizationsPanelMcpServerState>): ICustomizationsPanelMcpServer[] {
		const installations = this._marketplaceInstallService.installations.read(reader);
		const localServers = this._mcpWorkbenchService.local;
		const collections = this._mcpRegistry.collections.read(reader);
		const hiddenCollectionIds = this._harnessService.getActiveDescriptor().hiddenMcpServerCollectionIds;
		return this._mcpService.servers.read(reader).filter(server => isMcpServerCollectionVisible(server.collection.id, hiddenCollectionIds)).map(server => {
			const record = installations.findByTarget({ kind: 'mcp', id: server.definition.id });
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
				source: getSourceLabel(getMcpEntryGroup(entry)),
				enabled: isContributionEnabled(server.enablement.read(reader)),
				state: getLocalMcpServerState(server, reader, previousStates.get(id)),
			};
		});
	}

	private _getTarget(row: ICustomizationsPanelRow): PanelTarget {
		const state = this._state.get();
		const target = state.input.sessionResource === row.sessionResource ? state.targets.get(row.id) : undefined;
		if (!target) {
			throw new Error(localize('customizationsPanel.serverUnavailable', "This MCP server is no longer available in the selected session."));
		}
		return target;
	}

	async setEnabled(row: ICustomizationsPanelRow, enabled: boolean): Promise<void> {
		await this._run(async () => {
			const target = this._getTarget(row);
			const input = this.input.get();
			const readOnlyReason = input.mcpServers.find(server => server.id === row.id)?.readOnlyReason ?? input.readOnlyReason;
			if (readOnlyReason) {
				throw new Error(readOnlyReason);
			}
			if (target.kind === 'hostMcp') {
				target.server.setEnabled(enabled);
			}
		});
	}

	async signIn(row: ICustomizationsPanelRow): Promise<void> {
		await this._run(async () => {
			const target = this._getTarget(row);
			if (target.kind === 'hostMcp') {
				await this._agentHostCustomizations.authenticateMcpServer(target.session, target.server.id);
			}
		});
	}

	async showOutput(row: ICustomizationsPanelRow): Promise<void> {
		await this._run(async () => {
			const target = this._getTarget(row);
			if (target.kind === 'hostMcp') {
				await this._agentHostCustomizations.showMcpServerLog(target.session, target.server.id);
			} else {
				await target.server.showOutput();
			}
		});
	}

	async showDetails(row: ICustomizationsPanelRow): Promise<void> {
		await this._run(async () => {
			const target = this._getTarget(row);
			const pane = await this._openEditor();
			await pane?.revealInstalledCustomization(target.kind === 'hostMcp'
				? { section: AICustomizationManagementSection.McpServers, name: target.server.name, mcpServerId: target.localId ?? target.server.id, mcpConnectorName: target.server.connectorName }
				: { section: AICustomizationManagementSection.McpServers, name: row.name, mcpServerId: target.server.definition.id });
		});
	}

	async manage(row: ICustomizationsPanelRow): Promise<void> {
		await this._run(async () => {
			this._getTarget(row);
			const pane = await this._openEditor();
			pane?.selectSectionById(AICustomizationManagementSection.McpServers);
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

	private async _run(action: () => Promise<void>): Promise<void> {
		try {
			await action();
		} catch (error) {
			this._notificationService.error(error);
		}
	}
}
