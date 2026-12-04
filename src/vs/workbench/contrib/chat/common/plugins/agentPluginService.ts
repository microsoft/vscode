/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { derived, IObservable } from '../../../../../base/common/observable.js';
import { basename } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { SyncDescriptor0 } from '../../../../../platform/instantiation/common/descriptors.js';
import { createDecorator } from '../../../../../platform/instantiation/common/instantiation.js';
import { type INamedPluginResource, type IMcpServerDefinition, type IParsedHookCommand, type PluginFormat } from '../../../../../platform/agentPlugins/common/pluginParsers.js';
import { ContributionEnablementState, IEnablementModel, isContributionEnabled } from '../enablement.js';
import { IAutomationBlueprint } from '../automations/automationBlueprint.js';
import { HookType } from '../promptSyntax/hookTypes.js';
import { IMarketplacePlugin } from './pluginMarketplaceService.js';
import { ICopilotCliPluginContent, ICopilotCliPluginInstallation } from './copilotCliPluginInstallation.js';
import { localize } from '../../../../../nls.js';

export const IAgentPluginService = createDecorator<IAgentPluginService>('agentPluginService');

export const IAgentPluginEnablementService = createDecorator<IAgentPluginEnablementService>('agentPluginEnablementService');

export interface IAgentPluginEnablementService extends IEnablementModel {
	readonly _serviceBrand: undefined;
	/** Keeps a stable enablement identity across install locations, including other workspaces. */
	copyEnablement(source: URI, target: URI): void;
}

export interface IAgentPluginHook {
	readonly type: HookType;
	readonly hooks: readonly IParsedHookCommand[];
	/** URI where this hook is defined -- not unique, multiple hooks may be in a manifest */
	readonly uri: URI;
	readonly originalId: string;
}

export type IAgentPluginCommand = INamedPluginResource;
export type IAgentPluginSkill = INamedPluginResource;
export type IAgentPluginAgent = INamedPluginResource;
export type IAgentPluginInstruction = INamedPluginResource;
export type IAgentPluginMcpServerDefinition = IMcpServerDefinition;
export interface IAgentPluginAutomation {
	readonly uri: URI;
	readonly blueprint: IAutomationBlueprint;
}

/**
 * Which discovery found a plugin:
 * - `configured`: a path in `chat.pluginLocations`.
 * - `marketplace`: installed from a marketplace into VS Code's own plugin storage.
 * - `extension`: contributed by an extension.
 * - `harness`: an installation that an agent harness (the Copilot SDK) owns.
 */
export type AgentPluginDiscoveryKind = 'configured' | 'marketplace' | 'extension' | 'harness';

export interface IAgentPlugin {
	readonly uri: URI;
	/** Which discovery found this plugin. Marketplace metadata alone ({@link fromMarketplace}) does not tell. */
	readonly discovery: AgentPluginDiscoveryKind;
	readonly format: PluginFormat;
	/** Human-readable display name for the plugin. */
	readonly label: string;
	/** Version declared by the plugin manifest, falling back to marketplace metadata. */
	readonly version?: IObservable<string | undefined>;
	readonly enablement: IObservable<ContributionEnablementState>;
	/** Explicit managed enablement for this plugin. Undefined when policy does not mention it. */
	readonly policyEnablement?: IObservable<boolean | undefined>;
	/** Compatibility view for consumers that only distinguish policy-blocked plugins. */
	readonly policyBlocked?: IObservable<boolean>;
	/** Whether the user's GitHub Team assigns this plugin. Provenance only; undefined when no runtime reports it. */
	readonly teamProvided?: IObservable<boolean>;
	/** Removes this plugin from its discovery source (config or installed storage). */
	remove?(): Promise<boolean>;
	/** Persists global enablement through the runtime that owns this installation. */
	setEnabled?(enabled: boolean): Promise<void>;
	readonly hooks: IObservable<readonly IAgentPluginHook[]>;
	readonly commands: IObservable<readonly IAgentPluginCommand[]>;
	readonly skills: IObservable<readonly IAgentPluginSkill[]>;
	readonly agents: IObservable<readonly IAgentPluginAgent[]>;
	readonly instructions: IObservable<readonly IAgentPluginInstruction[]>;
	readonly mcpServerDefinitions: IObservable<readonly IAgentPluginMcpServerDefinition[]>;
	readonly automations: IObservable<readonly IAgentPluginAutomation[]>;
	/** Set when the plugin was installed from a marketplace repository. */
	readonly fromMarketplace?: IMarketplacePlugin;
	/** Set when the Copilot SDK owns this plugin installation. */
	readonly copilotCliInstallation?: ICopilotCliPluginInstallation;
}

