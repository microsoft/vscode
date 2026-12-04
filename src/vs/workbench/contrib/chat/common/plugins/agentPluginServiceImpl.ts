/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { RunOnceScheduler } from '../../../../../base/common/async.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { arrayEquals } from '../../../../../base/common/equals.js';
import { Iterable } from '../../../../../base/common/iterator.js';
import { parse as parseJSONC } from '../../../../../base/common/json.js';
import { untildify } from '../../../../../base/common/labels.js';
import { Disposable, DisposableMap, DisposableStore, IDisposable, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { equals } from '../../../../../base/common/objects.js';
import { OperatingSystem } from '../../../../../base/common/platform.js';
import { autorun, derived, derivedOpts, IObservable, IReader, ISettableObservable, ITransaction, observableFromEvent, ObservablePromise, observableSignal, observableValue, transaction } from '../../../../../base/common/observable.js';
import {
	basename, dirname, extUriBiasedIgnorePathCase, isEqual, isEqualOrParent, joinPath
} from '../../../../../base/common/resources.js';
import { hasKey } from '../../../../../base/common/types.js';
import { URI } from '../../../../../base/common/uri.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { ConfigurationTarget, getConfigValueInTarget, IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { FileChangesEvent, FileOperationResult, IFileService, toFileOperationResult } from '../../../../../platform/files/common/files.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ContextKeyExpr, ContextKeyExpression, IContextKeyService } from '../../../../../platform/contextkey/common/contextkey.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { COPILOT_CLI_AGENT_PROVIDER_ID, type IAgentPluginInstallation } from '../../../../../platform/agentHost/common/agent.js';
import { IAgentHostService } from '../../../../../platform/agentHost/common/agentService.js';
import { ActionType } from '../../../../../platform/agentHost/common/state/sessionActions.js';
import { observableConfigValue } from '../../../../../platform/observable/common/platformObservableUtils.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { localize } from '../../../../../nls.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { ExtensionIdentifier, IExtensionManifest } from '../../../../../platform/extensions/common/extensions.js';
import { SyncDescriptor } from '../../../../../platform/instantiation/common/descriptors.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import {
	resolvePluginComponentDirs,
	getPluginManifestComponent,
	readPluginSkills,
	readMarkdownComponents,
	readPluginManifest,
	readPluginMcpServers,
	parseMcpServerDefinitionMap,
	detectPluginFormat,
	type PluginComponent,
	type IPluginFormatConfig,
	type IParsedHookGroup,
} from '../../../../../platform/agentPlugins/common/pluginParsers.js';
import { Extensions, IExtensionFeaturesRegistry, IExtensionFeatureTableRenderer, IRenderedData, IRowData, ITableData } from '../../../../services/extensionManagement/common/extensionFeatures.js';
import * as extensionsRegistry from '../../../../services/extensions/common/extensionsRegistry.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { ChatConfiguration } from '../constants.js';
import { ContributionEnablementState, IEnablementModel } from '../enablement.js';
import { AUTOMATION_BLUEPRINT_FILE_SUFFIX, parseAutomationBlueprint } from '../automations/automationBlueprint.js';
import { HookType } from '../promptSyntax/hookTypes.js';
import { AgentPluginCollisionEnablementModel, getAgentPluginPolicyEnablement, getAgentPluginPolicyId, getCanonicalAgentPluginCollisionGroups, getSortedAgentPlugins, IAgentPluginEnablementService, IDiscoveredAgentPlugins, isAgentPluginBlockedByPolicy, isAgentPluginForceEnabledByPolicy } from './agentPluginEnablement.js';
import { IAgentPluginRepositoryService } from './agentPluginRepositoryService.js';
import { AgentPluginDiscoveryKind, AgentPluginDiscoveryPriority, agentPluginDiscoveryRegistry, IAgentPlugin, IAgentPluginAutomation, IAgentPluginDiscovery, IAgentPluginHook, IAgentPluginInstruction, IAgentPluginService, ICopilotCliPluginInstallation, IGNORED_PLUGIN_DIR_NAMES, PLUGIN_WATCH_EXCLUDES, resolveNormalizedRealpath } from './agentPluginService.js';
import { IPluginInstallService } from './pluginInstallService.js';
import { IMarketplacePlugin, IPluginMarketplaceService } from './pluginMarketplaceService.js';

// Re-export shared helpers so existing consumers (including tests) continue to work.
export { shellQuotePluginRootInCommand, resolveMcpServersMap, convertBareEnvVarsToVsCodeSyntax } from '../../../../../platform/agentPlugins/common/pluginParsers.js';

/**
 * Converts platform-layer parsed hook groups to the workbench's {@link IAgentPluginHook} type.
 * The canonical type strings from the platform layer map directly to {@link HookType} enum values.
 */
function toAgentPluginHooks(groups: readonly IParsedHookGroup[]): IAgentPluginHook[] {
	return groups
		.filter(g => Object.values(HookType).includes(g.type as HookType))
		.map(g => ({
			type: g.type as HookType,
			hooks: g.commands,
			uri: g.uri,
			originalId: g.originalId,
		}));
}

/** File suffixes accepted for rule/instruction files (longest first for correct name stripping). */
const RULE_FILE_SUFFIXES = ['.instructions.md', '.mdc', '.md'];

/**
 * Resolves the workspace folder that contains the plugin URI for cwd resolution,
 * falling back to the first workspace folder for plugins outside the workspace.
 */
function resolveWorkspaceRoot(pluginUri: URI, workspaceContextService: IWorkspaceContextService): URI | undefined {
	const defaultFolder = workspaceContextService.getWorkspace().folders[0];
	const folder = workspaceContextService.getWorkspaceFolder(pluginUri) ?? defaultFolder;
	return folder?.uri;
}

export class AgentPluginService extends Disposable implements IAgentPluginService {

	declare readonly _serviceBrand: undefined;

	public readonly plugins: IObservable<readonly IAgentPlugin[]>;
	public readonly enablementModel: IEnablementModel;

