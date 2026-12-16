/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Action, IAction, IActionChangeEvent } from '../../../../base/common/actions.js';
import { Emitter } from '../../../../base/common/event.js';
import { getErrorMessage, isCancellationError } from '../../../../base/common/errors.js';
import { ActionViewItem, IActionViewItemOptions } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { ActionWithDropdownActionViewItem, IActionWithDropdownActionViewItemOptions } from '../../../../base/browser/ui/dropdown/dropdownActionViewItem.js';
import { IContextMenuProvider } from '../../../../base/browser/contextmenu.js';
import { localize } from '../../../../nls.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ICustomizationMarketplaceInstallService } from '../common/customizationMarketplaceInstallService.js';
import { IWorkspaceContextService, WorkbenchState } from '../../../../platform/workspace/common/workspace.js';
import { dirname, isEqual, isEqualOrParent, joinPath } from '../../../../base/common/resources.js';
import { ContributionEnablementState, IEnablementModel, isContributionDisabled, isContributionEnabled } from '../common/enablement.js';
import { IAgentPlugin, IAgentPluginService, setAgentPluginEnablement } from '../common/plugins/agentPluginService.js';
import { IPluginInstallService } from '../common/plugins/pluginInstallService.js';
import { IMarketplacePluginItem } from './agentPluginEditor/agentPluginItems.js';
import { buildEnablementContextMenuGroup } from './enablementActions.js';
import { hasKey } from '../../../../base/common/types.js';
import { URI } from '../../../../base/common/uri.js';
import { getCustomizationScopeEnablement } from '../../../../platform/agentHost/common/customizationEnablement.js';
import { CustomizationEnablementKind, type PluginCustomization } from '../../../../platform/agentHost/common/state/protocol/state.js';
import { type ICustomizationItemAction } from '../common/customizationHarnessService.js';
import { IAgentHostCustomizationService } from './agentSessions/agentHost/agentHostCustomizationService.js';
import { IReader } from '../../../../base/common/observable.js';
import { readRuntimePluginEnablement } from '../../../../platform/agentHost/common/meta/pluginEnablementMeta.js';

//#region Simple actions

export class InstallPluginAction extends Action {
	constructor(
		item: IMarketplacePluginItem,
		@IPluginInstallService pluginInstallService: IPluginInstallService,
		@INotificationService notificationService: INotificationService,
	) {
		super('agentPlugin.install', localize('install', "Install"), 'extension-action label filled-label prominent install', true,
			async () => {
				try {
					await pluginInstallService.installPlugin({
						name: item.name,
						description: item.description,
						version: item.version ?? '',
						source: item.source,
						sourceDescriptor: item.sourceDescriptor,
						marketplace: item.marketplace,
						marketplaceReference: item.marketplaceReference,
						marketplaceType: item.marketplaceType,
						readmeUri: item.readmeUri,
					});
				} catch (error) {
					// Action bars swallow rejected runs, so report the failure here.
					if (!isCancellationError(error)) {
						notificationService.error(localize('pluginInstallFailed', "Unable to install plugin: {0}", getErrorMessage(error)));
					}
				}
			});
	}
}

export class UninstallPluginAction extends Action {
	constructor(private readonly removePlugin: () => Promise<boolean>, readonly requiredByOrganization = false) {
		// Without the `uninstall` class, extension action bars show the disabled action instead of hiding it.
		super('agentPlugin.uninstall', localize('uninstall', "Uninstall"), requiredByOrganization ? 'extension-action label filled-label' : 'extension-action label filled-label uninstall', !requiredByOrganization);
		if (requiredByOrganization) {
			this.tooltip = getPluginManagedByOrganizationMessage();
		}
	}

	/** The accessible name, which includes the reason when the organization requires the plugin. */
	get ariaLabel(): string {
		return this.requiredByOrganization
			? localize('pluginUninstallUnavailableAria', "{0}. {1}", this.label, this.tooltip)
			: this.label;
	}