export interface IAgentPluginService {
	readonly _serviceBrand: undefined;
	readonly plugins: IObservable<readonly IAgentPlugin[]>;
	readonly enablementModel: IEnablementModel;
}

export function matchesMarketplacePlugin(plugin: IAgentPlugin, marketplace: Pick<IMarketplacePlugin, 'name' | 'marketplace' | 'marketplaceName' | 'marketplaceReference'>): boolean {
	if (plugin.fromMarketplace?.name === marketplace.name && plugin.fromMarketplace.marketplaceReference.canonicalId === marketplace.marketplaceReference.canonicalId) {
		return true;
	}
	const installation = plugin.copilotCliInstallation;
	return installation?.name === marketplace.name && !!installation.marketplace
		&& installation.marketplace === (marketplace.marketplaceName ?? marketplace.marketplace);
}

/** Routes runtime-owned installations to their owner; other plugins retain workbench-scoped decisions. */
export async function setAgentPluginEnablement(plugin: IAgentPlugin, model: IEnablementModel, state: ContributionEnablementState): Promise<void> {
	if (plugin.policyEnablement?.get() !== undefined || plugin.policyBlocked?.get()) {
		throw new Error(localize('pluginEnablementManaged', "Plugin '{0}' is managed by your organization.", plugin.label));
	}
	if (plugin.copilotCliInstallation) {
		if (!plugin.setEnabled || (state !== ContributionEnablementState.EnabledProfile && state !== ContributionEnablementState.DisabledProfile)) {
			throw new Error(localize('pluginRuntimeScopeRequired', "Change repository enablement for plugin '{0}' from its chat customizations.", plugin.label));
		}
		await plugin.setEnabled(isContributionEnabled(state));
		return;
	}
	const key = plugin.uri.toString();
	const rejected = () => new Error(localize('pluginEnablementRejected', "Plugin '{0}' enablement was rejected by the local enablement model.", plugin.label));
	if (model.canSetEnabled?.(key, state) === false) {
		throw rejected();
	}
	if (plugin.setEnabled && (state === ContributionEnablementState.EnabledProfile || state === ContributionEnablementState.DisabledProfile)) {
		const previousEnabled = model.readProfileEnabled(key);
		const enabled = isContributionEnabled(state);
		await plugin.setEnabled(enabled);
		try {
			if (model.canSetEnabled?.(key, state) === false) {
				throw rejected();
			}
			model.setEnabled(key, state);
			if (model.readProfileEnabled(key) !== enabled || isContributionEnabled(model.readEnabled(key)) !== enabled) {
				throw rejected();
			}
		} catch (error) {
			try {
				await plugin.setEnabled(previousEnabled);
			} catch (rollbackError) {
				throw new AggregateError([error, rollbackError], localize('pluginEnablementRollbackFailed', "Plugin '{0}' enablement was rejected and its runtime state could not be restored.", plugin.label));
			}
			throw error;
		}
		return;
	}
	model.setEnabled(key, state);
}

/** Removes a plugin's workspace decision so it follows its global decision again. */
export function clearAgentPluginWorkspaceEnablement(plugin: IAgentPlugin, model: IEnablementModel): void {
	if (plugin.policyEnablement?.get() !== undefined || plugin.policyBlocked?.get()) {
		throw new Error(localize('pluginEnablementManaged', "Plugin '{0}' is managed by your organization.", plugin.label));
	}
	if (plugin.copilotCliInstallation) {
		throw new Error(localize('pluginRuntimeScopeRequired', "Change repository enablement for plugin '{0}' from its chat customizations.", plugin.label));
	}
	if (!model.clearWorkspaceEnabled) {
		throw new Error(localize('pluginWorkspaceEnablementUnavailable', "The workspace enablement of plugin '{0}' can't be removed.", plugin.label));
	}
	model.clearWorkspaceEnabled(plugin.uri.toString());
}

