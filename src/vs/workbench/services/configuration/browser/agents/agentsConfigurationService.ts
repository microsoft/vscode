/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../../nls.js';
import { onUnexpectedError } from '../../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable, DisposableMap } from '../../../../../base/common/lifecycle.js';
import { ResourceMap } from '../../../../../base/common/map.js';
import { URI } from '../../../../../base/common/uri.js';
import { Promises, Queue } from '../../../../../base/common/async.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { JSONPath, ParseError, parse } from '../../../../../base/common/json.js';
import { applyEdits, setProperty } from '../../../../../base/common/jsonEdit.js';
import { Edit, FormattingOptions } from '../../../../../base/common/jsonFormatter.js';
import { deepClone, equals } from '../../../../../base/common/objects.js';
import { IStringDictionary } from '../../../../../base/common/collections.js';
import { distinct, equals as arrayEquals } from '../../../../../base/common/arrays.js';
import { OS, OperatingSystem } from '../../../../../base/common/platform.js';
import { IConfigurationChange, IConfigurationChangeEvent, IConfigurationData, IConfigurationOverrides, IConfigurationService, IConfigurationUpdateOptions, IConfigurationUpdateOverrides, IConfigurationValue, ConfigurationTarget, isConfigurationOverrides, isConfigurationUpdateOverrides } from '../../../../../platform/configuration/common/configuration.js';
import { ChatAIDisabledSettingId } from '../../../../../platform/chat/common/chatSettings.js';
import { ConfigurationChangeEvent, ConfigurationModel, ConfigurationParseOptions } from '../../../../../platform/configuration/common/configurationModels.js';
import { IPolicyConfiguration, NullPolicyConfiguration, PolicyConfiguration } from '../../../../../platform/configuration/common/configurations.js';
import { Extensions, IConfigurationRegistry, IRegisteredConfigurationPropertySchema, keyFromOverrideIdentifiers } from '../../../../../platform/configuration/common/configurationRegistry.js';
import { IFileService, FileOperationError, FileOperationResult } from '../../../../../platform/files/common/files.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { INotificationService, Severity } from '../../../../../platform/notification/common/notification.js';
import { IPolicyService, NullPolicyService } from '../../../../../platform/policy/common/policy.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { IUriIdentityService } from '../../../../../platform/uriIdentity/common/uriIdentity.js';
import { IWorkspaceFoldersChangeEvent, IWorkspaceFolder, WorkbenchState, Workspace } from '../../../../../platform/workspace/common/workspace.js';
import { AgentsWorkspaceContextService } from './agentsWorkspaceContextService.js';
import { ApplicationConfiguration, DefaultConfiguration, FolderConfiguration, UserConfiguration, WorkspaceConfiguration } from '../configuration.js';
import { APPLICATION_SCOPES, APPLY_ALL_PROFILES_SETTING, PROFILE_SCOPES, FOLDER_CONFIG_FOLDER_NAME, FOLDER_SETTINGS_PATH, IConfigurationCache, ILayoutSettings, IWorkbenchConfigurationService, RestrictedSettings } from '../../common/configuration.js';
import { Configuration } from '../../common/configurationModels.js';
import { ConfigurationEditingError, ConfigurationEditingErrorCode } from '../../common/configurationEditing.js';
import { IEditorService } from '../../../editor/common/editorService.js';
import { IUserDataProfileService } from '../../../userDataProfile/common/userDataProfile.js';
import { IUserDataProfilesService } from '../../../../../platform/userDataProfile/common/userDataProfile.js';
import { IBrowserWorkbenchEnvironmentService } from '../../../environment/browser/environmentService.js';

// Import to register configuration contributions
import '../configurationService.js';

/**
 * Options of the {@link AgentsConfigurationService}.
 */
export interface IAgentsConfigurationServiceOptions {
	/**
	 * Whether the service backs the Agents mode of an editor window
	 * rather than the Agents window. In that mode the `agentsWindow` overrides of a
	 * setting (its default and whether it is read-only) are ignored.
	 */
	readonly agentsMode?: boolean;

	/**
	 * Given in Agents mode, so that application settings and settings
	 * applied to all profiles are read from and written to the default profile,
	 * as in the editor window.
	 */
	readonly userDataProfilesService?: IUserDataProfilesService;
}

class AgentsDefaultConfiguration extends DefaultConfiguration {

	constructor(
		private readonly agentsMode: boolean,
		...args: ConstructorParameters<typeof DefaultConfiguration>
	) {
		super(...args);
	}

	protected override getDefaultValue(_key: string, propertySchema: IRegisteredConfigurationPropertySchema): unknown {
		if (!this.agentsMode && propertySchema.agentsWindow && propertySchema.defaultValueSource !== 'experiments') {
			return deepClone(propertySchema.agentsWindow.default);
		}
		return super.getDefaultValue(_key, propertySchema);
	}

}

/** The settings of a folder about to be added, loaded apart from the configuration until the folder is. */
interface IStagedFolderConfiguration {
	readonly folder: IWorkspaceFolder;
	readonly folderConfiguration: FolderConfiguration;
	/** The settings as of the latest completed read. */
	configurationModel: ConfigurationModel;
	/** The read in flight, which also covers the changes made while it runs. Reads run one at a time, in order. */
	reading: Promise<void> | undefined;
	/** Whether the settings changed after the read in flight started, so that it reads them again. */
	stale: boolean;
}