	override async run(): Promise<void> {
		await this.runAndGetResult();
	}

	runAndGetResult(): Promise<boolean> {
		return this.enabled ? this.removePlugin() : Promise.resolve(false);
	}
}

/**
 * Renders the Uninstall action of a plugin the organization requires. It stays
 * keyboard-reachable in action bars that skip disabled items, its accessible name
 * includes the reason, and hovering or pressing Enter or Space shows the reason.
 * The action itself stays disabled, so it never runs.
 */
export class OrganizationRequiredUninstallActionViewItem extends ActionViewItem {
	constructor(
		private readonly uninstallAction: UninstallPluginAction,
		options: IActionViewItemOptions,
		private readonly hoverService: IHoverService,
	) {
		super(undefined, uninstallAction, options);
	}

	override isEnabled(): boolean {
		return true;
	}

	override render(container: HTMLElement): void {
		super.render(container);
		this._register(this.hoverService.setupDelayedHover(container, { content: this.uninstallAction.tooltip }, { setupKeyboardEvents: true }));
	}

	protected override getHoverContents(): undefined {
		return undefined;
	}

	protected override updateAriaLabel(): void {
		this.label?.setAttribute('aria-label', this.uninstallAction.ariaLabel);
	}
}

function isRemovableAgentPlugin(plugin: IAgentPlugin): plugin is IAgentPlugin & { remove(): Promise<boolean> } {
	return plugin.remove !== undefined;
}

/**
 * Creates the Uninstall action for a removable plugin. A plugin that the
 * organization requires keeps a visible but disabled action that explains why.
 */
export function createUninstallPluginAction(plugin: IAgentPlugin, removePlugin?: () => Promise<boolean>): UninstallPluginAction | undefined {
	return isRemovableAgentPlugin(plugin)
		? new UninstallPluginAction(removePlugin ?? (() => plugin.remove()), isPluginRequiredByPolicy(plugin))
		: undefined;
}

export async function removePluginWithMarketplaceOwnership(
	plugin: IAgentPlugin,
	marketplaceInstallService: ICustomizationMarketplaceInstallService,
): Promise<boolean> {
	const marketplace = marketplaceInstallService.installations.get().findByTarget({ kind: 'plugin', uri: plugin.uri });
	if (marketplace) {
		await marketplaceInstallService.uninstall(marketplace.resource);
		return true;
	}
	return await plugin.remove?.() ?? false;
}

export class OpenPluginFolderAction extends Action {
	constructor(
		pluginUri: URI,
		@ICommandService commandService: ICommandService,
		@IOpenerService openerService: IOpenerService,
	) {
		super('agentPlugin.openFolder', localize('openPluginFolder', "Open Plugin Folder"), undefined, true,
			async () => {
				try {
					await commandService.executeCommand('revealFileInOS', pluginUri);
				} catch {
					await openerService.open(dirname(pluginUri));
				}
			});
	}
}

export class OpenPluginReadmeAction extends Action {
	constructor(
		readmeUri: import('../../../../base/common/uri.js').URI,
		@IOpenerService openerService: IOpenerService,
	) {
		super('agentPlugin.openReadme', localize('openReadme', "Open README"), undefined, true,
			() => openerService.open(readmeUri));
	}
}

//#endregion

//#region Context menu

export function getPluginPolicyEnablement(plugin: IAgentPlugin, reader?: IReader): boolean | undefined {
	return plugin.policyEnablement?.read(reader) ?? (plugin.policyBlocked?.read(reader) === true ? false : undefined);
}

/** Whether the plugin is blocked by enterprise policy and cannot be enabled by the user. */
export function isPluginPolicyBlocked(plugin: IAgentPlugin): boolean {
	return getPluginPolicyEnablement(plugin) === false;
}