	constructor(
		@IInstantiationService instantiationService: IInstantiationService,
		@IConfigurationService configurationService: IConfigurationService,
		@IAgentPluginEnablementService baseEnablementModel: IAgentPluginEnablementService,
		@ILogService logService: ILogService,
	) {
		super();

		const pluginsEnabled = observableConfigValue(ChatConfiguration.PluginsEnabled, true, configurationService);

		const discoveries: IAgentPluginDiscoveryWithPriority[] = [];
		for (const registration of agentPluginDiscoveryRegistry.getAll()) {
			const discovery = instantiationService.createInstance(registration.descriptor);
			this._register(discovery);
			discoveries.push({ discovery, priority: registration.priority, order: registration.order });
		}

		// Policy-driven enforcement, applied after discovery so that enterprise
		// policy is honored regardless of which discovery source surfaces a
		// plugin (local paths, marketplace, CLI install dir).
		const enabledPluginsPolicy = observableFromEvent(this,
			Event.filter(configurationService.onDidChangeConfiguration, e => e.affectsConfiguration(ChatConfiguration.EnabledPlugins)),
			() => configurationService.inspect<Record<string, boolean>>(ChatConfiguration.EnabledPlugins).policyValue,
		);

		const authoritativeEnablement = derived(reader => {
			const discoveredPlugins = readDiscoveredAgentPlugins(discoveries, reader);
			const policy = enabledPluginsPolicy.read(reader);
			const result = new Map<string, boolean>();
			if (discoveredPlugins) {
				for (const { plugins } of discoveredPlugins) {
					for (const plugin of plugins) {
						const enabled = (plugin as Partial<PluginEntry>).runtimeEnablement?.read(reader).enabled ?? getAgentPluginPolicyEnablement(plugin, policy);
						if (enabled !== undefined) {
							result.set(plugin.uri.toString(), enabled);
						}
					}
				}
			}
			return result;
		});

		const collisionGroups = derived(reader => {
			if (!pluginsEnabled.read(reader)) {
				return new Map<string, readonly string[]>();
			}
			const discoveredPlugins = readDiscoveredAgentPlugins(discoveries, reader);
			if (!discoveredPlugins) {
				return new Map<string, readonly string[]>();
			}
			const policy = enabledPluginsPolicy.read(reader);
			const runtimeEnabled = (plugin: IAgentPlugin) => (plugin as Partial<PluginEntry>).runtimeEnablement?.read(reader).enabled;
			const groups = getCanonicalAgentPluginCollisionGroups(
				discoveredPlugins,
				plugin => runtimeEnabled(plugin) === false || (runtimeEnabled(plugin) === undefined && isAgentPluginBlockedByPolicy(plugin, policy)),
				plugin => runtimeEnabled(plugin) === true || (runtimeEnabled(plugin) === undefined && isAgentPluginForceEnabledByPolicy(plugin, policy)),
			);
			const runtimePluginUris = new Set(discoveredPlugins.flatMap(discovery => discovery.plugins.filter(plugin => runtimeEnabled(plugin) === true).map(plugin => plugin.uri.toString())));
			const resolvedGroups = new Map<string, readonly string[]>();
			for (const group of new Set(groups.values())) {
				// Runtime activation takes precedence over workbench priorities and policy overlays.
				const sorted = [...group].sort((a, b) => Number(runtimePluginUris.has(b)) - Number(runtimePluginUris.has(a)));
				for (const key of sorted) {
					resolvedGroups.set(key, sorted);
				}
			}
			return resolvedGroups;
		});

		this.enablementModel = new RuntimeAgentPluginCollisionEnablementModel(baseEnablementModel, collisionGroups, authoritativeEnablement);

		for (const { discovery } of discoveries) {
			discovery.start(this.enablementModel);
		}

		this.plugins = derived(read => {
			if (!pluginsEnabled.read(read)) {
				return [];
			}
			const discoveredPlugins = readDiscoveredAgentPlugins(discoveries, read);
			if (!discoveredPlugins) {
				return [];
			}
			return getSortedAgentPlugins(discoveredPlugins);
		});

		this._register(autorun(reader => {
			const plugins = this.plugins.read(reader);
			const policy = enabledPluginsPolicy.read(reader);
			transaction(tx => {
				for (const plugin of plugins) {
					const policyValue = getAgentPluginPolicyEnablement(plugin, policy);
					if (setPolicyEnablement(plugin, policyValue, tx) && policyValue !== undefined) {
						logService.debug(`[AgentPluginService] Plugin '${getAgentPluginPolicyId(plugin) ?? plugin.uri.toString()}' ${policyValue ? 'enabled' : 'disabled'} by ChatEnabledPlugins policy`);
					}
				}
			});
		}));
	}
}

interface IAgentPluginDiscoveryWithPriority {
	readonly discovery: IAgentPluginDiscovery;
	readonly priority: AgentPluginDiscoveryPriority;
	readonly order: number;
}

function readDiscoveredAgentPlugins(discoveries: readonly IAgentPluginDiscoveryWithPriority[], reader: IReader): readonly IDiscoveredAgentPlugins[] | undefined {
	const result: IDiscoveredAgentPlugins[] = [];
	for (const { discovery, priority, order } of discoveries) {
		const plugins = discovery.plugins.read(reader);
		if (!plugins) {
			return undefined;
		}
		result.push({ plugins, priority, order });
	}
	return result;
}

/** A discovered plugin with service-owned enablement inputs. */
interface PluginEntry extends IAgentPlugin {
	readonly policyEnablement: IObservable<boolean | undefined>;
	readonly runtimeEnablement?: IObservable<IAgentPluginInstallation>;
}

/** A collision model whose authoritative inputs include runtime-owned activation. */
class RuntimeAgentPluginCollisionEnablementModel extends AgentPluginCollisionEnablementModel {
	readRuntimeEnabled(key: string, reader: IReader): ContributionEnablementState {
		return this.readEnabled(key, reader);
	}
}

/**
 * Sets a plugin's managed enablement decision. Safe to call
 * for any {@link IAgentPlugin}; entries without a settable observable (e.g. test
 * doubles) are ignored.
 */
function setPolicyEnablement(plugin: IAgentPlugin, policyValue: boolean | undefined, tx: ITransaction): boolean {
	if (plugin.copilotCliInstallation) {
		return false;
	}
	const obs = plugin.policyEnablement as ISettableObservable<boolean | undefined> | undefined;
	if (obs && typeof obs.set === 'function') {
		if (obs.get() === policyValue) {
			return false;
		}
		obs.set(policyValue, tx);
		return true;
	}
	return false;
}

/**
 * Minimal shape of a parsed plugin manifest. Known fields are typed; unknown
 * keys (e.g. `commands`, `skills`, `hooks`, `mcpServers`) remain `unknown` and
 * are parsed by the component readers.
 *
 * NOTE: `name` is typed as `string | undefined` to express intent, but
 * consumers must still runtime-validate it (manifests are untrusted JSON).
 */
interface IPluginManifest {
	readonly name?: string;
	readonly [key: string]: unknown;
}

/**
 * Describes a single discovered plugin source, before the shared
 * infrastructure builds the full {@link IAgentPlugin} from it.
 */
interface IPluginSource {
	readonly uri: URI;
	readonly fromMarketplace: IMarketplacePlugin | undefined;
	readonly copilotCliInstallation?: ICopilotCliPluginInstallation;
	readonly runtimeEnablement?: IObservable<IAgentPluginInstallation>;
	/** Repository root that serves as the boundary for component path resolution. */
	readonly repositoryUri?: URI;
	/** Whether to keep file watchers inside this plugin and reuse its entry between discovery refreshes. */
	readonly watchPluginContents?: boolean;
	/** Installed content revision, allowing immutable runtime entries to survive activation refreshes. */
	readonly contentRevision?: string;
	/** Called when remove is invoked on the plugin; absent for policy-managed plugins */
	remove?(): Promise<boolean>;
	setEnabled?(enabled: boolean): Promise<void>;
}

/**
 * Returns whether `event` affects `root` outside {@link IGNORED_PLUGIN_DIR_NAMES}.
 * Changes that only touch `.git` or `node_modules` inside `root` are ignored even
 * when another uncorrelated watcher (such as a workspace watcher) reports them.
 */
function isRelevantPluginChange(root: URI, event: FileChangesEvent): boolean {
	if (!event.affects(root)) {
		return false;
	}
	for (const resource of event.rawDeleted) {
		if (extUriBiasedIgnorePathCase.isEqualOrParent(root, resource)) {
			return true;
		}
		if (extUriBiasedIgnorePathCase.isEqualOrParent(resource, root)) {
			const rel = extUriBiasedIgnorePathCase.relativePath(root, resource);
			if (!rel || !rel.split('/').some(segment => IGNORED_PLUGIN_DIR_NAMES.has(segment))) {
				return true;
			}
		}
	}
	for (const resources of [event.rawAdded, event.rawUpdated]) {
		for (const resource of resources) {
			if (extUriBiasedIgnorePathCase.isEqualOrParent(resource, root)) {
				const rel = extUriBiasedIgnorePathCase.relativePath(root, resource);
				if (!rel || !rel.split('/').some(segment => IGNORED_PLUGIN_DIR_NAMES.has(segment))) {
					return true;
				}
			}
		}
	}
	return false;
}

/**
 * Shared base class for plugin discovery implementations. Contains the common
 * logic for reading plugin contents (commands, skills, agents, hooks, MCP server
 * definitions) from the filesystem and watching for live updates.
 *
 * Subclasses implement {@link _discoverPluginSources} to determine *which*
 * plugins exist, while this class handles the rest.
 */
export abstract class AbstractAgentPluginDiscovery extends Disposable implements IAgentPluginDiscovery {

	private readonly _pluginEntries = new Map<string, { plugin: PluginEntry; store: DisposableStore; format: IPluginFormatConfig; contentRevision: string | undefined; enablementModel: IEnablementModel }>();

	private readonly _plugins = observableValue<readonly IAgentPlugin[] | undefined>('discoveredAgentPlugins', undefined);
	public readonly plugins: IObservable<readonly IAgentPlugin[] | undefined> = this._plugins;