/** A folders change in flight, with what it is to fire once it commits. */
interface IPendingFolderChange {
	readonly previousData: IConfigurationData;
	readonly previousWorkspace: Workspace;
	readonly change: IConfigurationChange;
	readonly staged?: readonly IStagedFolderConfiguration[];
}

export class AgentsConfigurationService extends Disposable implements IWorkbenchConfigurationService {

	declare readonly _serviceBrand: undefined;

	private _configuration: Configuration;
	private readonly defaultConfiguration: DefaultConfiguration;
	private readonly policyConfiguration: IPolicyConfiguration;
	private readonly userConfiguration: UserConfiguration;
	private readonly applicationConfiguration: ApplicationConfiguration | undefined;
	private readonly applicationSettingsResource: URI | undefined;
	private readonly workspaceConfiguration: WorkspaceConfiguration;
	private readonly cachedFolderConfigs = this._register(new DisposableMap<URI, FolderConfiguration>(new ResourceMap()));
	private readonly pendingFolderChanges = new WeakMap<IWorkspaceFoldersChangeEvent, IPendingFolderChange>();
	/** The folder settings staged for changes in flight, disposed with this service if their change never ends. */
	private readonly stagedFolderConfigs = this._register(new DisposableMap<FolderConfiguration, FolderConfiguration>());
	private readonly readOnlyKeys = new Set<string>();
	private readonly agentsMode: boolean;

	private readonly _onDidChangeConfiguration = this._register(new Emitter<IConfigurationChangeEvent>());
	readonly onDidChangeConfiguration = this._onDidChangeConfiguration.event;

	readonly onDidChangeRestrictedSettings = Event.None;
	readonly restrictedSettings: RestrictedSettings = { default: [] };

	private readonly configurationRegistry = Registry.as<IConfigurationRegistry>(Extensions.Configuration);

	private readonly settingsResource: URI;
	private instantiationService: IInstantiationService | undefined;
	private configurationEditing: ConfigurationEditing | undefined;

	constructor(
		userDataProfileService: IUserDataProfileService,
		private readonly workspaceService: AgentsWorkspaceContextService,
		private readonly uriIdentityService: IUriIdentityService,
		private readonly fileService: IFileService,
		policyService: IPolicyService,
		private readonly logService: ILogService,
		configurationCache: IConfigurationCache,
		environmentService: IBrowserWorkbenchEnvironmentService,
		options?: IAgentsConfigurationServiceOptions,
	) {
		super();

		this.agentsMode = !!options?.agentsMode;
		this.settingsResource = userDataProfileService.currentProfile.settingsResource;
		this.defaultConfiguration = this._register(new AgentsDefaultConfiguration(this.agentsMode, userDataProfileService.currentProfile.id, configurationCache, environmentService, logService));
		this.policyConfiguration = policyService instanceof NullPolicyService ? new NullPolicyConfiguration() : this._register(new PolicyConfiguration(this.defaultConfiguration, policyService, logService));
		this.initReadOnlyKeys();
		const userDataProfilesService = this.agentsMode ? options?.userDataProfilesService : undefined;
		if (userDataProfilesService && !userDataProfileService.currentProfile.isDefault && !userDataProfileService.currentProfile.useDefaultFlags?.settings) {
			this.applicationSettingsResource = userDataProfilesService.defaultProfile.settingsResource;
			this.applicationConfiguration = this._register(new ApplicationConfiguration(userDataProfilesService, fileService, uriIdentityService, logService, [...this.readOnlyKeys]));
			this._register(this.applicationConfiguration.onDidChangeConfiguration(model => this.onApplicationConfigurationChanged(model)));
		}
		this.userConfiguration = this._register(new UserConfiguration(userDataProfileService.currentProfile.settingsResource, userDataProfileService.currentProfile.tasksResource, userDataProfileService.currentProfile.mcpResource, this.getUserParseOptions(undefined), fileService, uriIdentityService, logService));
		this.workspaceConfiguration = this._register(new WorkspaceConfiguration({ needsCaching: () => false, read: async () => '', write: async () => { }, remove: async () => { } }, fileService, uriIdentityService, logService));

		this._configuration = new Configuration(
			ConfigurationModel.createEmptyModel(logService),
			ConfigurationModel.createEmptyModel(logService),
			ConfigurationModel.createEmptyModel(logService),
			ConfigurationModel.createEmptyModel(logService),
			ConfigurationModel.createEmptyModel(logService),
			ConfigurationModel.createEmptyModel(logService),
			new ResourceMap(),
			ConfigurationModel.createEmptyModel(logService),
			new ResourceMap<ConfigurationModel>(),
			this.workspaceService.getWorkspace() as Workspace,
			this.logService
		);

		this._register(this.defaultConfiguration.onDidChangeConfiguration(({ defaults, properties }) => this.onDefaultConfigurationChanged(defaults, properties)));
		this._register(this.policyConfiguration.onDidChangeConfiguration(configurationModel => this.onPolicyConfigurationChanged(configurationModel)));
		this._register(this.userConfiguration.onDidChangeConfiguration(userConfiguration => this.onUserConfigurationChanged(userConfiguration)));
		this._register(this.workspaceConfiguration.onDidUpdateConfiguration(() => this.onWorkspaceConfigurationChanged()));
		this._register(this.workspaceService.onWillChangeWorkspaceFolders(e => e.join(this.loadAddedFolderConfigurations(e.changes))));
		this._register(this.workspaceService.onDidChangeWorkspaceFolders(e => this.onWorkspaceFoldersChanged(e)));
		this._register(this.workspaceService.onDidDropWorkspaceFoldersChange(e => this.onWorkspaceFoldersChangeDropped(e)));
	}