/** Whether the plugin is required by enterprise policy and cannot be disabled or uninstalled by the user. */
export function isPluginRequiredByPolicy(plugin: IAgentPlugin, reader?: IReader): boolean {
	return getPluginPolicyEnablement(plugin, reader) === true;
}

/** Whether the installed plugin at `uri`, or containing `uri`, is required by enterprise policy. */
export function isPluginUriRequiredByPolicy(agentPluginService: Pick<IAgentPluginService, 'plugins'>, uri: URI): boolean {
	return agentPluginService.plugins.get().some(plugin => isEqualOrParent(uri, plugin.uri) && isPluginRequiredByPolicy(plugin));
}

/** Explains that a plugin's state is controlled by the user's organization. */
export function getPluginManagedByOrganizationMessage(): string {
	return localize('pluginManagedByOrganizationMessage', "This plugin is managed by your organization.");
}

/** Notifies the user that a plugin is managed by their organization and cannot be enabled. */
export function notifyPluginPolicyBlocked(notificationService: INotificationService, pluginName: string): void {
	notificationService.warn(localize('pluginPolicyBlocked', "The plugin \"{0}\" has been disabled by your organization and cannot be enabled.", pluginName));
}

/**
 * An "Enable" action for a policy-blocked plugin: instead of enabling, it
 * explains via a notification that the plugin is managed by the organization.
 */
export function createPolicyBlockedEnableAction(plugin: IAgentPlugin, notificationService: INotificationService): Action {
	return new Action('agentPlugin.enableBlocked', localize('enable', "Enable"), undefined, true,
		() => { notifyPluginPolicyBlocked(notificationService, plugin.label); return Promise.resolve(); });
}

function createPolicyForceEnabledDisableAction(plugin: IAgentPlugin, notificationService: INotificationService): Action {
	return new Action('agentPlugin.disableManaged', localize('disable', "Disable"), undefined, true, () => {
		notificationService.warn(localize('pluginPolicyForceEnabled', "The plugin \"{0}\" has been enabled by your organization and cannot be disabled.", plugin.label));
	});
}

export function createPolicyManagedEnablementAction(plugin: IAgentPlugin, notificationService: INotificationService): Action | undefined {
	const policyEnablement = getPluginPolicyEnablement(plugin);
	return policyEnablement === true
		? createPolicyForceEnabledDisableAction(plugin, notificationService)
		: policyEnablement === false
			? createPolicyBlockedEnableAction(plugin, notificationService)
			: undefined;
}

/**
 * Builds the standard context menu action groups for an installed plugin.
 */
export function getInstalledPluginContextMenuActions(plugin: IAgentPlugin, instantiationService: IInstantiationService, removePlugin?: () => Promise<boolean>, runtimeEnablementActions?: IAction[], managementActions: IAction[] = []): IAction[][] {
	return instantiationService.invokeFunction(accessor => {
		const agentPluginService = accessor.get(IAgentPluginService);
		const workspaceService = accessor.get(IWorkspaceContextService);
		const groups: IAction[][] = [];
		const policyAction = createPolicyManagedEnablementAction(plugin, accessor.get(INotificationService));
		if (policyAction) {
			groups.push([policyAction]);
		} else if (plugin.copilotCliInstallation) {
			const enabled = isContributionEnabled(plugin.enablement.get());
			groups.push(runtimeEnablementActions ?? [new Action('agentPlugin.toggleRuntime', enabled ? localize('disableGlobally', "Disable Globally") : localize('enableGlobally', "Enable Globally"), undefined, plugin.setEnabled !== undefined,
				() => setAgentPluginEnablement(plugin, agentPluginService.enablementModel, enabled ? ContributionEnablementState.DisabledProfile : ContributionEnablementState.EnabledProfile))]);
		} else {
			groups.push(buildEnablementContextMenuGroup(
				plugin.enablement.get(),
				plugin.uri.toString(),
				agentPluginService.enablementModel,
				workspaceService,
				'agentPlugin',
				state => setAgentPluginEnablement(plugin, agentPluginService.enablementModel, state),
			));
		}

		groups.push([
			instantiationService.createInstance(OpenPluginFolderAction, plugin.uri),
			instantiationService.createInstance(OpenPluginReadmeAction, joinPath(plugin.uri, 'README.md')),
		]);
		const uninstallAction = createUninstallPluginAction(plugin, removePlugin);
		if (uninstallAction) {
			groups.push([...managementActions, uninstallAction]);
		} else if (managementActions.length) {
			groups.push(managementActions);
		}
		return groups;
	});
}