	private _discoverVersion = 0;
	protected _enablementModel!: IEnablementModel;

	constructor(
		protected readonly _fileService: IFileService,
		protected readonly _pathService: IPathService,
		protected readonly _logService: ILogService,
		protected readonly _workspaceContextService: IWorkspaceContextService,
	) {
		super();
	}

	public abstract start(enablementModel: IEnablementModel): void;

	protected async _refreshPlugins(): Promise<void> {
		const version = ++this._discoverVersion;
		const plugins = await this._discoverAndBuildPlugins(version);
		if (!this._isCurrentRefresh(version)) {
			return;
		}

		const previous = this._plugins.get();
		if (!previous || !arrayEquals(previous, plugins)) {
			this._plugins.set(plugins, undefined);
		}
	}

	/** Subclasses return plugin sources to discover. */
	protected abstract readonly _discoveryKind: AgentPluginDiscoveryKind;

	protected abstract _discoverPluginSources(): Promise<readonly IPluginSource[]>;

	private async _discoverAndBuildPlugins(version: number): Promise<readonly IAgentPlugin[]> {
		const sources = await this._discoverPluginSources();
		if (!this._isCurrentRefresh(version)) {
			return [];
		}

		const plugins: IAgentPlugin[] = [];
		const seenPluginUris = new Set<string>();
		const attemptedPluginUris = new Set<string>();

		for (const source of sources) {
			const key = source.uri.toString();
			if (!attemptedPluginUris.has(key)) {
				attemptedPluginUris.add(key);
				try {
					const format = await detectPluginFormat(source.uri, this._fileService);
					if (!this._isCurrentRefresh(version)) {
						return [];
					}
					const plugin = await this._toPlugin(source.uri, format, source.fromMarketplace, source.copilotCliInstallation, source.repositoryUri, source.watchPluginContents !== false, source.remove, source.setEnabled, version, source.runtimeEnablement, source.contentRevision);
					seenPluginUris.add(key);
					plugins.push(plugin);
				} catch (error) {
					this._logService.warn(`[AgentPluginDiscovery] Rejected plugin '${source.uri.toString()}': ${error instanceof Error ? error.message : String(error)}`);
				}
			}
		}

		if (this._isCurrentRefresh(version)) {
			this._disposePluginEntriesExcept(seenPluginUris);
		}

		plugins.sort((a, b) => a.uri.toString().localeCompare(b.uri.toString()));
		return plugins;
	}

	private _isCurrentRefresh(version: number): boolean {
		return version === this._discoverVersion && !this._store.isDisposed;
	}

	private async _toPlugin(uri: URI, format: IPluginFormatConfig, fromMarketplace: IMarketplacePlugin | undefined, copilotCliInstallation: ICopilotCliPluginInstallation | undefined, repositoryUri: URI | undefined, watchPluginContents: boolean, removeCallback: (() => Promise<boolean>) | undefined, setEnabled: ((enabled: boolean) => Promise<void>) | undefined, version: number, runtimeEnablement?: IPluginSource['runtimeEnablement'], contentRevision?: string): Promise<IAgentPlugin> {
		const key = uri.toString();
		const existing = this._pluginEntries.get(key);
		if (existing) {
			if (!this._isCurrentRefresh(version)) {
				return existing.plugin;
			}
			if ((!watchPluginContents && (contentRevision === undefined || existing.contentRevision !== contentRevision)) || existing.enablementModel !== this._enablementModel || existing.format.format !== format.format || existing.format.manifestPath !== format.manifestPath) {
				existing.store.dispose();
				this._pluginEntries.delete(key);
			} else {
				existing.plugin.remove = removeCallback;
				existing.plugin.setEnabled = setEnabled;
				return existing.plugin;
			}
		}

		const store = new DisposableStore();
		const policyEnablement = runtimeEnablement
			? derived(reader => runtimeEnablement.read(reader).managedDesiredEnabled)
			: observableValue<boolean | undefined>('policyEnablement', undefined);
		const policyBlocked = derived(reader => policyEnablement.read(reader) === false);
		const teamProvided = runtimeEnablement ? derived(reader => runtimeEnablement.read(reader).team === true) : undefined;
		const enablement = runtimeEnablement
			? derived(reader => this._enablementModel instanceof RuntimeAgentPluginCollisionEnablementModel
				? this._enablementModel.readRuntimeEnabled(key, reader)
				: runtimeEnablement.read(reader).enabled ? ContributionEnablementState.EnabledProfile : ContributionEnablementState.DisabledProfile)
			: derived(r => this._enablementModel.readEnabled(key, r));

		// Read the manifest up front so its `name` field can be used in the
		// plugin label (for direct installs that have no marketplace metadata).
		// Component directories are tracked via observers downstream and
		// re-read whenever the manifest changes on disk.
		const initialManifest = await readPluginManifest(uri, format, this._fileService);
		const manifest = observableValue<IPluginManifest | undefined>('agentPluginManifest', initialManifest);
		const contentVersion = watchPluginContents ? observableValue<number>('agentPluginContentVersion', 0) : undefined;
		const bumpContentVersion = () => contentVersion?.set(contentVersion.get() + 1, undefined);
		const pluginFileChanges = watchPluginContents ? store.add(new Emitter<FileChangesEvent>()) : undefined;
		const pluginVersion = derived(reader => {
			const manifestVersion = manifest.read(reader)?.version;
			if (typeof manifestVersion === 'string' && manifestVersion.trim()) {
				return manifestVersion.trim();
			}
			return fromMarketplace?.version || undefined;
		}).recomputeInitiallyAndOnChange(store);

		const observeComponent = <T>(
			prop: PluginComponent,
			doRead: (uris: readonly URI[]) => Promise<readonly T[]>,
			tryReadEmbedded?: (section: unknown) => Promise<T[] | undefined>,
			defaultPath: string = prop,
		): IObservable<readonly T[]> => {
			const secondObs = derivedOpts({ equalsFn: equals }, reader => getPluginManifestComponent(format, prop, manifest.read(reader)));

			const wrapped = derived(reader => {
				if (format.requiresManifest && !manifest.read(reader)) {
					return { kind: 'dirs', dirs: [] } as const;
				}
				const section = secondObs.read(reader);
				if (tryReadEmbedded) {
					if (section && typeof section === 'object' && !Array.isArray(section) && !(hasKey(section, { paths: true }))) {
						return { kind: 'const', data: new ObservablePromise(tryReadEmbedded(section)) } as const;
					}
				}

				const dirs = resolvePluginComponentDirs(uri, format, prop, defaultPath, section, repositoryUri);
				if (watchPluginContents) {
					const onComponentChange = () => {
						bumpContentVersion();
						changeTrigger.trigger(undefined);
					};
					const insideDirs: URI[] = [];
					for (const d of dirs) {
						// Keep a correlated non-recursive watcher on every component path so edits
						// still refresh discovery and `contentVersion` when an opened workspace excludes
						// the path via `files.watcherExclude`, or when the path is a file or symlink.
						const directWatcher = reader.store.add(this._fileService.createWatcher(d, { recursive: false, excludes: [] }));
						reader.store.add(directWatcher.onDidChange(change => {
							if (isRelevantPluginChange(d, change)) {
								onComponentChange();
							}
						}));

						if (extUriBiasedIgnorePathCase.isEqualOrParent(d, uri)) {
							insideDirs.push(d);
							reader.store.add(this._watchSymlinkedComponentDir(uri, d, pluginFileChanges!.event, directWatcher.onDidChange, onComponentChange));
						} else {
							reader.store.add(this._watchExternalComponentDir(d, directWatcher.onDidChange, onComponentChange));
						}

						if (prop === 'skills') {
							reader.store.add(this._watchWorkspaceSkillSubdirs(d, directWatcher.onDidChange, onComponentChange));
						}
					}
					if (insideDirs.length > 0) {
						reader.store.add(pluginFileChanges!.event(change => {
							if (insideDirs.some(dir => isRelevantPluginChange(dir, change))) {
								changeTrigger.trigger(undefined);
							}
						}));
					}
				}

				return { kind: 'dirs', dirs: dirs } as const;
			});

			const changeTrigger = observableSignal('fileChange');

			const promised = derived(reader => {
				const w = wrapped.read(reader);
				if (w.kind === 'const') {
					return w.data.promiseResult;
				} else {
					changeTrigger.read(reader); // re-run when a relevant file change occurs
					const promise = new ObservablePromise(doRead(w.dirs));
					return promise.promiseResult;
				}
			});

			const result = promised.map((w, r) => w.read(r)?.data ?? Iterable.empty());

			return result.recomputeInitiallyAndOnChange(store);
		};

		const manifestUri = joinPath(uri, format.manifestPath);
		const targetOs = await this._pathService.getOperatingSystem(uri);
		const commands = observeComponent('commands', d => readMarkdownComponents(d, this._fileService));
		const skills = observeComponent('skills', d => readPluginSkills(uri, d, format, this._fileService));
		const agents = observeComponent('agents', d => readMarkdownComponents(d, this._fileService));
		const instructions = observeComponent('rules', d => this._readRules(d));
		const automations = observeComponent('automations', d => this._readAutomations(d));
		const hooks = observeComponent(
			'hooks',
			paths => this._readHooksFromPaths(uri, paths, format, targetOs),
			async section => {
				const userHome = await this._pathService.userHome();
				const workspaceRoot = resolveWorkspaceRoot(uri, this._workspaceContextService);
				return toAgentPluginHooks(format.parseHooks(manifestUri, section, uri, workspaceRoot, userHome, targetOs));
			},
			format.hookConfigPath,
		);

		const mcpServerDefinitions = observeComponent(
			'mcpServers',
			paths => readPluginMcpServers(uri, paths, format, this._fileService, targetOs),
			async section => parseMcpServerDefinitionMap(manifestUri, { mcpServers: section }, uri, format, targetOs),
			'.mcp.json',
		);

		// Re-read the manifest whenever it changes on disk. The initial value
		// was already populated above before constructing the observable.
		const readManifest = async () => {
			try {
				const stat = await this._fileService.resolve(uri);
				if (!stat.isDirectory) {
					await this._refreshPlugins();
					return;
				}
				const latestFormat = await detectPluginFormat(uri, this._fileService);
				if (latestFormat.format !== format.format || latestFormat.manifestPath !== format.manifestPath) {
					await this._refreshPlugins();
					return;
				}
				manifest.set(await readPluginManifest(uri, format, this._fileService), undefined);
			} catch (error) {
				if (toFileOperationResult(error) === FileOperationResult.FILE_NOT_FOUND) {
					await this._refreshPlugins();
					return;
				}
				manifest.set(undefined, undefined);
				this._logService.warn(`[AgentPluginDiscovery] Rejected updated plugin '${uri.toString()}': ${error instanceof Error ? error.message : String(error)}`);
			}
		};

		const agentManifestUri = joinPath(uri, 'plugin.json');
		if (watchPluginContents) {
			store.add(this._watchDirectoryRecursively(uri, change => {
				bumpContentVersion();
				if (change.affects(agentManifestUri) || (!isEqual(manifestUri, agentManifestUri) && change.affects(manifestUri))) {
					void readManifest();
				}
				pluginFileChanges!.fire(change);
			}));

			// Retain correlated non-recursive manifest watchers so manifest edits still fire
			// when an opened workspace excludes them via `files.watcherExclude` or symlinks.
			const rootManifestWatcher = store.add(this._fileService.createWatcher(uri, { recursive: false, excludes: [] }));
			store.add(rootManifestWatcher.onDidChange(change => {
				if (change.affects(agentManifestUri)) {
					bumpContentVersion();
					void readManifest();
				}
			}));
			if (!isEqual(manifestUri, agentManifestUri)) {
				const manifestWatcher = store.add(this._fileService.createWatcher(manifestUri, { recursive: false, excludes: [] }));
				store.add(manifestWatcher.onDidChange(() => {
					bumpContentVersion();
					void readManifest();
				}));
			}
		}
		store.add(this._fileService.onDidRunOperation(event => {
			if (isEqual(event.resource, agentManifestUri)) {
				void readManifest();
			}
		}));

		const manifestName = typeof initialManifest?.name === 'string' && initialManifest.name.trim()
			? initialManifest.name.trim()
			: undefined;

		const plugin: PluginEntry = {
			uri,
			discovery: this._discoveryKind,
			format: format.format,
			label: fromMarketplace?.name ?? manifestName ?? basename(uri),
			version: pluginVersion,
			contentVersion,
			enablement,
			policyEnablement,
			policyBlocked,
			teamProvided,
			runtimeEnablement,
			remove: removeCallback,
			setEnabled,
			hooks,
			commands,
			skills,
			agents,
			instructions,
			mcpServerDefinitions,
			automations,
			fromMarketplace,
			copilotCliInstallation,
		};

		if (this._isCurrentRefresh(version)) {
			this._pluginEntries.set(key, { store, plugin, format, contentRevision, enablementModel: this._enablementModel });
		} else {
			store.dispose();
		}

		return plugin;
	}

