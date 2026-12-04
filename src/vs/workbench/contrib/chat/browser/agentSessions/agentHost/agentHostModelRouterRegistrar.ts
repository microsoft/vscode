/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { RunOnceScheduler } from '../../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { toErrorMessage } from '../../../../../../base/common/errorMessage.js';
import { Event } from '../../../../../../base/common/event.js';
import { StringSHA1 } from '../../../../../../base/common/hash.js';
import { Disposable, DisposableMap, DisposableStore, MutableDisposable, type IDisposable } from '../../../../../../base/common/lifecycle.js';
import { autorun } from '../../../../../../base/common/observable.js';
import { basename, joinPath } from '../../../../../../base/common/resources.js';
import { URI } from '../../../../../../base/common/uri.js';
import type { IAgentConnection } from '../../../../../../platform/agentHost/common/agentService.js';
import { IAgentHostConnectionsService } from '../../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { AgentHostClientConnectionKind } from '../../../../../../platform/agentHost/common/agentHostTelemetry.js';
import { MODEL_ROUTER_FOLDER, MODEL_ROUTER_MAX_FILE_BYTES, MODEL_ROUTER_MODEL_SOURCE_FORMAT, modelRouterLabel, parseModelRouter, userModelRouterFolder, type IModelRouter, type IModelRouterDefinition } from '../../../../../../platform/agentHost/common/modelRouter.js';
import { ModelRouterEnabledSettingId } from '../../../../../../platform/agentHost/common/modelRouterConfig.js';
import { UserModelRouterSource, type IModelRouterFile } from '../../../../../../platform/agentHost/common/modelRouterFiles.js';
import type { ModelSource } from '../../../../../../platform/agentHost/common/state/protocol/state.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { ICopilotHomeService } from '../../../../../../platform/environment/common/copilotHome.js';
import { FileOperationResult, IFileService, toFileOperationResult } from '../../../../../../platform/files/common/files.js';
import { ILogService } from '../../../../../../platform/log/common/log.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../../../platform/storage/common/storage.js';
import { IUriIdentityService } from '../../../../../../platform/uriIdentity/common/uriIdentity.js';
import { IWorkbenchContribution } from '../../../../../common/contributions.js';
import { IChatEntitlementService } from '../../../../../services/chat/common/chatEntitlementService.js';
import { IPathService } from '../../../../../services/path/common/pathService.js';
import { ConnectionModelSourceRegistrar, type IConnectionModelSourceUpdate, type IDesiredModelSource, type IModelSourceFormat } from './agentHostConnectionModelSourceRegistrar.js';

/** Starts the registration ID of a model router that a window registers with agent hosts. */
const MODEL_ROUTER_MODEL_SOURCE_ID_PREFIX = 'vscode.model-router/';

/** How long the folders are left to settle after a change before they are read again. */
const RESCAN_DELAY_MS = 200;

/** How long a removal waits for a registration that was under way when its router was removed. */
const LATE_REMOVAL_MS = 60_000;

/**
 * Keeps each router as a window last read it, so that a window opened while a router's file has errors still
 * registers it. Each file has a key of its own, this prefix and its URI: a window writes only the files it read,
 * and leaves the ones of folders it does not read, as of another Copilot home, for a window that does.
 */
const LAST_READ_STORAGE_KEY_PREFIX = 'chat.agentHost.modelRouters.lastRead.';

/** A router as it is kept for its file: its name, and the file's text. */
interface IStoredModelRouter {
	readonly name: string;
	readonly content: string;
}

function isStoredModelRouter(value: unknown): value is IStoredModelRouter {
	const candidate = value as Partial<IStoredModelRouter> | null;
	return typeof candidate === 'object' && candidate !== null && typeof candidate.name === 'string' && typeof candidate.content === 'string';
}

/** What the file that a router was read from holds, once the folders no longer list the router from it. */
const enum RouterFileState {
	/** The file was removed, or holds a router of another name. */
	Gone,
	/** The file has errors or could not be read. */
	Unreadable,
	/** The file holds the router, which the folders no longer list from it. */
	Same,
}