/**
 * Builds scoped enablement actions whose switch reflects the host-reported effective activation.
 * Legacy VS Code-owned plugin menus continue to use {@link getInstalledPluginContextMenuActions}.
 */
export function getAgentHostPluginEnablementActions(agentHostCustomizations: IAgentHostCustomizationService, agentPluginService: IAgentPluginService | undefined, sessionResource: URI, customization: PluginCustomization, hasWorkspace: boolean): ICustomizationItemAction[] {
	const runtime = readRuntimePluginEnablement(customization);
	if (runtime) {
		const available = agentHostCustomizations.canSetRuntimePluginEnablement?.(sessionResource) === true;
		const managed = runtime.managedDesiredEnabled !== undefined;
		const ready = runtime.effectiveEnabled !== undefined;
		const workspaceScope = hasWorkspace && runtime.repositorySupported && typeof runtime.repositoryEnabled === 'boolean';
		const checked = runtime.effectiveEnabled ?? (workspaceScope ? runtime.repositoryEnabled : undefined) ?? runtime.globalEnabled;
		const create = (scope: 'global' | 'repository', enabled: boolean | null, supported: boolean): ICustomizationItemAction => ({
			id: `agentPlugin.runtime.${enabled === null ? 'inherit' : enabled ? 'enable' : 'disable'}.${scope}`,
			label: scope === 'global'
				? enabled ? localize('runtimePluginEnableGlobal', "Enable Globally") : localize('runtimePluginDisableGlobal', "Disable Globally")
				: enabled === null ? localize('runtimePluginScopeGlobal', "Use Global Enablement")
					: enabled ? localize('runtimePluginEnableWorkspace', "Enable for Workspace") : localize('runtimePluginDisableWorkspace', "Disable for Workspace"),
			enabled: available && !managed && ready && supported && (scope === 'global' || runtime.repositoryEnabled !== undefined),
			tooltip: managed ? getPluginManagedByOrganizationMessage()
				: !available ? localize('runtimePluginHostUnsupported', "This host does not support plugin enablement.")
					: !supported ? localize('runtimePluginRepositoryUnsupported', "This plugin does not support workspace enablement. You can change global enablement.")
						: !ready ? localize('runtimePluginEnablementPending', "Plugin enablement is unavailable until this chat's session is ready.")
							: scope === 'repository' && runtime.repositoryEnabled === undefined ? localize('runtimePluginRepositoryStateUnavailable', "This host does not report the repository plugin setting.") : undefined,
			run: async () => {
				if (!available || managed || !ready || !supported || scope === 'repository' && runtime.repositoryEnabled === undefined || !agentHostCustomizations.setRuntimePluginEnablement) {
					throw new Error(localize('runtimePluginActionUnavailable', "Plugin enablement is unavailable."));
				}
				await agentHostCustomizations.setRuntimePluginEnablement(sessionResource, customization.id, scope, enabled);
			},
		});
		const toggle = create(workspaceScope ? 'repository' : 'global', !checked, true);
		const scopeAction = create('repository', workspaceScope ? null : runtime.effectiveEnabled ?? runtime.globalEnabled, runtime.repositorySupported);
		return [
			{ ...toggle, checked, scope: workspaceScope ? 'workspace' : 'global' },
			...(hasWorkspace ? [{
				...scopeAction,
				id: `agentPlugin.runtime.scope.${workspaceScope ? 'global' : 'workspace'}`,
				scope: workspaceScope ? 'global' : 'workspace',
				label: workspaceScope ? localize('runtimePluginScopeGlobal', "Use Global Enablement") : localize('runtimePluginScopeWorkspace', "Manage Enablement for This Workspace"),
				tooltip: scopeAction.tooltip ?? (workspaceScope
					? localize('runtimePluginScopeGlobalDescription', "Remove the workspace override and follow global enablement. This may change whether the plugin is enabled.")
					: localize('runtimePluginScopeWorkspaceDescription', "Change enablement only for this workspace. The current activation is preserved.")),
			} satisfies ICustomizationItemAction] : []),
		];
	}
	const enablement = getCustomizationScopeEnablement(customization);
	const actions = [
		createAgentHostPluginEnablementAction(agentHostCustomizations, agentPluginService, sessionResource, customization, CustomizationEnablementKind.Global, !enablement.global, 'global'),
	];
	if (hasWorkspace) {
		actions.push(createAgentHostPluginEnablementAction(agentHostCustomizations, agentPluginService, sessionResource, customization, CustomizationEnablementKind.Workspace, !enablement.workspace, 'workspace'));
	}
	actions.push(createAgentHostPluginEnablementAction(agentHostCustomizations, agentPluginService, sessionResource, customization, CustomizationEnablementKind.Session, !enablement.session, 'session'));
	return actions;
}