	/**
	 * Watches a plugin directory recursively while avoiding duplicate uncorrelated
	 * watch requests on opened workspace folders (`ParcelWatcher` intersects
	 * `excludes` across same-root uncorrelated requests, which would drop
	 * `files.watcherExclude`).
	 */
	private _watchDirectoryRecursively(dir: URI, onChange: (event: FileChangesEvent) => void): IDisposable {
		const store = new DisposableStore();
		const watchDisposable = store.add(new MutableDisposable<IDisposable>());
		const syncWatch = () => {
			const isWorkspaceFolder = this._workspaceContextService.getWorkspace().folders
				.some(folder => extUriBiasedIgnorePathCase.isEqual(folder.uri, dir));
			if (isWorkspaceFolder) {
				watchDisposable.clear();
			} else if (!watchDisposable.value) {
				watchDisposable.value = this._fileService.watch(dir, { recursive: true, excludes: [...PLUGIN_WATCH_EXCLUDES] });
			}
		};
		syncWatch();
		store.add(this._workspaceContextService.onDidChangeWorkspaceFolders(() => syncWatch()));
		store.add(this._fileService.onDidFilesChange(change => {
			if (isRelevantPluginChange(dir, change)) {
				onChange(change);
			}
		}));
		return store;
	}

	/**
	 * Watches component paths reached through a directory symlink (either the
	 * component directory itself or a symlinked ancestor under `pluginRoot`),
	 * since `ParcelWatcher` does not follow nested directory symlinks.
	 */
	private _watchSymlinkedComponentDir(
		pluginRoot: URI,
		componentPath: URI,
		pluginRootChanges: Event<FileChangesEvent>,
		directChanges: Event<FileChangesEvent>,
		onChange: () => void,
	): IDisposable {
		const store = new DisposableStore();
		const targetWatch = store.add(new MutableDisposable<IDisposable>());
		let disposed = false;
		let currentTargetKey: string | undefined;
		let refreshSeq = 0;
		store.add(toDisposable(() => { disposed = true; }));

		const clearTargetWatch = () => {
			targetWatch.clear();
			currentTargetKey = undefined;
		};

		const refresh = async () => {
			const seq = ++refreshSeq;
			const realRoot = await resolveNormalizedRealpath(this._fileService, pluginRoot);
			if (disposed || seq !== refreshSeq || !realRoot) {
				if (!disposed && seq === refreshSeq) {
					clearTargetWatch();
				}
				return;
			}

			// Walk up from `componentPath` toward `pluginRoot` to find the nearest existing
			// path so a symlinked ancestor (e.g. `com.github.copilot -> /ext/copilot`) is
			// detected even before its `agents/` child directory exists.
			let candidate = componentPath;
			let realCandidate: URI | undefined;
			while (extUriBiasedIgnorePathCase.isEqualOrParent(candidate, pluginRoot) && !extUriBiasedIgnorePathCase.isEqual(candidate, pluginRoot)) {
				realCandidate = await resolveNormalizedRealpath(this._fileService, candidate);
				if (disposed || seq !== refreshSeq) {
					return;
				}
				if (realCandidate) {
					break;
				}
				const parent = dirname(candidate);
				if (extUriBiasedIgnorePathCase.isEqual(parent, candidate)) {
					break;
				}
				candidate = parent;
			}

			if (!realCandidate) {
				clearTargetWatch();
				return;
			}

			const relToCandidate = extUriBiasedIgnorePathCase.relativePath(pluginRoot, candidate);
			const expectedReal = relToCandidate ? joinPath(realRoot, ...relToCandidate.split('/')) : realRoot;
			if (extUriBiasedIgnorePathCase.isEqual(realCandidate, expectedReal)) {
				clearTargetWatch();
				return;
			}

			const tailRel = extUriBiasedIgnorePathCase.relativePath(candidate, componentPath);
			const realTarget = tailRel ? joinPath(realCandidate, ...tailRel.split('/')) : realCandidate;

			if (extUriBiasedIgnorePathCase.isEqualOrParent(realTarget, realRoot)) {
				// Internal symlink pointing elsewhere inside the same plugin root: map back to
				// `pluginRoot`-space and observe changes already reported by the root watcher.
				const inPluginRel = extUriBiasedIgnorePathCase.relativePath(realRoot, realTarget);
				const inPluginTarget = inPluginRel ? joinPath(pluginRoot, ...inPluginRel.split('/')) : pluginRoot;
				const key = `internal:${extUriBiasedIgnorePathCase.getComparisonKey(inPluginTarget)}`;
				if (key === currentTargetKey) {
					return;
				}
				currentTargetKey = key;
				targetWatch.value = pluginRootChanges(change => {
					if (isRelevantPluginChange(inPluginTarget, change)) {
						onChange();
					}
				});
				return;
			}

			let isDirectory = false;
			try {
				isDirectory = (await this._fileService.stat(realCandidate)).isDirectory;
			} catch {
				// File/target disappeared between realpath and stat; re-checked on next change.
			}
			if (disposed || seq !== refreshSeq) {
				return;
			}
			if (!isDirectory) {
				// Regular files are already watched by the caller's correlated non-recursive watcher.
				clearTargetWatch();
				return;
			}

			const key = `external:${extUriBiasedIgnorePathCase.getComparisonKey(realCandidate)}|${extUriBiasedIgnorePathCase.getComparisonKey(realTarget)}`;
			if (key === currentTargetKey) {
				return;
			}
			currentTargetKey = key;
			targetWatch.value = this._watchDirectoryRecursively(realCandidate, change => {
				if (isRelevantPluginChange(realTarget, change)) {
					onChange();
					if (!extUriBiasedIgnorePathCase.isEqual(realCandidate, realTarget) && (change.gotAdded() || change.gotDeleted())) {
						void refresh();
					}
				}
			});
		};

		store.add(directChanges(() => void refresh()));
		store.add(pluginRootChanges(change => {
			if (!change.gotAdded() && !change.gotDeleted()) {
				return;
			}
			let cursor = componentPath;
			while (extUriBiasedIgnorePathCase.isEqualOrParent(cursor, pluginRoot) && !extUriBiasedIgnorePathCase.isEqual(cursor, pluginRoot)) {
				if (change.affects(cursor)) {
					void refresh();
					return;
				}
				const parent = dirname(cursor);
				if (extUriBiasedIgnorePathCase.isEqual(parent, cursor)) {
					break;
				}
				cursor = parent;
			}
		}));

		void refresh();
		return store;
	}