	async initialize(): Promise<void> {
		const workspace = this.workspaceService.getWorkspace() as Workspace;
		const workspaceSettingsFile = this.getWorkspaceSettingsFile();
		// Policy definitions depend on the initialized default configuration.
		await this.defaultConfiguration.initialize();
		const [, initialUserModel, applicationModel] = await Promise.all([
			this.policyConfiguration.initialize(),
			this.userConfiguration.initialize(),
			this.applicationConfiguration ? this.applicationConfiguration.initialize() : Promise.resolve(ConfigurationModel.createEmptyModel(this.logService)),
			// Without a workspace settings file, the workspace settings stay empty
			workspaceSettingsFile ? this.workspaceConfiguration.initialize({ id: workspace.id, configPath: workspaceSettingsFile }, true) : Promise.resolve(),
		]);
		this.workspaceConfiguration.reparseWorkspaceSettings({ exclude: [...this.readOnlyKeys] });
		const userModel = this.applicationConfiguration ? this.userConfiguration.reparse(this.getUserParseOptions(applicationModel)) : initialUserModel;

		// Capture models after file loading so policy updates during initialization are preserved.
		const [defaultModel, policyModel, workspaceModel] = [
			this.defaultConfiguration.configurationModel,
			this.policyConfiguration.configurationModel,
			this.workspaceConfiguration.getConfiguration(),
		];
		this._configuration = new Configuration(
			defaultModel,
			policyModel,
			applicationModel,
			userModel,
			ConfigurationModel.createEmptyModel(this.logService),
			workspaceModel,
			new ResourceMap(),
			ConfigurationModel.createEmptyModel(this.logService),
			new ResourceMap<ConfigurationModel>(),
			workspace,
			this.logService
		);
		await this.loadFolderConfigurations(workspace.folders);
	}

	/**
	 * This service is created before the workbench services, so it acquires
	 * the instantiation service later to create its {@link ConfigurationEditing}.
	 */
	acquireInstantiationService(instantiationService: IInstantiationService): void {
		this.instantiationService = instantiationService;
	}

	// #region IWorkbenchConfigurationService

	getConfigurationData(): IConfigurationData {
		return this._configuration.toData();
	}

	getValue<T>(): T;
	getValue<T>(section: string): T;
	getValue<T>(overrides: IConfigurationOverrides): T;
	getValue<T>(section: string, overrides: IConfigurationOverrides): T;
	getValue(arg1?: unknown, arg2?: unknown): unknown {
		const section = typeof arg1 === 'string' ? arg1 : undefined;
		const overrides = isConfigurationOverrides(arg1) ? arg1 : isConfigurationOverrides(arg2) ? arg2 : undefined;
		return this._configuration.getValue(section, overrides);
	}