/**
 * Sets only a plugin's global enablement. Unlike {@link setAgentPluginEnablement}, its workspace
 * decision and the decisions of colliding plugins are kept.
 */
export async function setAgentPluginGlobalEnablement(plugin: IAgentPlugin, model: IEnablementModel, enabled: boolean): Promise<void> {
	if (plugin.setEnabled) {
		// The plugin's runtime owns its global enablement.
		return setAgentPluginEnablement(plugin, model, enabled ? ContributionEnablementState.EnabledProfile : ContributionEnablementState.DisabledProfile);
	}
	if (plugin.policyEnablement?.get() !== undefined || plugin.policyBlocked?.get()) {
		throw new Error(localize('pluginEnablementManaged', "Plugin '{0}' is managed by your organization.", plugin.label));
	}
	const key = plugin.uri.toString();
	if (!model.setGlobalEnabled || model.canSetEnabled?.(key, enabled ? ContributionEnablementState.EnabledProfile : ContributionEnablementState.DisabledProfile) === false) {
		throw new Error(localize('pluginEnablementRejected', "Plugin '{0}' enablement was rejected by the local enablement model.", plugin.label));
	}
	model.setGlobalEnabled(key, enabled);
}

/** The Copilot runtime plugins that the plugin service discovered, with their installed content. */
export function getDiscoveredCopilotCliPlugins(agentPluginService: IAgentPluginService): IObservable<readonly ICopilotCliPluginContent[]> {
	return derived(reader => agentPluginService.plugins.read(reader).flatMap(plugin => plugin.copilotCliInstallation
		? [{ installation: plugin.copilotCliInstallation, uri: plugin.uri, label: plugin.label, version: plugin.version?.read(reader) }]
		: []));
}

export interface IAgentPluginDiscovery extends IDisposable {
	readonly plugins: IObservable<readonly IAgentPlugin[] | undefined>;
	start(enablementModel: IEnablementModel): void;
}

export const enum AgentPluginDiscoveryPriority {
	Configured = 10,
	Marketplace = 20,
	Extension = 30,
	CopilotCli = 40,
}

export function getCanonicalPluginCommandId(plugin: { readonly uri: URI; readonly label?: string }, commandName: string): string {
	const prefix = (plugin.label ? normalizePluginToken(plugin.label) : '') || normalizePluginToken(basename(plugin.uri));
	const normalizedCommand = normalizePluginToken(commandName);
	if (normalizedCommand.startsWith(`${prefix}:`)) {
		return normalizedCommand;
	}

	// When the skill name matches the plugin name, use just the plugin
	// name so the user can invoke `/plugin-name` instead of the redundant
	// `/plugin-name:plugin-name`.
	if (prefix === normalizedCommand) {
		return prefix;
	}

	return `${prefix}:${normalizedCommand}`;
}

function normalizePluginToken(value: string): string {
	return value
		.trim()
		.toLowerCase()
		.replace(/\s+/g, '-')
		.replace(/[^a-z0-9_.:-]/g, '-')
		.replace(/-+/g, '-')
		.replace(/^[-:.]+|[-:.]+$/g, '');
}

class AgentPluginDiscoveryRegistry {
	private readonly _discovery: { readonly descriptor: SyncDescriptor0<IAgentPluginDiscovery>; readonly priority: AgentPluginDiscoveryPriority; readonly order: number }[] = [];
	private _order = 0;

	register(descriptor: SyncDescriptor0<IAgentPluginDiscovery>, priority: AgentPluginDiscoveryPriority): IDisposable {
		const registration = { descriptor, priority, order: this._order++ };
		this._discovery.push(registration);
		return toDisposable(() => {
			const index = this._discovery.indexOf(registration);
			if (index >= 0) {
				this._discovery.splice(index, 1);
			}
		});
	}

	getAll(): readonly { readonly descriptor: SyncDescriptor0<IAgentPluginDiscovery>; readonly priority: AgentPluginDiscoveryPriority; readonly order: number }[] {
		return [...this._discovery].sort((a, b) => a.priority - b.priority || a.order - b.order);
	}
}

export const agentPluginDiscoveryRegistry = new AgentPluginDiscoveryRegistry();