	/**
	 * Adds recursive watching for a component directory resolved outside the plugin
	 * root (for example via `repositoryUri`). Files and non-existent paths are already
	 * covered by the caller's correlated non-recursive watcher.
	 */
	private _watchExternalComponentDir(path: URI, directChanges: Event<FileChangesEvent>, onChange: () => void): IDisposable {
		const store = new DisposableStore();
		const recursiveWatch = store.add(new MutableDisposable<IDisposable>());
		let disposed = false;
		let resolveSeq = 0;
		store.add(toDisposable(() => { disposed = true; }));

		const sync = async () => {
			const seq = ++resolveSeq;
			try {
				const stat = await this._fileService.stat(path);
				if (disposed || seq !== resolveSeq) {
					return;
				}
				if (stat.isDirectory) {
					if (!recursiveWatch.value) {
						recursiveWatch.value = this._watchDirectoryRecursively(path, () => onChange());
					}
				} else {
					recursiveWatch.clear();
				}
			} catch {
				if (!disposed && seq === resolveSeq) {
					recursiveWatch.clear();
				}
			}
		};

		store.add(directChanges(() => void sync()));
		void sync();
		return store;
	}

	/**
	 * When a plugin's `skills` directory sits inside an opened workspace folder,
	 * `WorkspaceWatcher`'s `files.watcherExclude` can hide nested `skills/<name>/SKILL.md`
	 * edits. Watch immediate subdirectories with correlated non-recursive watchers so
	 * workspace exclusions remain intact while skill edits still trigger refreshes.
	 */
	private _watchWorkspaceSkillSubdirs(skillsDir: URI, directChanges: Event<FileChangesEvent>, onChange: () => void): IDisposable {
		const store = new DisposableStore();
		const subdirWatchers = store.add(new DisposableMap<string, IDisposable>());
		let disposed = false;
		let syncSeq = 0;
		store.add(toDisposable(() => { disposed = true; }));

		const sync = async () => {
			const seq = ++syncSeq;
			const inWorkspace = this._workspaceContextService.getWorkspace().folders
				.some(folder => extUriBiasedIgnorePathCase.isEqualOrParent(skillsDir, folder.uri));
			if (!inWorkspace) {
				subdirWatchers.clearAndDisposeAll();
				return;
			}

			const nextDirs = new Map<string, URI>();
			try {
				const stat = await this._fileService.resolve(skillsDir);
				if (disposed || seq !== syncSeq) {
					return;
				}
				for (const child of stat.children ?? []) {
					if (child.isDirectory && !IGNORED_PLUGIN_DIR_NAMES.has(child.name.toLowerCase())) {
						nextDirs.set(extUriBiasedIgnorePathCase.getComparisonKey(child.resource), child.resource);
					}
				}
			} catch {
				if (disposed || seq !== syncSeq) {
					return;
				}
			}

			for (const existingKey of Array.from(subdirWatchers.keys())) {
				if (!nextDirs.has(existingKey)) {
					subdirWatchers.deleteAndDispose(existingKey);
				}
			}
			for (const [key, childDir] of nextDirs) {
				if (!subdirWatchers.has(key)) {
					const childStore = new DisposableStore();
					const watcher = childStore.add(this._fileService.createWatcher(childDir, { recursive: false, excludes: [] }));
					childStore.add(watcher.onDidChange(change => {
						if (isRelevantPluginChange(childDir, change)) {
							onChange();
						}
					}));
					subdirWatchers.set(key, childStore);
				}
			}
		};

		store.add(this._workspaceContextService.onDidChangeWorkspaceFolders(() => void sync()));
		store.add(directChanges(() => void sync()));
		void sync();
		return store;
	}

	private async _readAutomations(dirs: readonly URI[]): Promise<readonly IAgentPluginAutomation[]> {
		const resources = await readMarkdownComponents(dirs, this._fileService);
		const automations: IAgentPluginAutomation[] = [];
		const ids = new Set<string>();
		for (const resource of resources) {
			if (!resource.uri.path.toLowerCase().endsWith(AUTOMATION_BLUEPRINT_FILE_SUFFIX)) {
				continue;
			}
			try {
				const content = await this._fileService.readFile(resource.uri);
				const blueprint = parseAutomationBlueprint(content.value.toString());
				if (ids.has(blueprint.id)) {
					this._logService.warn(`[AgentPluginDiscovery] Ignored duplicate Automation blueprint id '${blueprint.id}' in '${resource.uri.toString()}'.`);
					continue;
				}
				ids.add(blueprint.id);
				automations.push({ uri: resource.uri, blueprint });
			} catch (error) {
				this._logService.warn(`[AgentPluginDiscovery] Failed to read Automation blueprint '${resource.uri.toString()}': ${error instanceof Error ? error.message : String(error)}`);
			}
		}
		automations.sort((a, b) => a.blueprint.name.localeCompare(b.blueprint.name));
		return automations;
	}