	updateValue(key: string, value: unknown): Promise<void>;
	updateValue(key: string, value: unknown, overrides: IConfigurationOverrides | IConfigurationUpdateOverrides): Promise<void>;
	updateValue(key: string, value: unknown, target: ConfigurationTarget): Promise<void>;
	updateValue(key: string, value: unknown, overrides: IConfigurationOverrides | IConfigurationUpdateOverrides, target: ConfigurationTarget, options?: IConfigurationUpdateOptions): Promise<void>;
	async updateValue(key: string, value: unknown, arg3?: unknown, arg4?: unknown, options?: IConfigurationUpdateOptions): Promise<void> {
		const overrides: IConfigurationUpdateOverrides | undefined = isConfigurationUpdateOverrides(arg3) ? arg3
			: isConfigurationOverrides(arg3) ? { resource: arg3.resource, overrideIdentifiers: arg3.overrideIdentifier ? [arg3.overrideIdentifier] : undefined } : undefined;
		let target: ConfigurationTarget | undefined = (overrides ? arg4 : arg3) as ConfigurationTarget | undefined;

		const hasWorkspaceSettingsFile = !!this.getWorkspaceSettingsFile();

		// Always update chat.disableAIFeatures at workspace scope in the agents window
		if (key === ChatAIDisabledSettingId && hasWorkspaceSettingsFile) {
			target = ConfigurationTarget.WORKSPACE;
		}

		// Without a workspace file there is nowhere to store workspace settings: fail like an empty window does
		if (target === ConfigurationTarget.WORKSPACE && !hasWorkspaceSettingsFile) {
			throw new ConfigurationEditingError(localize('errorNoWorkspaceSettings', "Unable to write {0} to Workspace Settings because Workspace Settings are not available in this window.", key), ConfigurationEditingErrorCode.ERROR_NO_WORKSPACE_OPENED);
		}

		const targets: ConfigurationTarget[] = target ? [target] : [];

		if (overrides?.overrideIdentifiers) {
			overrides.overrideIdentifiers = distinct(overrides.overrideIdentifiers);
			overrides.overrideIdentifiers = overrides.overrideIdentifiers.length ? overrides.overrideIdentifiers : undefined;
		}

		const inspect = this.inspect(key, { resource: overrides?.resource, overrideIdentifier: overrides?.overrideIdentifiers ? overrides.overrideIdentifiers[0] : undefined });
		if (inspect.policyValue !== undefined) {
			throw new Error(`Unable to write ${key} because it is configured in system policy.`);
		}

		if (this.readOnlyKeys.has(key)) {
			throw new Error(`Unable to write ${key} because it is read-only in the Agents window.`);
		}

		if (!targets.length) {
			targets.push(...this.deriveConfigurationTargets(key, value, inspect));

			// Remove the setting, if the value is same as default value and is updated only in user target
			if (equals(value, inspect.defaultValue) && targets.length === 1 && targets[0] === ConfigurationTarget.USER) {
				value = undefined;
			}
		}

		if (overrides?.overrideIdentifiers?.length && overrides.overrideIdentifiers.length > 1) {
			const overrideIdentifiers = overrides.overrideIdentifiers.sort();
			const existingOverrides = this._configuration.localUserConfiguration.overrides.find(override => arrayEquals([...override.identifiers].sort(), overrideIdentifiers));
			if (existingOverrides) {
				overrides.overrideIdentifiers = existingOverrides.identifiers;
			}
		}

		await Promises.settled(targets.map(t => this.writeConfigurationValue(key, value, t, overrides, options)));
	}

	private async writeConfigurationValue(key: string, value: unknown, target: ConfigurationTarget, overrides: IConfigurationUpdateOverrides | undefined, options: IConfigurationUpdateOptions | undefined): Promise<void> {
		if (target === ConfigurationTarget.LAYOUT) {
			throw new Error(`Unable to write ${key} to Layout Settings because the Agents window has no named layouts.`);
		}

		if (!this.instantiationService) {
			throw new Error('Cannot write configuration because the configuration service is not yet ready to accept writes.');
		}

		let path = overrides?.overrideIdentifiers?.length ? [keyFromOverrideIdentifiers(overrides.overrideIdentifiers), key] : [key];

		const settingsResource = this.getSettingsResource(key, target, overrides?.resource ?? undefined);

		// When writing to the workspace configuration file, settings go under the "settings" key
		if (this.isWorkspaceConfigurationResource(settingsResource)) {
			path = ['settings', ...path];
		}

		// Use same instance of ConfigurationEditing to make sure all writes go through the same queue
		this.configurationEditing ??= this.instantiationService.createInstance(ConfigurationEditing);
		await this.configurationEditing.write(settingsResource, path, value, options);
		await this.reloadConfiguration(target);
	}

	private deriveConfigurationTargets(_key: string, value: unknown, inspect: IConfigurationValue<unknown>): ConfigurationTarget[] {
		if (equals(value, inspect.value)) {
			return [];
		}

		const definedTargets: ConfigurationTarget[] = [];
		if (inspect.workspaceFolderValue !== undefined) {
			definedTargets.push(ConfigurationTarget.WORKSPACE_FOLDER);
		}
		if (inspect.workspaceValue !== undefined) {
			definedTargets.push(ConfigurationTarget.WORKSPACE);
		}
		if (inspect.userValue !== undefined) {
			definedTargets.push(ConfigurationTarget.USER);
		}

		if (value === undefined) {
			// Remove the setting in all defined targets
			return definedTargets;
		}

		return [definedTargets[0] || ConfigurationTarget.USER];
	}

	/**
	 * The workspace file that holds this window's Workspace settings. An editor window in Agents mode has none:
	 * its workspace file is the Agents window's, which it never reads settings from or writes settings to.
	 */
	private getWorkspaceSettingsFile(): URI | undefined {
		return this.agentsMode ? undefined : this.workspaceService.getWorkspace().configuration ?? undefined;
	}

	private isWorkspaceConfigurationResource(resource: URI): boolean {
		const workspaceSettingsFile = this.getWorkspaceSettingsFile();
		return !!(workspaceSettingsFile && this.uriIdentityService.extUri.isEqual(workspaceSettingsFile, resource));
	}

	private getSettingsResource(key: string, target: ConfigurationTarget | undefined, resource: URI | undefined): URI {
		if (target === ConfigurationTarget.WORKSPACE_FOLDER) {
			if (resource) {
				const folder = this.workspaceService.getWorkspaceFolder(resource);
				if (folder) {
					return this.uriIdentityService.extUri.joinPath(folder.uri, FOLDER_SETTINGS_PATH);
				}
			}
		}
		if (target === ConfigurationTarget.WORKSPACE) {
			const workspaceSettingsFile = this.getWorkspaceSettingsFile();
			if (workspaceSettingsFile) {
				return workspaceSettingsFile;
			}
		}
		if (this.applicationSettingsResource && this.isSettingAppliedForAllProfiles(key)) {
			return this.applicationSettingsResource;
		}
		return this.settingsResource;
	}