/** A model router in the user's folders, which this window registers with agent hosts as a model source. */
interface IModelRouterModelSource {
	/**
	 * The router's name, which its registration ID is made of: every window and device of the user registers the
	 * router of this name as the same source, so a chat that selected it keeps it from any of them.
	 */
	readonly name: string;
	readonly displayName: string;
	readonly definition: IModelRouterDefinition;
	/** Identifies {@link definition}, to compare it with a host's copy. */
	readonly definitionKey: string;
}

function toModelRouterModelSource(router: IModelRouter, fileName: string, content: string): IModelRouterModelSource {
	return { name: router.name, displayName: modelRouterLabel(router), definition: { fileName, content }, definitionKey: getModelRouterDefinitionKey(fileName, content) };
}

function getModelRouterDefinitionKey(fileName: string, content: string): string {
	const sha = new StringSHA1();
	sha.update(JSON.stringify([fileName, content]));
	return `sha1-${sha.digest()}`;
}

/** The name of the router in a registration ID of {@link modelRouterModelSourceFormat}, or `undefined` for any other ID. */
function getModelRouterName(id: string): string | undefined {
	if (!id.startsWith(MODEL_ROUTER_MODEL_SOURCE_ID_PREFIX)) {
		return undefined;
	}
	const segments = id.slice(MODEL_ROUTER_MODEL_SOURCE_ID_PREFIX.length).split('/');
	if (segments.length !== 2 || segments.some(segment => !segment)) {
		return undefined;
	}
	try {
		return decodeURIComponent(segments[1]);
	} catch {
		return undefined;
	}
}

const modelRouterModelSourceFormat: IModelSourceFormat<IModelRouterModelSource> = {
	format: MODEL_ROUTER_MODEL_SOURCE_FORMAT,
	logName: 'model router',
	getId: (provider, source) => `${MODEL_ROUTER_MODEL_SOURCE_ID_PREFIX}${encodeURIComponent(provider)}/${encodeURIComponent(source.name)}`,
	ownsId: id => getModelRouterName(id) !== undefined,
	getDisplayName: source => source.displayName,
	getDefinition: source => source.definition,
	getDefinitionKey: source => source.definitionKey,
	getHostDefinitionKey: ({ fileName, content }) => typeof fileName === 'string' && typeof content === 'string' ? getModelRouterDefinitionKey(fileName, content) : undefined,
};

/**
 * Whether routers are registered over a connection of this kind. This machine's own agent host reads the same
 * folders itself. A host takes no model source over a relay, and a connection of no known kind may be one.
 */
function registersModelRouters(kind: AgentHostClientConnectionKind | undefined): boolean {
	switch (kind) {
		case undefined:
		case AgentHostClientConnectionKind.Local:
		case AgentHostClientConnectionKind.WebPubSub:
		case AgentHostClientConnectionKind.MissionControl:
		case AgentHostClientConnectionKind.Unknown:
			return false;
		default:
			return true;
	}
}

/** Whether an agent of the host takes model routers now: a host whose routers are turned off takes none. */
function takesModelRouters(connection: IAgentConnection): boolean {
	const root = connection.rootState.value;
	return !!root && !(root instanceof Error) && root.agents.some(agent => agent.capabilities?.modelSourceRegistration?.formats.some(info => info.format === MODEL_ROUTER_MODEL_SOURCE_FORMAT));
}

/** The model routers of this window on one agent host connection. */
class ModelRouterConnectionRegistrar extends ConnectionModelSourceRegistrar<IModelRouterModelSource> {

	/** Sources this window asked to register that the host has not confirmed and published yet. */
	private readonly _registering = new Set<string>();
	/**
	 * Routers the user removed while a registration of theirs was under way, with the time to stop waiting for it.
	 * The host may publish that registration after the removal, so each is removed whenever the host has it.
	 */
	private readonly _lateRemovals = new Map<string, number>();
	/** Whether the routers to register are not known for now: nothing is registered or removed meanwhile. */
	private _paused = true;
	/** Whether the host took model routers when this registrar was last updated. */
	takesRouters = false;