	/**
	 * Reads hook definitions from a list of resolved paths (JSON files).
	 * Each path is tried in order; the first one that contains valid hook
	 * JSON is used.
	 */
	private async _readHooksFromPaths(pluginUri: URI, paths: readonly URI[], format: IPluginFormatConfig, targetOs: OperatingSystem | undefined): Promise<readonly IAgentPluginHook[]> {
		const userHome = await this._pathService.userHome();
		const workspaceRoot = resolveWorkspaceRoot(pluginUri, this._workspaceContextService);
		for (const hookPath of paths) {
			const json = await this._readJsonFile(hookPath);
			if (json) {
				try {
					return toAgentPluginHooks(format.parseHooks(hookPath, json, pluginUri, workspaceRoot, userHome, targetOs));
				} catch (e) {
					this._logService.info(`[AgentPluginDiscovery] Failed to parse hooks from ${hookPath.toString()}:`, e);
				}
			}
		}
		return [];
	}

	private async _readJsonFile(uri: URI): Promise<unknown | undefined> {
		try {
			const fileContents = await this._fileService.readFile(uri);
			return parseJSONC(fileContents.value.toString());
		} catch {
			return undefined;
		}
	}

	/**
	 * Scans directories for rule/instruction files (`.mdc`, `.md`,
	 * `.instructions.md`), returning `{ uri, name }` entries where name is
	 * derived from the filename minus the matched suffix.
	 */
	private async _readRules(dirs: readonly URI[]): Promise<readonly IAgentPluginInstruction[]> {
		const seen = new Set<string>();
		const items: IAgentPluginInstruction[] = [];

		const matchSuffix = (filename: string): string | undefined => {
			const lower = filename.toLowerCase();
			return RULE_FILE_SUFFIXES.find(s => lower.endsWith(s));
		};

		const addItem = (name: string, uri: URI) => {
			if (!seen.has(name)) {
				seen.add(name);
				items.push({ uri, name });
			}
		};

		for (const dir of dirs) {
			let stat;
			try {
				stat = await this._fileService.resolve(dir);
			} catch {
				continue;
			}

			if (stat.isFile) {
				const suffix = matchSuffix(basename(dir));
				if (suffix) {
					addItem(basename(dir).slice(0, -suffix.length), dir);
				}
				continue;
			}

			if (!stat.isDirectory || !stat.children) {
				continue;
			}

			for (const child of stat.children) {
				if (!child.isFile) {
					continue;
				}
				const suffix = matchSuffix(child.name);
				if (suffix) {
					addItem(child.name.slice(0, -suffix.length), child.resource);
				}
			}
		}

		items.sort((a, b) => a.name.localeCompare(b.name));
		return items;
	}

	private _disposePluginEntriesExcept(keep: Set<string>): void {
		for (const [key, entry] of this._pluginEntries) {
			if (!keep.has(key)) {
				entry.store.dispose();
				this._pluginEntries.delete(key);
			}
		}
	}

	public override dispose(): void {
		this._disposePluginEntriesExcept(new Set<string>());
		super.dispose();
	}
}

export class ConfiguredAgentPluginDiscovery extends AbstractAgentPluginDiscovery {

	protected readonly _discoveryKind = 'configured';

	private readonly _pluginLocationsConfig: IObservable<Record<string, boolean>>;

	constructor(
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IFileService fileService: IFileService,
		@IPluginMarketplaceService private readonly _pluginMarketplaceService: IPluginMarketplaceService,
		@IWorkspaceContextService workspaceContextService: IWorkspaceContextService,
		@IPathService pathService: IPathService,
		@ILogService logService: ILogService,
	) {
		super(fileService, pathService, logService, workspaceContextService);
		this._pluginLocationsConfig = observableConfigValue<Record<string, boolean>>(ChatConfiguration.PluginLocations, {}, _configurationService);
	}

	public override start(enablementModel: IEnablementModel): void {
		this._enablementModel = enablementModel;
		const scheduler = this._register(new RunOnceScheduler(() => this._refreshPlugins(), 0));
		this._register(autorun(reader => {
			this._pluginLocationsConfig.read(reader);
			scheduler.schedule();
		}));
		scheduler.schedule();
	}

	protected override async _discoverPluginSources(): Promise<readonly IPluginSource[]> {
		const sources: IPluginSource[] = [];
		const userHome = await this._pathService.userHome();
		const copilotCliRoot = joinPath(userHome, COPILOT_CLI_INSTALLED_PLUGINS_DIR);

		// User-configured filesystem paths in `chat.pluginLocations` — removable
		// by re-writing the user setting. Filesystem-only; an entry that happens
		// to look like `name@marketplace` is treated as a relative path, not an ID.
		for (const [key, enabled] of Object.entries(this._pluginLocationsConfig.get())) {
			const trimmed = key.trim();
			if (!trimmed || enabled === false) {
				continue;
			}
			for (const resource of await this._resolvePluginPath(trimmed, userHome)) {
				if (isEqualOrParent(resource, copilotCliRoot)) {
					this._logService.debug(`[ConfiguredAgentPluginDiscovery] Skipping redundant Copilot CLI cache path: ${resource.toString()}`);
					continue;
				}
				await this._addPluginSource(sources, resource, 'plugin path', () => this._removePluginPath(key));
			}
		}

		return sources;
	}

	private async _addPluginSource(sources: IPluginSource[], resource: URI, label: string, remove?: () => Promise<boolean>): Promise<void> {
		let stat;
		try {
			stat = await this._fileService.resolve(resource);
		} catch {
			this._logService.debug(`[ConfiguredAgentPluginDiscovery] Could not resolve ${label}: ${resource.toString()}`);
			return;
		}

		if (!stat.isDirectory) {
			this._logService.debug(`[ConfiguredAgentPluginDiscovery] ${label} is not a directory: ${resource.toString()}`);
			return;
		}

		sources.push({
			uri: stat.resource,
			fromMarketplace: this._pluginMarketplaceService.getMarketplacePluginMetadata(stat.resource),
			remove,
		});
	}

	/**
	 * Resolves a user-configured plugin path to one or more resource URIs.
	 * Supports absolute paths, tilde paths (expanded to user home), and
	 * workspace-relative paths.
	 */
	private async _resolvePluginPath(path: string, userHome: URI): Promise<URI[]> {
		const targetPath = await this._pathService.path;

		if (/^~($|\/|\\)/.test(path)) {
			const uri = await this._pathService.fileURI(untildify(path, userHome.path));
			return [this._toTargetResource(uri, userHome)];
		}

		if (targetPath.isAbsolute(path)) {
			const uri = await this._pathService.fileURI(path);
			return [this._toTargetResource(uri, userHome)];
		}

		const relativePath = targetPath.sep === '\\' ? path.replace(/\\/g, '/') : path;
		return this._workspaceContextService.getWorkspace().folders.map(
			folder => joinPath(folder.uri, relativePath)
		);
	}

	private _toTargetResource(uri: URI, userHome: URI): URI {
		return toTargetResource(uri, userHome);
	}

	/**
	 * Removes a plugin path from `chat.pluginLocations` in the most specific
	 * config target where the key is defined.
	 */
	private async _removePluginPath(configKey: string): Promise<boolean> {
		const inspected = this._configurationService.inspect<Record<string, boolean>>(ChatConfiguration.PluginLocations);

		const targets = [
			ConfigurationTarget.WORKSPACE_FOLDER,
			ConfigurationTarget.WORKSPACE,
			ConfigurationTarget.USER_LOCAL,
			ConfigurationTarget.USER_REMOTE,
			ConfigurationTarget.USER,
			ConfigurationTarget.APPLICATION,
		];

		for (const target of targets) {
			const mapping = getConfigValueInTarget(inspected, target);
			if (mapping && Object.prototype.hasOwnProperty.call(mapping, configKey)) {
				const updated = { ...mapping };
				delete updated[configKey];
				await this._configurationService.updateValue(
					ChatConfiguration.PluginLocations,
					updated,
					target,
				);
				return true;
			}
		}
		return false;
	}
}