	inspect<T>(key: string, overrides?: IConfigurationOverrides): IConfigurationValue<T> {
		return this._configuration.inspect<T>(key, overrides);
	}

	keys(): { default: string[]; policy: string[]; user: string[]; workspace: string[]; workspaceFolder: string[] } {
		return this._configuration.keys();
	}

	async reloadConfiguration(_target?: ConfigurationTarget | IWorkspaceFolder): Promise<void> {
		if (_target === undefined || _target === ConfigurationTarget.DEFAULT) {
			this.reloadDefaultConfiguration();
		}
		if (_target === ConfigurationTarget.DEFAULT) {
			return;
		}

		const previousData = this._configuration.toData();
		const change: IConfigurationChange = { keys: [], overrides: [] };
		if (this.applicationConfiguration) {
			const applicationChange = this._configuration.compareAndUpdateApplicationConfiguration(await this.applicationConfiguration.loadConfiguration());
			change.keys.push(...applicationChange.keys);
			change.overrides.push(...applicationChange.overrides);
		}
		await this.userConfiguration.initialize();
		const userChange = this._configuration.compareAndUpdateLocalUserConfiguration(this.userConfiguration.reparse(this.getUserParseOptions(this._configuration.applicationConfiguration)));
		change.keys.push(...userChange.keys);
		change.overrides.push(...userChange.overrides);

		// Reload workspace configuration
		const workspaceChange = await this.loadWorkspaceConfiguration();
		change.keys.push(...workspaceChange.keys);
		change.overrides.push(...workspaceChange.overrides);

		// Reload folder configurations
		for (const folder of this.workspaceService.getWorkspace().folders) {
			const folderConfiguration = this.cachedFolderConfigs.get(folder.uri);
			if (folderConfiguration) {
				const folderModel = await folderConfiguration.loadConfiguration();
				const folderChange = this._configuration.compareAndUpdateFolderConfiguration(folder.uri, folderModel);
				change.keys.push(...folderChange.keys);
				change.overrides.push(...folderChange.overrides);
			}
		}

		this.triggerConfigurationChange(change, previousData, ConfigurationTarget.USER);
	}

	private reloadDefaultConfiguration(): void {
		this.onDefaultConfigurationChanged(this.defaultConfiguration.reload());
	}

	hasCachedConfigurationDefaultsOverrides(): boolean {
		return this.defaultConfiguration.hasCachedConfigurationDefaultsOverrides();
	}

	async whenRemoteConfigurationLoaded(): Promise<void> { }

	isSettingAppliedForAllProfiles(key: string): boolean {
		const scope = this.configurationRegistry.getConfigurationProperties()[key]?.scope;
		if (scope && APPLICATION_SCOPES.includes(scope)) {
			return true;
		}
		const allProfilesSettings = this.getValue<string[]>(APPLY_ALL_PROFILES_SETTING) ?? [];
		return Array.isArray(allProfilesSettings) && allProfilesSettings.includes(key);
	}

	// The Agents window has no named layouts
	readonly layoutSettings: ILayoutSettings | undefined = undefined;
	readonly onDidChangeLayoutSettings: Event<void> = Event.None;

	setLayoutSettings(layout: ILayoutSettings | undefined): void {
		if (layout) {
			throw new Error('The Agents window has no named layouts.');
		}
	}

	getLayoutConfiguration(): IStringDictionary<unknown> {
		return {};
	}

	isActiveLayoutSetting(_key: string): boolean {
		return false;
	}

	// #endregion

	/**
	 * With an application layer, the profile's settings exclude application
	 * settings and settings applied to all profiles, as in the editor window.
	 */
	private getUserParseOptions(applicationModel: ConfigurationModel | undefined): Partial<ConfigurationParseOptions> {
		if (!this.applicationConfiguration) {
			return { exclude: [...this.readOnlyKeys] };
		}
		const allProfilesSettings = applicationModel?.getValue<string[]>(APPLY_ALL_PROFILES_SETTING);
		return {
			scopes: PROFILE_SCOPES,
			exclude: [...this.readOnlyKeys, ...(Array.isArray(allProfilesSettings) ? allProfilesSettings : [])]
		};
	}

	/**
	 * Whether the user cannot change the setting of `schema`: it is read-only in the Agents window (`agentsWindow.readOnly`).
	 * Nothing is read-only in Agents mode.
	 */
	private isReadOnly(schema: IRegisteredConfigurationPropertySchema | undefined): boolean {
		return !this.agentsMode && !!schema?.agentsWindow?.readOnly;
	}

	private initReadOnlyKeys(): void {
		const properties = this.configurationRegistry.getConfigurationProperties();
		for (const key in properties) {
			if (this.isReadOnly(properties[key])) {
				this.readOnlyKeys.add(key);
			}
		}
	}