	/**
	 * @param rootStateListener A listener to the connection's root state that was added before this registrar adds
	 * its own, so that a host that stops taking routers pauses the registrar before it compares.
	 * @param lateRemovals The removals that the registrar of the host's earlier connection still waited to make.
	 */
	constructor(readonly connection: IAgentConnection, rootStateListener: IDisposable, logService: ILogService, lateRemovals?: ReadonlyMap<string, number>) {
		super(connection, modelRouterModelSourceFormat, logService);
		this._register(rootStateListener);
		for (const [id, until] of lateRemovals ?? []) {
			this._lateRemovals.set(id, until);
		}
		// A host that replays what a reconnecting client missed sends no snapshot, and may have stopped counting this window meanwhile.
		const available = connection.connectionAvailable;
		if (available) {
			let wasAvailable = available.get();
			this._register(autorun(reader => {
				const isAvailable = available.read(reader);
				if (isAvailable && !wasAvailable) {
					this._resetContributions();
				}
				wasAvailable = isAvailable;
			}));
		}
	}

	/** The removals this registrar still waits to make, for the registrar that takes over when the host is back as another connection. */
	get lateRemovals(): ReadonlyMap<string, number> {
		return this._lateRemovals;
	}

	override update(update: IConnectionModelSourceUpdate<IModelRouterModelSource>): void {
		this._paused = update.sources === undefined;
		if (update.isRemoved) {
			for (const id of this._registering) {
				if (update.isRemoved(id)) {
					this._lateRemovals.set(id, Date.now() + LATE_REMOVAL_MS);
				}
			}
		}
		super.update(update);
	}

	protected override _onWillRegister(id: string): void {
		this._registering.add(id);
		this._lateRemovals.delete(id);
	}

	protected override _onDidFindRegistered(existing: ModelSource): void {
		this._registering.delete(existing.id);
	}

	protected override _onDidForget(id: string): void {
		this._registering.delete(id);
	}

	protected override _onDidSync(desired: ReadonlyMap<string, IDesiredModelSource<IModelRouterModelSource>>, current: ReadonlyMap<string, ModelSource>): void {
		if (this._paused) {
			return;
		}
		for (const [id, until] of [...this._lateRemovals]) {
			if (desired.has(id) || Date.now() > until) {
				// The user added the router back, or the registration is not coming any more.
				this._lateRemovals.delete(id);
			} else if (current.has(id)) {
				this._removeSource(id);
			}
		}
	}
}

/**
 * Registers the model routers in the user's folders on this machine with every
 * remote agent host whose agent reads {@link MODEL_ROUTER_MODEL_SOURCE_FORMAT},
 * so that a session on a remote host offers the routers a session on this
 * machine does. A host reads only the folders of its own machine.
 *
 * Every window and device registers the router of a name as the same source.
 * A router whose file has errors keeps the last version a window of the user
 * could register, which is kept between windows. A router is removed from the
 * hosts only once its file is known to be gone: a folder or a file that could
 * not be read removes nothing.
 * A host that is reconnecting, or that takes no routers for now, keeps what
 * this window registered with it, and gets the routers the user changed or
 * removed meanwhile when it is back.
 *
 * Registered only in the desktop app, where the user's home is a folder of
 * this machine.
 */
