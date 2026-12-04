/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { RunOnceScheduler } from '../../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { toErrorMessage } from '../../../../../../base/common/errorMessage.js';
import { Event } from '../../../../../../base/common/event.js';
import { StringSHA1 } from '../../../../../../base/common/hash.js';
import { Disposable, DisposableMap, DisposableStore, MutableDisposable } from '../../../../../../base/common/lifecycle.js';
import { basename, isEqual, joinPath } from '../../../../../../base/common/resources.js';
import type { URI } from '../../../../../../base/common/uri.js';
import type { IAgentConnection } from '../../../../../../platform/agentHost/common/agentService.js';
import { IAgentHostConnectionsService } from '../../../../../../platform/agentHost/common/agentHostConnectionsService.js';
import { AgentHostClientConnectionKind } from '../../../../../../platform/agentHost/common/agentHostTelemetry.js';
import { MODEL_ROUTER_FOLDER, MODEL_ROUTER_MODEL_SOURCE_FORMAT, modelRouterLabel, userModelRouterFolder, type IModelRouterDefinition } from '../../../../../../platform/agentHost/common/modelRouter.js';
import { ModelRouterEnabledSettingId } from '../../../../../../platform/agentHost/common/modelRouterConfig.js';
import { UserModelRouterSource, type IModelRouterFile } from '../../../../../../platform/agentHost/common/modelRouterFiles.js';
import type { ModelSource } from '../../../../../../platform/agentHost/common/state/protocol/state.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { ICopilotHomeService } from '../../../../../../platform/environment/common/copilotHome.js';
import { FileOperationResult, IFileService, toFileOperationResult } from '../../../../../../platform/files/common/files.js';
import { ILogService } from '../../../../../../platform/log/common/log.js';
import { IWorkbenchContribution } from '../../../../../common/contributions.js';
import { IChatEntitlementService } from '../../../../../services/chat/common/chatEntitlementService.js';
import { IPathService } from '../../../../../services/path/common/pathService.js';
import { ConnectionModelSourceRegistrar, type IDesiredModelSource, type IModelSourceFormat } from './agentHostConnectionModelSourceRegistrar.js';

/** Starts the registration ID of a model router that a window registers with agent hosts. */
const MODEL_ROUTER_MODEL_SOURCE_ID_PREFIX = 'vscode.model-router/';

/** How long the folders are left to settle after a change before they are read again. */
const RESCAN_DELAY_MS = 200;

/** How long a removal waits for a registration that was under way when its router was removed. */
const LATE_REMOVAL_MS = 60_000;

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

/** The model routers of this window on one agent host connection. */
class ModelRouterConnectionRegistrar extends ConnectionModelSourceRegistrar<IModelRouterModelSource> {

	/** Sources this window asked to register that the host has not confirmed and published yet. */
	private readonly _registering = new Set<string>();
	/**
	 * Routers the user removed while their registration was under way, with the time to stop waiting for it.
	 * The host has no source to remove yet, so each is removed once the host publishes it.
	 */
	private readonly _lateRemovals = new Map<string, number>();

	constructor(connection: IAgentConnection, logService: ILogService) {
		super(connection, modelRouterModelSourceFormat, logService);
		// A host that replays what a reconnecting client missed sends no snapshot, and may have stopped counting this window meanwhile.
		if (connection.onDidReconnect) {
			this._register(connection.onDidReconnect(() => this._resetContributions()));
		}
	}

	protected override _onWillRegister(id: string): void {
		this._registering.add(id);
		this._lateRemovals.delete(id);
	}

	protected override _onDidFindRegistered(existing: ModelSource): void {
		this._registering.delete(existing.id);
	}

	protected override _onDidForget(id: string): void {
		if (this._registering.delete(id) && !this._getCurrentModelSource(id)) {
			this._lateRemovals.set(id, Date.now() + LATE_REMOVAL_MS);
		}
	}