export class MarketplaceAgentPluginDiscovery extends AbstractAgentPluginDiscovery {

	protected readonly _discoveryKind = 'marketplace';

	constructor(
		@IPluginMarketplaceService private readonly _pluginMarketplaceService: IPluginMarketplaceService,
		@IPluginInstallService private readonly _pluginInstallService: IPluginInstallService,
		@IAgentPluginRepositoryService private readonly _pluginRepositoryService: IAgentPluginRepositoryService,
		@IFileService fileService: IFileService,
		@IPathService pathService: IPathService,
		@ILogService logService: ILogService,
		@IWorkspaceContextService workspaceContextService: IWorkspaceContextService,
	) {
		super(fileService, pathService, logService, workspaceContextService);
	}

	public override start(enablementModel: IEnablementModel): void {
		this._enablementModel = enablementModel;
		const scheduler = this._register(new RunOnceScheduler(() => this._refreshPlugins(), 0));
		this._register(autorun(reader => {
			const installed = this._pluginMarketplaceService.installedPlugins.read(reader);
			const watchedParents: URI[] = [];
			for (const entry of installed) {
				const parent = dirname(entry.pluginUri);
				if (watchedParents.some(candidate => isEqual(candidate, parent))) {
					continue;
				}
				watchedParents.push(parent);
				const watcher = reader.store.add(this._fileService.createWatcher(parent, { recursive: false, excludes: [] }));
				reader.store.add(watcher.onDidChange(change => {
					if (installed.some(candidate => isEqual(dirname(candidate.pluginUri), parent) && change.affects(candidate.pluginUri))) {
						scheduler.schedule();
					}
				}));
			}
			scheduler.schedule();
		}));
		scheduler.schedule();
	}

	protected override async _discoverPluginSources(): Promise<readonly IPluginSource[]> {
		const installed = this._pluginMarketplaceService.installedPlugins.get();
		const sources: IPluginSource[] = [];

		for (const entry of installed) {
			let stat;
			try {
				stat = await this._fileService.resolve(entry.pluginUri);
			} catch {
				this._logService.debug(`[MarketplaceAgentPluginDiscovery] Could not resolve installed plugin: ${entry.pluginUri.toString()}`);
				continue;
			}

			if (!stat.isDirectory) {
				this._logService.debug(`[MarketplaceAgentPluginDiscovery] Installed plugin path is not a directory: ${entry.pluginUri.toString()}`);
				continue;
			}

			const repositoryUri = this._pluginRepositoryService.getRepositoryUri(entry.plugin.marketplaceReference, entry.plugin.marketplaceType);

			sources.push({
				uri: stat.resource,
				fromMarketplace: entry.plugin,
				repositoryUri,
				remove: async () => {
					this._enablementModel.remove(stat.resource.toString());
					return this._pluginInstallService.uninstallPlugin(entry.pluginUri);
				},
			});
		}

		return sources;
	}
}

// ---------------------------------------------------------------------------
// Copilot CLI plugin discovery
// ---------------------------------------------------------------------------

const COPILOT_CLI_INSTALLED_PLUGINS_DIR = '.copilot/installed-plugins';

function toTargetResource(uri: URI, userHome: URI): URI {
	if (userHome.scheme === Schemas.file) {
		return uri;
	}
	const path = uri.authority ? `//${uri.authority}${uri.path}` : uri.path;
	return userHome.with({ path: path.startsWith('/') ? path : `/${path}` });
}

/**
 * Discovers installed plugins from the Copilot runtime's authoritative inventory.
 */
export class CopilotCliAgentPluginDiscovery extends AbstractAgentPluginDiscovery {
	protected readonly _discoveryKind = 'harness';
	private readonly _runtimePlugins = observableValue<readonly IAgentPluginInstallation[]>(this, []);
	private _runtimeInventoryVersion = 0;
	private _runtimeInventoryRetryCount = 0;
	private readonly _runtimeInventoryRetryScheduler = this._register(new RunOnceScheduler(() => this._refreshPlugins(), 1000));

	constructor(
		@IFileService fileService: IFileService,
		@IPathService pathService: IPathService,
		@ILogService logService: ILogService,
		@IWorkspaceContextService workspaceContextService: IWorkspaceContextService,
		@IAgentHostService private readonly _agentHostService: IAgentHostService,
	) {
		super(fileService, pathService, logService, workspaceContextService);
	}

	public override start(enablementModel: IEnablementModel): void {
		this._enablementModel = enablementModel;
		const scheduler = this._register(new RunOnceScheduler(() => this._refreshPlugins(), 200));
		this._register(this._agentHostService.onAgentHostStart(() => scheduler.schedule()));
		this._register(this._agentHostService.onDidAction(event => {
			if (event.action.type === ActionType.SessionCustomizationsChanged) {
				scheduler.schedule();
			}
		}));
		scheduler.schedule(0);
	}

	protected override async _discoverPluginSources(): Promise<readonly IPluginSource[]> {
		const version = ++this._runtimeInventoryVersion;
		const isCurrent = () => version === this._runtimeInventoryVersion && !this._store.isDisposed;
		const sources: IPluginSource[] = [];
		let inventory: readonly IAgentPluginInstallation[];
		try {
			if (!this._agentHostService.listPluginInstallations) {
				throw new Error(localize('pluginRuntimeInventoryUnavailable', "Runtime plugin inventory is unavailable."));
			}
			inventory = await this._agentHostService.listPluginInstallations(COPILOT_CLI_AGENT_PROVIDER_ID);
		} catch (error) {
			if (isCurrent()) {
				this._logService.warn('[CopilotCliAgentPluginDiscovery] Failed to read runtime plugin inventory', error);
				this._runtimePlugins.set([], undefined);
				if (this._runtimeInventoryRetryCount < 3) {
					const delay = 1000 * 2 ** this._runtimeInventoryRetryCount++;
					this._logService.debug(`[CopilotCliAgentPluginDiscovery] Retrying runtime plugin inventory in ${delay}ms (attempt ${this._runtimeInventoryRetryCount}/3).`);
					this._runtimeInventoryRetryScheduler.schedule(delay);
				} else {
					this._logService.warn('[CopilotCliAgentPluginDiscovery] Runtime plugin inventory retry limit reached.');
				}
			}
			return sources;
		}
		if (!isCurrent()) {
			return sources;
		}
		this._runtimeInventoryRetryScheduler.cancel();
		this._runtimeInventoryRetryCount = 0;
		this._runtimePlugins.set(inventory, undefined);
		for (const runtime of [...inventory].sort((a, b) => (a.resource?.toString() ?? '').localeCompare(b.resource?.toString() ?? ''))) {
			if (!runtime.resource) {
				this._logService.warn(`[CopilotCliAgentPluginDiscovery] Installed content is unavailable for plugin '${runtime.name}'.`);
				continue;
			}
			if (runtime.enabled === undefined) {
				this._logService.warn(`[CopilotCliAgentPluginDiscovery] Runtime enablement is unavailable for plugin '${runtime.name}'.`);
				continue;
			}
			try {
				const stat = await this._fileService.resolve(runtime.resource, { resolveMetadata: true });
				if (!stat.isDirectory) {
					continue;
				}
				const canUninstall = !!runtime.marketplace || !!runtime.directSourceId;
				sources.push({
					uri: stat.resource,
					fromMarketplace: undefined,
					copilotCliInstallation: {
						name: runtime.name,
						marketplace: runtime.marketplace,
						directSourceId: runtime.directSourceId,
					},
					runtimeEnablement: derived(reader => this._runtimePlugins.read(reader).find(plugin => plugin.name === runtime.name
						&& plugin.marketplace === runtime.marketplace && plugin.directSourceId === runtime.directSourceId) ?? runtime),
					watchPluginContents: false,
					contentRevision: JSON.stringify([runtime.name, runtime.marketplace, runtime.directSourceId, runtime.version, stat.etag, stat.ctime, runtime.contentRevision]),
					setEnabled: canUninstall ? async enabled => {
						if (!this._agentHostService.setPluginEnabled) {
							throw new Error(localize('pluginRuntimeEnablementUnavailable', "Runtime plugin enablement is unavailable."));
						}
						const target = runtime.directSourceId ?? `${runtime.name}@${runtime.marketplace}`;
						await this._agentHostService.setPluginEnabled(COPILOT_CLI_AGENT_PROVIDER_ID, target, enabled, 'global');
						await this._refreshPlugins();
					} : undefined,
					remove: this._agentHostService.uninstallPlugin && canUninstall ? async () => {
						await this._agentHostService.uninstallPlugin!(COPILOT_CLI_AGENT_PROVIDER_ID, {
							name: runtime.name,
							marketplace: runtime.marketplace,
							...(runtime.directSourceId ? { directSourceId: runtime.directSourceId } : {}),
						});
						this._enablementModel.remove(stat.resource.toString());
						return true;
					} : undefined,
				});
			} catch (error) {
				this._logService.warn(`[CopilotCliAgentPluginDiscovery] Failed to read plugin '${runtime.resource.toString()}'`, error);
				continue;
			}
		}
		return sources;
	}
}