type AgentHostPluginEnablementTarget = {
	readonly id: string;
	readonly uri: string;
	readonly clientId?: string;
	readonly enablement?: readonly NonNullable<PluginCustomization['enablement']>[number][];
	readonly _meta?: Record<string, unknown>;
};

/**
 * Routes a plugin enablement change to the client that owns its global decision
 * or to the agent host for all other scopes.
 */
export async function setAgentHostPluginEnablement(agentHostCustomizations: IAgentHostCustomizationService, agentPluginService: IAgentPluginService | undefined, sessionResource: URI, plugin: AgentHostPluginEnablementTarget, kind: CustomizationEnablementKind, enabled: boolean): Promise<void> {
	if (readRuntimePluginEnablement(plugin)) {
		if (kind === CustomizationEnablementKind.Session || !agentHostCustomizations.setRuntimePluginEnablement) {
			throw new Error(localize('runtimePluginScopeUnavailable', "This plugin supports only runtime-owned global or repository enablement."));
		}
		await agentHostCustomizations.setRuntimePluginEnablement(sessionResource, plugin.id, kind === CustomizationEnablementKind.Global ? 'global' : 'repository', enabled);
		return;
	}
	if (kind === CustomizationEnablementKind.Global && plugin.clientId !== undefined) {
		if (agentPluginService === undefined) {
			throw new Error('A client-published plugin requires its client enablement service');
		}
		const clientUri = agentHostCustomizations.getClientPluginUri(sessionResource, plugin);
		const installed = clientUri && agentPluginService.plugins.get().find(candidate => isEqual(candidate.uri, clientUri));
		if (!installed) {
			throw new Error(localize('pluginNotAvailable', "Plugin '{0}' is no longer available.", plugin.uri));
		}
		await setAgentPluginEnablement(installed, agentPluginService.enablementModel, enabled ? ContributionEnablementState.EnabledProfile : ContributionEnablementState.DisabledProfile);
		return;
	}
	agentHostCustomizations.setCustomizationEnablement(sessionResource, plugin.id, plugin.enablement, kind, enabled);
}

/** Creates the container action used by a child blocked by a disabled plugin. */
export function createAgentHostEnablePluginAction(agentHostCustomizations: IAgentHostCustomizationService, agentPluginService: IAgentPluginService | undefined, sessionResource: URI, plugin: AgentHostPluginEnablementTarget, kind: CustomizationEnablementKind): ICustomizationItemAction {
	return {
		id: 'agentPlugin.agentHost.enableContainer',
		label: localize('agentHostPluginEnableContainer', "Enable Plugin"),
		run: () => {
			return setAgentHostPluginEnablement(agentHostCustomizations, agentPluginService, sessionResource, plugin, kind, true);
		},
	};
}