export class AgentHostModelRouterRegistrar extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.agentHostModelRouterRegistrar';

	/** The registrar of each host, by the authority of its connection. */
	private readonly _connections = this._register(new DisposableMap<string, ModelRouterConnectionRegistrar>());
	/** The routers the user removed while a host could not be told, by that host's authority. */
	private readonly _removedWhileAway = new Map<string, Set<string>>();
	private readonly _reading = this._register(new MutableDisposable<DisposableStore>());
	private _reader: UserModelRouterSource | undefined;
	/** The folders the routers are read from, in the order in which a name found in one wins over a later one. */
	private _folders: readonly URI[] = [];
	private readonly _rescan = this._register(new RunOnceScheduler(() => { void this._scan(); }, RESCAN_DELAY_MS));
	private _scanGeneration = 0;
	/** The routers to register, or `undefined` while they are not known: before the folders were read, and while routers are turned off. */
	private _sources: readonly IModelRouterModelSource[] | undefined;
	/** Each router as it was last read in a form that can be registered, by name, with the file it was read from. */
	private readonly _lastRead = new Map<string, { readonly source: IModelRouterModelSource; readonly uri: URI }>();
	private _restoredLastRead = false;

	constructor(
		@IAgentHostConnectionsService private readonly _connectionsService: IAgentHostConnectionsService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IChatEntitlementService private readonly _chatEntitlementService: IChatEntitlementService,
		@IFileService private readonly _fileService: IFileService,
		@IPathService private readonly _pathService: IPathService,
		@ICopilotHomeService private readonly _copilotHomeService: ICopilotHomeService,
		@IUriIdentityService private readonly _uriIdentityService: IUriIdentityService,
		@IStorageService private readonly _storageService: IStorageService,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
		this._register(Event.any<unknown>(
			Event.filter(this._configurationService.onDidChangeConfiguration, event => event.affectsConfiguration(ModelRouterEnabledSettingId)),
			this._chatEntitlementService.onDidChangeSentiment,
		)(() => this._updateEnabled()));
		this._register(this._connectionsService.onDidChangeConnections(() => this._updateConnections()));
		this._updateEnabled();
	}

	private _updateEnabled(): void {
		const enabled = this._configurationService.getValue<boolean>(ModelRouterEnabledSettingId) === true && !this._chatEntitlementService.sentiment.hidden;
		if (enabled === !!this._reader) {
			return;
		}
		this._scanGeneration++;
		this._rescan.cancel();
		if (!enabled) {
			this._reading.clear();
			this._reader = undefined;
			// Turning routers off is not the user removing them: nothing is registered or removed until they are on again.
			this._sources = undefined;
			this._updateConnections();
			return;
		}
		const userHome = this._pathService.userHome({ preferLocal: true });
		const store = new DisposableStore();
		this._folders = [userModelRouterFolder(userHome), joinPath(this._copilotHomeService.home, MODEL_ROUTER_FOLDER)];
		if (!this._restoredLastRead) {
			this._restoredLastRead = true;
			this._restoreLastRead();
		}
		this._reader = store.add(new UserModelRouterSource(this._folders, userHome, this._fileService, this._logService));
		store.add(this._reader.onDidChange(() => this._rescan.schedule()));
		this._reading.value = store;
		this._updateConnections();
		void this._scan();
	}

	private async _scan(): Promise<void> {
		const reader = this._reader;
		if (!reader) {
			return;
		}
		const generation = ++this._scanGeneration;
		let files: readonly IModelRouterFile[];
		try {
			files = await reader.read(CancellationToken.None);
		} catch (error) {
			this._logService.warn(`[AgentHostModelRouterRegistrar] Could not read the model routers: ${toErrorMessage(error)}`);
			return;
		}
		const sources = new Map<string, IModelRouterModelSource>();
		const read = new Map<string, { readonly source: IModelRouterModelSource; readonly uri: URI }>();
		for (const file of files) {
			if (file.uri && file.router && file.content !== undefined) {
				read.set(file.name, { source: toModelRouterModelSource(file.router, basename(file.uri), file.content), uri: file.uri });
			}
		}
		// A router that is no longer read from its file keeps its last version while that file can't be read as a router,
		// and while it still holds the router and no file that comes before it does: another file of its name, which
		// the folders list meanwhile, does not replace it.
		const gone: string[] = [];
		for (const [name, last] of this._lastRead) {
			const now = read.get(name);
			// The same file, also when its name is now spelled in another case on a file system that ignores it.
			if (now && this._uriIdentityService.extUri.isEqual(now.uri, last.uri)) {
				continue;
			}
			const state = await this._readState(name, last.uri);
			if (state === RouterFileState.Unreadable || (state === RouterFileState.Same && !(now && this._comesBefore(now.uri, last.uri)))) {
				read.delete(name);
				sources.set(name, last.source);
			} else if (!now) {
				gone.push(name);
			}
		}
		for (const [name, { source }] of read) {
			sources.set(name, source);
		}
		// A newer read, or routers being turned off, replaces this one.
		if (generation !== this._scanGeneration || this._store.isDisposed) {
			return;
		}
		// The files that no longer hold their router: it is gone, or is read from another file now.
		const replaced: URI[] = [];
		for (const name of gone) {
			const last = this._lastRead.get(name);
			if (last) {
				replaced.push(last.uri);
			}
			this._lastRead.delete(name);
		}
		for (const [name, entry] of read) {
			const last = this._lastRead.get(name);
			if (last && last.uri.toString() !== entry.uri.toString()) {
				replaced.push(last.uri);
			}
			this._lastRead.set(name, entry);
		}
		this._saveLastRead(read, replaced);
		this._sources = [...sources.values()];
		this._updateConnections(new Set(gone));
	}

	/** Starts from the routers an earlier window read, so that one whose file has errors now is still registered, and one whose file is gone is removed. */
	private _restoreLastRead(): void {
		for (const key of this._storageService.keys(StorageScope.APPLICATION, StorageTarget.MACHINE)) {
			if (!key.startsWith(LAST_READ_STORAGE_KEY_PREFIX)) {
				continue;
			}
			let uri: URI;
			let stored: unknown;
			try {
				uri = URI.parse(key.substring(LAST_READ_STORAGE_KEY_PREFIX.length), true);
				stored = JSON.parse(this._storageService.get(key, StorageScope.APPLICATION, ''));
			} catch {
				continue;
			}
			// A file of other folders, as of another Copilot home, is not one of the routers read now.
			if (!isStoredModelRouter(stored) || !this._folders.some(folder => this._uriIdentityService.extUri.isEqual(this._uriIdentityService.extUri.dirname(uri), folder))) {
				continue;
			}
			// Read again: a version that this build does not read as that router is not registered.
			const fileName = basename(uri);
			const { router } = parseModelRouter(stored.content, fileName);
			if (router?.name !== stored.name) {
				continue;
			}
			// One file holds a router for these folders: the one they list first. A later file's version is forgotten, as
			// a window that read both would have, so that it is not registered once the first file is gone.
			const other = this._lastRead.get(stored.name);
			if (other && !this._comesBefore(uri, other.uri)) {
				this._storageService.remove(key, StorageScope.APPLICATION);
				continue;
			}
			if (other) {
				this._storageService.remove(LAST_READ_STORAGE_KEY_PREFIX + other.uri.toString(), StorageScope.APPLICATION);
			}
			this._lastRead.set(stored.name, { source: toModelRouterModelSource(router, fileName, stored.content), uri });
		}
	}

	/**
	 * Keeps the routers this read found, each for its file, and forgets the files in `replaced`. A version this
	 * window only kept from before is not written: another window may have read, and kept, a newer one.
	 */
	private _saveLastRead(read: ReadonlyMap<string, { readonly source: IModelRouterModelSource; readonly uri: URI }>, replaced: readonly URI[]): void {
		for (const uri of replaced) {
			this._storageService.remove(LAST_READ_STORAGE_KEY_PREFIX + uri.toString(), StorageScope.APPLICATION);
		}
		for (const [name, { source, uri }] of read) {
			const stored: IStoredModelRouter = { name, content: source.definition.content };
			this._storageService.store(LAST_READ_STORAGE_KEY_PREFIX + uri.toString(), JSON.stringify(stored), StorageScope.APPLICATION, StorageTarget.MACHINE);
		}
	}

	/** Whether the folders list the file `a` before the file `b`: it is in an earlier folder, or has an earlier name in the same one. */
	private _comesBefore(a: URI, b: URI): boolean {
		const folderOf = (uri: URI) => this._folders.findIndex(folder => this._uriIdentityService.extUri.isEqualOrParent(uri, folder));
		const folderOfA = folderOf(a);
		const folderOfB = folderOf(b);
		return folderOfA !== folderOfB ? folderOfA < folderOfB : basename(a).localeCompare(basename(b)) < 0;
	}

	/** What the file that the router `name` was read from holds now. A file that can't be read says nothing of its router. */
	private async _readState(name: string, uri: URI): Promise<RouterFileState> {
		let content: string;
		try {
			content = (await this._fileService.readFile(uri, { limits: { size: MODEL_ROUTER_MAX_FILE_BYTES } })).value.toString();
		} catch (error) {
			return toFileOperationResult(error) === FileOperationResult.FILE_NOT_FOUND ? RouterFileState.Gone : RouterFileState.Unreadable;
		}
		// Read here, since the folders do not list a file whose name another file already has.
		const { router } = parseModelRouter(content, basename(uri));
		if (!router) {
			// An edit with errors can change the name too.
			return RouterFileState.Unreadable;
		}
		return router.name === name ? RouterFileState.Same : RouterFileState.Gone;
	}

	/** Brings every host in step with the routers. `removed` names the routers the user just removed. */
	private _updateConnections(removed: ReadonlySet<string> = new Set()): void {
		const infos = new Map(this._connectionsService.connections.map(info => [info.authority, info]));
		const lateRemovals = new Map<string, ReadonlyMap<string, number>>();
		for (const [authority, registrar] of [...this._connections]) {
			const info = infos.get(authority);
			if (!info) {
				this._connections.deleteAndDispose(authority);
			} else if (info.connection && info.connection !== registrar.connection) {
				// The host is back as another connection, which is still told what the user removed meanwhile.
				lateRemovals.set(authority, new Map(registrar.lateRemovals));
				this._connections.deleteAndDispose(authority);
			}
		}
		for (const authority of [...this._removedWhileAway.keys()]) {
			if (!infos.has(authority)) {
				this._removedWhileAway.delete(authority);
			}
		}
		for (const [authority, { connection }] of infos) {
			if (connection && !registersModelRouters(connection.clientConnectionKind)) {
				continue;
			}
			let registrar = this._connections.get(authority);
			// A connection made while routers are off gets nothing, so it needs no registrar yet.
			if (!registrar && connection && this._reader) {
				registrar = new ModelRouterConnectionRegistrar(connection, connection.rootState.onDidChange(() => this._onDidChangeRootState(authority)), this._logService, lateRemovals.get(authority));
				this._connections.set(authority, registrar);
			}
			if (registrar) {
				registrar.takesRouters = takesModelRouters(registrar.connection);
			}
			// A host that is still connecting or is reconnecting has no connection for now, or has one that is not available.
			if (!registrar || !this._sources || !connection || connection.connectionAvailable?.get() === false || !registrar.takesRouters) {
				// Nothing is registered until the host can be told. It keeps what was registered, to tell what changed meanwhile.
				registrar?.update({ sources: undefined, removeAll: false });
				if (removed.size) {
					this._removedWhileAway.set(authority, new Set([...this._removedWhileAway.get(authority) ?? [], ...removed]));
				}
				continue;
			}
			// A router the user added back meanwhile is not removed.
			const current = new Set(this._sources.map(source => source.name));
			const removedNames = new Set([...this._removedWhileAway.get(authority) ?? [], ...removed].filter(name => !current.has(name)));
			this._removedWhileAway.delete(authority);
			registrar.update({
				sources: this._sources,
				removeAll: false,
				...(removedNames.size ? { isRemoved: (id: string) => removedNames.has(getModelRouterName(id) ?? '') } : {}),
			});
		}
	}

	/** A host started or stopped taking model routers: its registrar is paused before it compares, or continued. */
	private _onDidChangeRootState(authority: string): void {
		const registrar = this._connections.get(authority);
		if (registrar && registrar.takesRouters !== takesModelRouters(registrar.connection)) {
			this._updateConnections();
		}
	}
}