	protected override _onDidSync(desired: ReadonlyMap<string, IDesiredModelSource<IModelRouterModelSource>>, current: ReadonlyMap<string, ModelSource>): void {
		for (const [id, until] of [...this._lateRemovals]) {
			if (desired.has(id) || Date.now() > until) {
				// The user added the router back, or the registration never arrived.
				this._lateRemovals.delete(id);
			} else if (current.has(id)) {
				this._lateRemovals.delete(id);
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
 * A router whose file has errors keeps the last version that could be
 * registered. A router is removed from the hosts only once its file is known
 * to be gone: a folder or a file that could not be read removes nothing.
 *
 * Registered only in the desktop app, where the user's home is a folder of
 * this machine.
 */
export class AgentHostModelRouterRegistrar extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.agentHostModelRouterRegistrar';

	private readonly _connections = this._register(new DisposableMap<IAgentConnection, ModelRouterConnectionRegistrar>());
	private readonly _reading = this._register(new MutableDisposable<DisposableStore>());
	private _reader: UserModelRouterSource | undefined;
	private readonly _rescan = this._register(new RunOnceScheduler(() => { void this._scan(); }, RESCAN_DELAY_MS));
	private _scanGeneration = 0;
	/** The routers to register, or `undefined` while they are not known: before the folders were read, and while routers are turned off. */
	private _sources: readonly IModelRouterModelSource[] | undefined;
	/** Each router as it was last read in a form that can be registered, by name, with the file it was read from. */
	private readonly _lastRead = new Map<string, { readonly source: IModelRouterModelSource; readonly uri: URI }>();

	constructor(
		@IAgentHostConnectionsService private readonly _connectionsService: IAgentHostConnectionsService,
		@IConfigurationService private readonly _configurationService: IConfigurationService,
		@IChatEntitlementService private readonly _chatEntitlementService: IChatEntitlementService,
		@IFileService private readonly _fileService: IFileService,
		@IPathService private readonly _pathService: IPathService,
		@ICopilotHomeService private readonly _copilotHomeService: ICopilotHomeService,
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
		this._reader = store.add(new UserModelRouterSource([userModelRouterFolder(userHome), joinPath(this._copilotHomeService.home, MODEL_ROUTER_FOLDER)], userHome, this._fileService, this._logService));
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
		const sources: IModelRouterModelSource[] = [];
		const read = new Map<string, { readonly source: IModelRouterModelSource; readonly uri: URI }>();
		const present = new Set<string>();
		for (const file of files) {
			present.add(file.name);
			if (file.uri && file.router && file.content !== undefined) {
				const fileName = basename(file.uri);
				const source: IModelRouterModelSource = { name: file.name, displayName: modelRouterLabel(file.router), definition: { fileName, content: file.content }, definitionKey: getModelRouterDefinitionKey(fileName, file.content) };
				read.set(file.name, { source, uri: file.uri });
				sources.push(source);
			} else {
				// The file is there and can't be registered as it is: the hosts keep the last version that could be.
				const last = this._lastRead.get(file.name);
				if (last) {
					sources.push(last.source);
				}
			}
		}
		const gone: string[] = [];
		for (const [name, last] of this._lastRead) {
			if (present.has(name)) {
				continue;
			}
			if (await this._isGone(last.uri, files)) {
				gone.push(name);
			} else {
				sources.push(last.source);
			}
		}
		// A newer read, or routers being turned off, replaces this one.
		if (generation !== this._scanGeneration || this._store.isDisposed) {
			return;
		}
		for (const name of gone) {
			this._lastRead.delete(name);
		}
		for (const [name, entry] of read) {
			this._lastRead.set(name, entry);
		}
		this._sources = sources;
		this._updateConnections(new Set(gone));
	}

	/**
	 * Whether a router that was read from `uri` and is no longer found is gone: its file was removed, or was read
	 * and now names another router. A folder or a file that could not be read says nothing of its routers.
	 */
	private async _isGone(uri: URI, files: readonly IModelRouterFile[]): Promise<boolean> {
		if (files.some(file => file.uri && isEqual(file.uri, uri))) {
			return true;
		}
		try {
			await this._fileService.stat(uri);
			return false;
		} catch (error) {
			return toFileOperationResult(error) === FileOperationResult.FILE_NOT_FOUND;
		}
	}

	/** Brings every connection in step with the routers. `removed` names the routers the user just removed. */
	private _updateConnections(removed: ReadonlySet<string> = new Set()): void {
		const live = new Set(this._connectionsService.connections.flatMap(info => info.connection ? [info.connection] : []));
		for (const connection of [...this._connections.keys()]) {
			if (!live.has(connection)) {
				this._connections.deleteAndDispose(connection);
			}
		}
		for (const connection of live) {
			if (!registersModelRouters(connection.clientConnectionKind)) {
				continue;
			}
			let registrar = this._connections.get(connection);
			if (!registrar) {
				// A connection made while routers are off gets nothing, so it needs no registrar yet.
				if (!this._reader) {
					continue;
				}
				registrar = new ModelRouterConnectionRegistrar(connection, this._logService);
				this._connections.set(connection, registrar);
			}
			registrar.update({
				sources: this._sources,
				removeAll: false,
				...(removed.size ? { isRemoved: (id: string) => removed.has(getModelRouterName(id) ?? '') } : {}),
			});
		}
	}
}