function createAgentHostPluginEnablementAction(agentHostCustomizations: IAgentHostCustomizationService, agentPluginService: IAgentPluginService | undefined, sessionResource: URI, customization: PluginCustomization, kind: CustomizationEnablementKind, enabled: boolean, scope: 'global' | 'workspace' | 'session'): ICustomizationItemAction {
	const label = enabled
		? scope === 'global' ? localize('agentHostPluginEnable', "Enable") : scope === 'workspace' ? localize('agentHostPluginEnableWorkspace', "Enable (Workspace)") : localize('agentHostPluginEnableSession', "Enable (Session)")
		: scope === 'global' ? localize('agentHostPluginDisable', "Disable") : scope === 'workspace' ? localize('agentHostPluginDisableWorkspace', "Disable (Workspace)") : localize('agentHostPluginDisableSession', "Disable (Session)");
	return {
		id: `agentPlugin.agentHost.${enabled ? 'enable' : 'disable'}.${scope}`,
		label,
		run: () => {
			return setAgentHostPluginEnablement(agentHostCustomizations, agentPluginService, sessionResource, customization, kind, enabled);
		},
	};
}

//#endregion

//#region Dropdown enablement actions for editor-style action bars

/**
 * Sub-action base class that auto-hides when disabled, for use inside
 * {@link EnablementDropDownAction}.
 */
class EnablementSubAction extends Action {
	private _hidden: boolean;
	get hidden(): boolean { return this._hidden; }
	set hidden(v: boolean) { this._hidden = v; }

	constructor(id: string, label: string, cssClass: string, enabled: boolean, actionCallback: () => Promise<void>) {
		super(id, label, cssClass, enabled, actionCallback);
		this._hidden = !enabled;
	}

	protected override _setEnabled(value: boolean): void {
		super._setEnabled(value);
		this.hidden = !value;
	}
}

interface IEnablementActionChangeEvent extends IActionChangeEvent {
	readonly menuActions?: IAction[];
}

/**
 * Dropdown action that aggregates enablement sub-actions and shows the
 * first visible one as the primary button, with others in the dropdown.
 * Hides itself entirely when all sub-actions are hidden.
 */
export class EnablementDropDownAction extends Action {
	readonly menuActionClassNames = ['extension-action', 'label', 'filled-label', 'action-dropdown'];
	private _menuActions: IAction[] = [];
	get menuActions(): IAction[] { return [...this._menuActions]; }

	private _isHidden = false;
	get isHidden(): boolean { return this._isHidden; }

	protected override readonly _onDidChange = new Emitter<IEnablementActionChangeEvent>();
	override get onDidChange() { return this._onDidChange.event; }

	private readonly subActions: EnablementSubAction[];

	constructor(id: string, subActions: EnablementSubAction[]) {
		super(id, undefined, 'extension-action label filled-label action-dropdown');
		this.subActions = subActions;
		for (const a of subActions) {
			a.onDidChange(() => this._updateDropdown());
		}
		this._updateDropdown();
	}

	private _updateDropdown(): void {
		const visible = this.subActions.filter(a => !a.hidden);
		const primary = visible[0];
		this._menuActions = visible.length > 1 ? [...visible] : [];

		if (primary) {
			this._isHidden = false;
			this.enabled = true;
			this.label = primary.label;
			this.tooltip = primary.tooltip;
		} else {
			this._isHidden = true;
			this.enabled = false;
		}
		this._onDidChange.fire({ menuActions: this._menuActions });
	}

	override async run(): Promise<void> {
		const primary = this.subActions.find(a => !a.hidden);
		await primary?.run();
	}