	private updateReadOnlyKeys(changedProperties: string[]): void {
		const properties = this.configurationRegistry.getConfigurationProperties();
		for (const key of changedProperties) {
			if (this.isReadOnly(properties[key])) {
				this.readOnlyKeys.add(key);
			} else {
				this.readOnlyKeys.delete(key);
			}
		}
	}

	// #region Configuration change handlers

	private onDefaultConfigurationChanged(defaults: ConfigurationModel, properties?: string[]): void {
		if (properties) {
			this.updateReadOnlyKeys(properties);
		}
		const previousData = this._configuration.toData();
		const change = this._configuration.compareAndUpdateDefaultConfiguration(defaults, properties);
		if (this.applicationConfiguration) {
			this._configuration.updateApplicationConfiguration(this.applicationConfiguration.reparseExcluding([...this.readOnlyKeys]));
		}
		this._configuration.updateLocalUserConfiguration(this.userConfiguration.reparse(this.getUserParseOptions(this._configuration.applicationConfiguration)));
		this._configuration.updateWorkspaceConfiguration(this.workspaceConfiguration.reparseWorkspaceSettings({ exclude: [...this.readOnlyKeys] }));
		for (const folder of this.workspaceService.getWorkspace().folders) {
			const folderConfiguration = this.cachedFolderConfigs.get(folder.uri);
			if (folderConfiguration) {
				this._configuration.updateFolderConfiguration(folder.uri, folderConfiguration.reparseExcluding([...this.readOnlyKeys]));
			}
		}
		this.triggerConfigurationChange(change, previousData, ConfigurationTarget.DEFAULT);
	}

	private onPolicyConfigurationChanged(policyConfiguration: ConfigurationModel): void {
		const previousData = this._configuration.toData();
		const change = this._configuration.compareAndUpdatePolicyConfiguration(policyConfiguration);
		this.triggerConfigurationChange(change, previousData, ConfigurationTarget.DEFAULT);
	}

	private onApplicationConfigurationChanged(applicationModel: ConfigurationModel): void {
		const previousData = this._configuration.toData();
		const change = this._configuration.compareAndUpdateApplicationConfiguration(applicationModel);
		const userChange = this._configuration.compareAndUpdateLocalUserConfiguration(this.userConfiguration.reparse(this.getUserParseOptions(applicationModel)));
		change.keys.push(...userChange.keys);
		change.overrides.push(...userChange.overrides);
		this.triggerConfigurationChange(change, previousData, ConfigurationTarget.USER);
	}

	private onUserConfigurationChanged(userConfiguration: ConfigurationModel): void {
		const previousData = this._configuration.toData();
		const change = this._configuration.compareAndUpdateLocalUserConfiguration(userConfiguration);
		this.triggerConfigurationChange(change, previousData, ConfigurationTarget.USER);
	}

	private async onWorkspaceConfigurationChanged(): Promise<void> {
		const previousData = this._configuration.toData();
		const change = await this.loadWorkspaceConfiguration();
		this.triggerConfigurationChange(change, previousData, ConfigurationTarget.WORKSPACE);
	}

	private async loadWorkspaceConfiguration(): Promise<IConfigurationChange> {
		await this.workspaceConfiguration.reload();
		this.workspaceConfiguration.reparseWorkspaceSettings({ exclude: [...this.readOnlyKeys] });
		return this._configuration.compareAndUpdateWorkspaceConfiguration(this.workspaceConfiguration.getConfiguration());
	}

	/**
	 * Loads the settings of folders about to be added and remembers them with
	 * the configuration and folders from before this folders change, so that
	 * the change is fired once the workspace has its new folders. A change that
	 * never completes leaves nothing behind for the next one.
	 */
	private async loadAddedFolderConfigurations(changes: IWorkspaceFoldersChangeEvent): Promise<void> {
		const previousData = this._configuration.toData();
		// The workspace is updated in place, so keep its folders from before the change.
		const workspace = this.workspaceService.getWorkspace() as Workspace;
		const previousWorkspace = new Workspace(workspace.id, [...workspace.folders], workspace.transient, workspace.configuration ?? null, uri => this.uriIdentityService.extUri.ignorePathCasing(uri), workspace.name);
		if (this.agentsMode) {
			// In Agents mode the window mounts folders by itself, and such a change can be dropped before it commits: its
			// settings stay out of the configuration until it does
			const staged = await this.stageFolderConfigurations(changes.added);
			this.pendingFolderChanges.set(changes, { previousData, previousWorkspace, change: { keys: [], overrides: [] }, staged });
			return;
		}
		const change = await this.loadFolderConfigurations(changes.added);
		this.pendingFolderChanges.set(changes, { previousData, previousWorkspace, change });
	}

	/** Loads the settings of `folders` apart from the configuration, watching them for changes until they are promoted. */
	private async stageFolderConfigurations(folders: readonly IWorkspaceFolder[]): Promise<IStagedFolderConfiguration[]> {
		return Promise.all(folders.map(async folder => {
			const folderConfiguration = this.createFolderConfiguration(folder);
			this.stagedFolderConfigs.set(folderConfiguration, folderConfiguration);
			const staged: IStagedFolderConfiguration = { folder, folderConfiguration, configurationModel: ConfigurationModel.createEmptyModel(this.logService), reading: undefined, stale: false };
			folderConfiguration.addRelated(folderConfiguration.onDidChange(() => this.readStagedFolderConfiguration(staged)));
			await this.readStagedFolderConfiguration(staged);
			return staged;
		}));
	}