// ---------------------------------------------------------------------------
// Extension-contributed plugin discovery
// ---------------------------------------------------------------------------

interface IRawChatPluginContribution {
	readonly path: string;
	readonly when?: string;
}

const epPlugins = extensionsRegistry.ExtensionsRegistry.registerExtensionPoint<IRawChatPluginContribution[]>({
	extensionPoint: 'chatPlugins',
	jsonSchema: {
		description: localize('chatPlugins.schema.description', 'Contributes agent plugins for chat.'),
		type: 'array',
		items: {
			additionalProperties: false,
			type: 'object',
			defaultSnippets: [{
				body: {
					path: './relative/path/to/plugin/',
				}
			}],
			required: ['path'],
			properties: {
				path: {
					description: localize('chatPlugins.property.path', 'Path to the agent plugin root directory relative to the extension root.'),
					type: 'string'
				},
				when: {
					description: localize('chatPlugins.property.when', '(Optional) A condition which must be true to enable this plugin.'),
					type: 'string'
				}
			}
		}
	}
});

export class ExtensionAgentPluginDiscovery extends AbstractAgentPluginDiscovery {

	protected readonly _discoveryKind = 'extension';

	private readonly _extensionPlugins = new Map<string, { uri: URI; when: ContextKeyExpression | undefined; extensionId: string }>();
	private readonly _whenKeys = new Set<string>();

	constructor(
		@ICommandService private readonly _commandService: ICommandService,
		@IContextKeyService private readonly _contextKeyService: IContextKeyService,
		@IDialogService private readonly _dialogService: IDialogService,
		@IFileService fileService: IFileService,
		@IPathService pathService: IPathService,
		@ILogService logService: ILogService,
		@IWorkspaceContextService workspaceContextService: IWorkspaceContextService,
	) {
		super(fileService, pathService, logService, workspaceContextService);
	}

	public override start(enablementModel: IEnablementModel): void {
		this._enablementModel = enablementModel;
		const scheduler = this._register(new RunOnceScheduler(() => this._refreshPlugins(), 0));
		this._register(this._contextKeyService.onDidChangeContext(e => {
			if (e.affectsSome(this._whenKeys)) {
				scheduler.schedule();
			}
		}));
		epPlugins.setHandler((_extensions, delta) => {
			for (const ext of delta.added) {
				for (const raw of ext.value) {
					if (!raw.path) {
						ext.collector.error(localize('extension.plugin.missing.path', "Extension '{0}' cannot register a chatPlugins entry without a path.", ext.description.identifier.value));
						continue;
					}
					const pluginUri = joinPath(ext.description.extensionLocation, raw.path);
					if (!isEqualOrParent(pluginUri, ext.description.extensionLocation)) {
						ext.collector.error(localize('extension.plugin.invalid.path', "Extension '{0}' chatPlugins entry '{1}' resolves outside the extension.", ext.description.identifier.value, raw.path));
						continue;
					}
					let whenExpr: ContextKeyExpression | undefined;
					if (raw.when) {
						whenExpr = ContextKeyExpr.deserialize(raw.when);
						if (!whenExpr) {
							ext.collector.error(localize('extension.plugin.invalid.when', "Extension '{0}' chatPlugins entry '{1}' has an invalid when clause: '{2}'.", ext.description.identifier.value, raw.path, raw.when));
							continue;
						}
					}
					this._extensionPlugins.set(extensionPluginKey(ext.description.identifier, raw.path), { uri: pluginUri, when: whenExpr, extensionId: ext.description.identifier.value });
				}
			}
			for (const ext of delta.removed) {
				for (const raw of ext.value) {
					this._extensionPlugins.delete(extensionPluginKey(ext.description.identifier, raw.path));
				}
			}
			this._rebuildWhenKeys();
			scheduler.schedule();
		});

		scheduler.schedule();
	}

	private _rebuildWhenKeys(): void {
		this._whenKeys.clear();
		for (const { when } of this._extensionPlugins.values()) {
			if (when) {
				for (const key of when.keys()) {
					this._whenKeys.add(key);
				}
			}
		}
	}

	protected override async _discoverPluginSources(): Promise<readonly IPluginSource[]> {
		const sources: IPluginSource[] = [];
		for (const [, entry] of this._extensionPlugins) {
			if (entry.when && !this._contextKeyService.contextMatchesRules(entry.when)) {
				continue;
			}
			let stat;
			try {
				stat = await this._fileService.resolve(entry.uri);
			} catch {
				this._logService.debug(`[ExtensionAgentPluginDiscovery] Could not resolve extension plugin path: ${entry.uri.toString()}`);
				continue;
			}
			if (!stat.isDirectory) {
				this._logService.debug(`[ExtensionAgentPluginDiscovery] Extension plugin path is not a directory: ${entry.uri.toString()}`);
				continue;
			}
			sources.push({
				uri: stat.resource,
				fromMarketplace: undefined,
				remove: () => this._promptUninstallExtension(entry.extensionId),
			});
		}
		return sources;
	}

	private async _promptUninstallExtension(extensionId: string): Promise<boolean> {
		const { confirmed } = await this._dialogService.confirm({
			message: localize('uninstallExtensionForPlugin', "This plugin is provided by the extension '{0}'. Do you want to uninstall the extension?", extensionId),
		});
		if (confirmed) {
			await this._commandService.executeCommand('workbench.extensions.uninstallExtension', extensionId);
			return true;
		}
		return false;
	}
}

function extensionPluginKey(extensionId: ExtensionIdentifier, path: string): string {
	return `${extensionId.value}/${path}`;
}

class ChatPluginsDataRenderer extends Disposable implements IExtensionFeatureTableRenderer {
	readonly type = 'table' as const;

	shouldRender(manifest: IExtensionManifest): boolean {
		return !!manifest.contributes?.chatPlugins?.length;
	}

	render(manifest: IExtensionManifest): IRenderedData<ITableData> {
		const contributions = manifest.contributes?.chatPlugins ?? [];
		if (!contributions.length) {
			return { data: { headers: [], rows: [] }, dispose: () => { } };
		}

		const headers = [
			localize('chatPluginsPath', "Path"),
			localize('chatPluginsWhen', "When"),
		];

		const rows: IRowData[][] = contributions.map(d => [
			d.path,
			d.when ?? '-',
		]);

		return {
			data: { headers, rows },
			dispose: () => { }
		};
	}
}

Registry.as<IExtensionFeaturesRegistry>(Extensions.ExtensionFeaturesRegistry).registerExtensionFeature({
	id: 'chatPlugins',
	label: localize('chatPlugins', "Chat Plugins"),
	access: {
		canToggle: false
	},
	renderer: new SyncDescriptor(ChatPluginsDataRenderer),
});