	override dispose(): void {
		for (const a of this.subActions) {
			a.dispose();
		}
		super.dispose();
	}
}

/**
 * View item for {@link EnablementDropDownAction} that properly hides
 * the dropdown chevron when there are no secondary actions.
 */
export class EnablementDropdownActionViewItem extends ActionWithDropdownActionViewItem {
	constructor(
		action: EnablementDropDownAction,
		options: IActionViewItemOptions & IActionWithDropdownActionViewItemOptions,
		contextMenuProvider: IContextMenuProvider,
	) {
		super(null, action, options, contextMenuProvider);
		this._register(action.onDidChange(e => {
			if (hasKey(e, { menuActions: true })) {
				this.updateClass();
			}
		}));
	}

	override render(container: HTMLElement): void {
		super.render(container);
		this.updateClass();
	}

	protected override updateClass(): void {
		super.updateClass();
		if (this.element && this.dropdownMenuActionViewItem?.element) {
			const action = this._action as EnablementDropDownAction;
			this.element.classList.toggle('hide', action.isHidden);
			const isMenuEmpty = action.menuActions.length === 0;
			this.element.classList.toggle('empty', isMenuEmpty);
			this.dropdownMenuActionViewItem.element.classList.toggle('hide', isMenuEmpty);
		}
	}
}

/**
 * Creates the enable dropdown action for a plugin, containing Enable
 * and Enable (Workspace) sub-actions.
 */
export function createEnablePluginDropDown(
	plugin: IAgentPlugin,
	enablementModel: IEnablementModel,
	workspaceContextService: IWorkspaceContextService,
): EnablementDropDownAction {
	const hasWorkspace = workspaceContextService.getWorkbenchState() !== WorkbenchState.EMPTY;

	const enable = new EnablementSubAction('agentPlugin.enable', localize('enable', "Enable"), 'extension-action label filled-label prominent',
		isContributionDisabled(plugin.enablement.get()),
		() => setAgentPluginEnablement(plugin, enablementModel, ContributionEnablementState.EnabledProfile));

	const enableWorkspace = new EnablementSubAction('agentPlugin.enableForWorkspace', localize('enableForWorkspace', "Enable (Workspace)"), 'extension-action label filled-label',
		isContributionDisabled(plugin.enablement.get()) && hasWorkspace,
		() => setAgentPluginEnablement(plugin, enablementModel, ContributionEnablementState.EnabledWorkspace));

	return new EnablementDropDownAction('agentPlugin.enableDropdown', plugin.copilotCliInstallation ? [enable] : [enable, enableWorkspace]);
}

/**
 * Creates the disable dropdown action for a plugin, containing Disable
 * and Disable (Workspace) sub-actions.
 */
export function createDisablePluginDropDown(
	plugin: IAgentPlugin,
	enablementModel: IEnablementModel,
	workspaceContextService: IWorkspaceContextService,
): EnablementDropDownAction {
	const hasWorkspace = workspaceContextService.getWorkbenchState() !== WorkbenchState.EMPTY;

	const disable = new EnablementSubAction('agentPlugin.disable', localize('disable', "Disable"), 'extension-action label filled-label disable',
		isContributionEnabled(plugin.enablement.get()),
		() => setAgentPluginEnablement(plugin, enablementModel, ContributionEnablementState.DisabledProfile));

	const disableWorkspace = new EnablementSubAction('agentPlugin.disableForWorkspace', localize('disableForWorkspace', "Disable (Workspace)"), 'extension-action label filled-label disable',
		isContributionEnabled(plugin.enablement.get()) && hasWorkspace,
		() => setAgentPluginEnablement(plugin, enablementModel, ContributionEnablementState.DisabledWorkspace));

	return new EnablementDropDownAction('agentPlugin.disableDropdown', plugin.copilotCliInstallation ? [disable] : [disable, disableWorkspace]);
}

//#endregion