	/**
	 * Reads the settings of a staged folder, also once it was promoted, one read at a time: a change during a read reads
	 * them again, so that only the latest read counts. Settings read once the folder is in the workspace are published.
	 */
	private readStagedFolderConfiguration(staged: IStagedFolderConfiguration): Promise<void> {
		if (staged.reading) {
			staged.stale = true;
			return staged.reading;
		}
		const reading = staged.reading = (async () => {
			do {
				staged.stale = false;
				try {
					staged.configurationModel = await staged.folderConfiguration.loadConfiguration();
				} catch (error) {
					onUnexpectedError(error);
				}
			} while (staged.stale);
			staged.reading = undefined;
			// Settings read after their folder left the workspace, or once this service is gone, are not the window's
			if (!this._store.isDisposed && this.cachedFolderConfigs.get(staged.folder.uri) === staged.folderConfiguration) {
				const previousData = this._configuration.toData();
				const change = this._configuration.compareAndUpdateFolderConfiguration(staged.folder.uri, staged.configurationModel);
				this.triggerConfigurationChange(change, previousData, ConfigurationTarget.WORKSPACE_FOLDER);
			}
		})();
		return reading;
	}

	private createFolderConfiguration(folder: IWorkspaceFolder): FolderConfiguration {
		return new FolderConfiguration(false, folder, FOLDER_CONFIG_FOLDER_NAME, WorkbenchState.WORKSPACE, true, this.fileService, this.uriIdentityService, this.logService, { needsCaching: () => false, read: async () => '', write: async () => { }, remove: async () => { } }, [...this.readOnlyKeys]);
	}

	private onWorkspaceFoldersChanged(e: IWorkspaceFoldersChangeEvent): void {
		const pending = this.pendingFolderChanges.get(e);
		this.pendingFolderChanges.delete(e);
		const previousData = pending?.previousData ?? this._configuration.toData();
		const keys: string[] = [...pending?.change.keys ?? []];
		const overrides: [string, string[]][] = [...pending?.change.overrides ?? []];
		// Promote the settings staged for the added folders, now that they are in the workspace
		for (const { folder, folderConfiguration, configurationModel, reading } of pending?.staged ?? []) {
			this.stagedFolderConfigs.deleteAndLeak(folderConfiguration);
			this.cachedFolderConfigs.set(folder.uri, folderConfiguration);
			if (reading) {
				// The settings changed since they were read: the read in flight publishes them once it completes
				continue;
			}
			const change = this._configuration.compareAndUpdateFolderConfiguration(folder.uri, configurationModel);
			keys.push(...change.keys);
			overrides.push(...change.overrides);
		}
		// Remove configurations for removed folders
		for (const folder of e.removed) {
			const change = this._configuration.compareAndDeleteFolderConfiguration(folder.uri);
			keys.push(...change.keys);
			overrides.push(...change.overrides);
			this.cachedFolderConfigs.deleteAndDispose(folder.uri);
		}
		if (keys.length || overrides.length) {
			this.triggerConfigurationChange({ keys, overrides }, previousData, ConfigurationTarget.WORKSPACE_FOLDER, pending?.previousWorkspace);
		}
	}

	/**
	 * Forgets the settings loaded for the folders of a change that was dropped, so they are neither visible nor
	 * watched; nothing was fired for them.
	 */
	private onWorkspaceFoldersChangeDropped(e: IWorkspaceFoldersChangeEvent): void {
		const pending = this.pendingFolderChanges.get(e);
		this.pendingFolderChanges.delete(e);
		if (pending?.staged) {
			pending.staged.forEach(({ folderConfiguration }) => this.stagedFolderConfigs.deleteAndDispose(folderConfiguration));
			return;
		}
		for (const folder of e.added) {
			this._configuration.compareAndDeleteFolderConfiguration(folder.uri);
			this.cachedFolderConfigs.deleteAndDispose(folder.uri);
		}
	}

	private onWorkspaceFolderConfigurationChanged(folder: IWorkspaceFolder): void {
		const folderConfiguration = this.cachedFolderConfigs.get(folder.uri);
		if (folderConfiguration) {
			folderConfiguration.loadConfiguration().then(configurationModel => {
				// In Agents mode, settings read after their folder left the workspace, or once this service is gone, are not the window's
				if (this.agentsMode && (this._store.isDisposed || this.cachedFolderConfigs.get(folder.uri) !== folderConfiguration)) {
					return;
				}
				const previousData = this._configuration.toData();
				const change = this._configuration.compareAndUpdateFolderConfiguration(folder.uri, configurationModel);
				this.triggerConfigurationChange(change, previousData, ConfigurationTarget.WORKSPACE_FOLDER);
			}, onUnexpectedError);
		}
	}

	private async loadFolderConfigurations(folders: readonly IWorkspaceFolder[]): Promise<IConfigurationChange> {
		const keys: string[] = [];
		const overrides: [string, string[]][] = [];
		for (const folder of folders) {
			let folderConfiguration = this.cachedFolderConfigs.get(folder.uri);
			if (!folderConfiguration) {
				folderConfiguration = this.createFolderConfiguration(folder);
				folderConfiguration.addRelated(folderConfiguration.onDidChange(() => this.onWorkspaceFolderConfigurationChanged(folder)));
				this.cachedFolderConfigs.set(folder.uri, folderConfiguration);
			}
			const configurationModel = await folderConfiguration.loadConfiguration();
			const change = this._configuration.compareAndUpdateFolderConfiguration(folder.uri, configurationModel);
			keys.push(...change.keys);
			overrides.push(...change.overrides);
		}
		return { keys, overrides };
	}

	private triggerConfigurationChange(change: IConfigurationChange, previousData: IConfigurationData, target: ConfigurationTarget, previousWorkspace?: Workspace): void {
		if (change.keys.length) {
			const workspace = this.workspaceService.getWorkspace() as Workspace;
			const event = new ConfigurationChangeEvent(change, { data: previousData, workspace: previousWorkspace ?? workspace }, this._configuration, workspace, this.logService);
			event.source = target;
			this._onDidChangeConfiguration.fire(event);
		}
	}

	// #endregion
}

/**
 * Writes settings files and, like the workbench's `ConfigurationEditing`,
 * reports failed writes to the user unless the caller handles them.
 */
class ConfigurationEditing {

	private readonly queue = new Queue<void>();

	constructor(
		@IFileService private readonly fileService: IFileService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@INotificationService private readonly notificationService: INotificationService,
		@IEditorService private readonly editorService: IEditorService,
	) { }

	write(settingsResource: URI, path: JSONPath, value: unknown, options: IConfigurationUpdateOptions | undefined): Promise<void> {
		// queue up writes to prevent race conditions
		return this.queue.queue(async () => {
			try {
				await this.doWriteConfiguration(settingsResource, path, value);
			} catch (error) {
				if (options?.donotNotifyError) {
					throw error;
				}
				this.onError(error, settingsResource);
			}
		});
	}

	private onError(error: unknown, settingsResource: URI): void {
		if (error instanceof ConfigurationEditingError && error.code === ConfigurationEditingErrorCode.ERROR_INVALID_CONFIGURATION) {
			this.onInvalidConfigurationError(error, settingsResource);
		} else {
			this.notificationService.error(error instanceof Error ? error : String(error));
		}
	}

	private onInvalidConfigurationError(error: ConfigurationEditingError, settingsResource: URI): void {
		this.notificationService.prompt(Severity.Error, error.message, [{
			label: localize('openSettings', "Open Settings"),
			run: () => this.editorService.openEditor({ resource: settingsResource, options: { pinned: true } })
		}]);
	}

	private async doWriteConfiguration(settingsResource: URI, path: JSONPath, value: unknown): Promise<void> {
		let content: string;
		try {
			const fileContent = await this.fileService.readFile(settingsResource);
			content = fileContent.value.toString();
		} catch (error) {
			if ((error as FileOperationError).fileOperationResult === FileOperationResult.FILE_NOT_FOUND) {
				content = '{}';
			} else {
				throw error;
			}
		}

		const parseErrors: ParseError[] = [];
		parse(content, parseErrors, { allowTrailingComma: true, allowEmptyContent: true });
		if (parseErrors.length > 0) {
			throw new ConfigurationEditingError(localize('errorInvalidConfiguration', "Unable to write into the settings file. Please open the file to correct errors/warnings in the file and try again."), ConfigurationEditingErrorCode.ERROR_INVALID_CONFIGURATION);
		}

		const edits = this.getEdits(content, path, value);
		content = applyEdits(content, edits);

		await this.fileService.writeFile(settingsResource, VSBuffer.fromString(content));
	}

	private getEdits(content: string, path: JSONPath, value: unknown): Edit[] {
		const { tabSize, insertSpaces, eol } = this.formattingOptions;

		if (!path.length) {
			const newContent = JSON.stringify(value, null, insertSpaces ? ' '.repeat(tabSize) : '\t');
			return [{
				content: newContent,
				length: content.length,
				offset: 0
			}];
		}

		return setProperty(content, path, value, { tabSize, insertSpaces, eol });
	}

	private _formattingOptions: Required<FormattingOptions> | undefined;
	private get formattingOptions(): Required<FormattingOptions> {
		if (!this._formattingOptions) {
			let eol = OS === OperatingSystem.Linux || OS === OperatingSystem.Macintosh ? '\n' : '\r\n';
			const configuredEol = this.configurationService.getValue<string>('files.eol', { overrideIdentifier: 'jsonc' });
			if (configuredEol && typeof configuredEol === 'string' && configuredEol !== 'auto') {
				eol = configuredEol;
			}
			this._formattingOptions = {
				eol,
				insertSpaces: !!this.configurationService.getValue('editor.insertSpaces', { overrideIdentifier: 'jsonc' }),
				tabSize: this.configurationService.getValue('editor.tabSize', { overrideIdentifier: 'jsonc' })
			};
		}
		return this._formattingOptions;
	}
}
