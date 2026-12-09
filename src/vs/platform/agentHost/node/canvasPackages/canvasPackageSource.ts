/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { raceCancellationError } from '../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { getErrorMessage } from '../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, IDisposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { isAbsolute } from '../../../../base/common/path.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { IFileService } from '../../../files/common/files.js';
import { ILogService } from '../../../log/common/log.js';
import type { IAgentCanvasInfo } from '../../common/agent.js';
import { AgentHostCanvasesEnabledConfigKey, AgentHostCanvasPackageDirectoriesConfigKey, platformRootSchema } from '../../common/agentHostSchema.js';
import { AgentConfigurationService, IAgentConfigurationService } from '../agentConfigurationService.js';
import { IAgentHostCanvasSources, type AgentHostCanvasSourceOpenResult, type IAgentHostCanvasAction, type IAgentHostCanvasActionResult, type IAgentHostCanvasChat, type IAgentHostCanvasSource, type IAgentHostCanvasSourceActionsRequest, type IAgentHostCanvasSourceCloseRequest, type IAgentHostCanvasSourceEnsureRequest, type IAgentHostCanvasSourceInvokeRequest, type IAgentHostCanvasSourceOpenRequest } from '../agentHostCanvasSources.js';
import { discoverCanvasPackages, type ICanvasPackage } from './canvasPackageDiscovery.js';
import { truncateWithMarker, type CanvasPackageServerClient } from './canvasPackageServerClient.js';

/** Longest action result, in characters, that is passed on to the model; the rest is cut off with a marker. */
export const MAX_ACTION_RESULT_CHARS = 32 * 1024;

/** The id under which the canvas packages register as a canvas source. */
export const CANVAS_PACKAGE_SOURCE_ID = 'packages';

/** What {@link CanvasPackageSource} needs of the server client of one package; {@link CanvasPackageServerClient} provides it. */
export type ICanvasPackageClient = IDisposable & Pick<CanvasPackageServerClient, 'open' | 'close' | 'listActions' | 'callAction' | 'onDidLoseInstances'>;

/** Creates the client that owns the server process of `canvasPackage`. Must not start the process. */
export type CanvasPackageClientFactory = (canvasPackage: ICanvasPackage) => ICanvasPackageClient;

interface IPackageEntry {
	readonly canvasPackage: ICanvasPackage;
	/** Identifies the package's directory and manifest, to tell a changed package from an unchanged one. */
	readonly fingerprint: string;
	/** Created on first use. The one process serves every instance of the package, because the instances' state lives in it. */
	client: ICanvasPackageClient | undefined;
	readonly clientListener: MutableDisposable<IDisposable>;
}

interface IInstanceEntry {
	readonly packageId: string;
	readonly instanceId: string;
	readonly input: Readonly<Record<string, unknown>> | undefined;
	readonly workspaceFolder: string | undefined;
	readonly update: IAgentHostCanvasSourceOpenRequest['update'];
	/** Set while the package's server has stopped, so its canvas page is gone. */
	lost: boolean;
	reconnecting: Promise<void> | undefined;
	/** Cancels work that is shared between callers, such as a reconnect, when the instance ends. */
	readonly cancellation: CancellationTokenSource;
}

/**
 * Serves the canvases of the user's canvas packages to the agent host.
 *
 * Discovers packages in the directories of the root setting {@link AgentHostCanvasPackageDirectoriesConfigKey} while
 * canvases are enabled, and is registered as the one canvas source `packages` of the host exactly while at least one valid
 * package exists, so an empty registry advertises nothing. A package's server process starts the first time one of its
 * canvases opens or is asked for its actions, and is shared by every instance of that package.
 */
export class CanvasPackageSource extends Disposable implements IAgentHostCanvasSource {

	readonly id = CANVAS_PACKAGE_SOURCE_ID;

	private readonly _onDidChangeCanvases = this._register(new Emitter<void>());
	readonly onDidChangeCanvases: Event<void> = this._onDidChangeCanvases.event;

	private readonly _registration = this._register(new MutableDisposable<IDisposable>());
	private readonly _packages = new Map<string, IPackageEntry>();
	private readonly _instances = new Map<string, IInstanceEntry>();
	private _discovery: CancellationTokenSource | undefined;
	private _configurationKey: string | undefined;
	private _discovering: Promise<void> = Promise.resolve();

	constructor(
		private readonly _createClient: CanvasPackageClientFactory,
		@IFileService private readonly _fileService: IFileService,
		@IAgentConfigurationService private readonly _configuration: AgentConfigurationService,
		@IAgentHostCanvasSources private readonly _sources: IAgentHostCanvasSources,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
		this._register(toDisposable(() => this._discovery?.dispose(true)));
		this._register(this._configuration.onDidRootConfigChange(() => this._refresh()));
		this._refresh();
	}

	/** Settles when the discovery that is running, or the last one, has applied its result. */
	whenIdle(): Promise<void> {
		return this._discovering;
	}

	// --- Discovery ---

	private _readDirectories(): { readonly enabled: boolean; readonly directories: readonly string[] } {
		const enabled = this._configuration.getRootValue(platformRootSchema, AgentHostCanvasesEnabledConfigKey) === true;
		const configured = this._configuration.getRootValue(platformRootSchema, AgentHostCanvasPackageDirectoriesConfigKey) ?? [];
		const directories: string[] = [];
		for (const directory of configured) {
			if (!isAbsolute(directory)) {
				this._logService.warn('[CanvasPackageSource] Ignored a canvas package directory that is not an absolute path.');
			} else if (!directories.includes(directory)) {
				directories.push(directory);
			}
		}
		return { enabled, directories };
	}

	private _refresh(): void {
		const { enabled, directories } = this._readDirectories();
		const key = JSON.stringify(enabled ? directories : []);
		if (key === this._configurationKey) {
			return;
		}
		this._configurationKey = key;
		this._discovery?.dispose(true);
		const cancellation = new CancellationTokenSource();
		this._discovery = cancellation;
		const previous = this._discovering;
		this._discovering = (async () => {
			await previous.catch(() => undefined);
			if (cancellation.token.isCancellationRequested) {
				return;
			}
			const result = enabled && directories.length > 0
				? await discoverCanvasPackages(this._fileService, directories.map(directory => URI.file(directory)), cancellation.token)
				: { packages: [], problems: [] };
			if (cancellation.token.isCancellationRequested) {
				return;
			}
			for (const problem of result.problems) {
				this._logService.warn(`[CanvasPackageSource] Canvas package at ${problem.directory.fsPath} was not loaded: ${problem.message}`);
			}
			await this._apply(result.packages);
		})().catch(error => this._logService.error('[CanvasPackageSource] Discovering canvas packages failed', error));
	}

	private async _apply(discovered: readonly ICanvasPackage[]): Promise<void> {
		const next = new Map(discovered.map(canvasPackage => [canvasPackage.manifest.id, canvasPackage]));
		let changed = false;
		for (const [id, entry] of [...this._packages]) {
			const replacement = next.get(id);
			if (replacement && fingerprintOf(replacement) === entry.fingerprint) {
				continue;
			}
			changed = true;
			// Closes the package's canvases through this source while its client still exists.
			await this._sources.closeExtensionCanvases(this.id, id);
			this._packages.delete(id);
			this._disposeEntry(entry);
		}
		for (const [id, canvasPackage] of next) {
			if (!this._packages.has(id)) {
				changed = true;
				this._packages.set(id, { canvasPackage, fingerprint: fingerprintOf(canvasPackage), client: undefined, clientListener: new MutableDisposable() });
			}
		}
		if (this._store.isDisposed) {
			return;
		}
		if (this._packages.size > 0 && !this._registration.value) {
			this._registration.value = this._sources.registerSource(this);
		} else if (this._packages.size === 0 && this._registration.value) {
			// Unregistering closes the instances that remain, through closeCanvas.
			this._registration.clear();
		} else if (changed) {
			this._onDidChangeCanvases.fire();
		}
	}

	private _disposeEntry(entry: IPackageEntry): void {
		entry.clientListener.dispose();
		entry.client?.dispose();
		entry.client = undefined;
	}

	// --- IAgentHostCanvasSource ---

	async listCanvases(_chat: IAgentHostCanvasChat, _token: CancellationToken): Promise<readonly IAgentCanvasInfo[]> {
		return [...this._packages.values()].map(({ canvasPackage: { manifest } }): IAgentCanvasInfo => ({
			canvasId: manifest.id,
			extensionId: manifest.id,
			extensionSource: 'unknown',
			extensionName: manifest.displayName,
			displayName: manifest.displayName,
			description: manifest.description,
			...(manifest.inputSchema !== undefined ? { inputSchema: manifest.inputSchema } : {}),
			// Counting actions would start the package's server; listActions reports them.
			actionCount: 0,
		}));
	}

	async openCanvas(request: IAgentHostCanvasSourceOpenRequest, token: CancellationToken): Promise<AgentHostCanvasSourceOpenResult> {
		const entry = this._packages.get(request.extensionId);
		if (!entry || request.canvasId !== request.extensionId) {
			return { kind: 'failed', failure: 'unavailable' };
		}
		const workspaceFolder = this._resolveWorkspaceFolder(request.chat);
		const opened = await this._getClient(entry).open(request.instanceId, request.input, workspaceFolder, token);
		this._instances.set(request.instanceId, {
			packageId: entry.canvasPackage.manifest.id,
			instanceId: request.instanceId,
			input: request.input,
			workspaceFolder,
			update: request.update,
			lost: false,
			reconnecting: undefined,
			cancellation: new CancellationTokenSource(),
		});
		return {
			kind: 'opened',
			content: { uri: opened.url, title: opened.title, status: opened.status, extensionName: entry.canvasPackage.manifest.displayName },
		};
	}

	async closeCanvas(request: IAgentHostCanvasSourceCloseRequest): Promise<void> {
		const instance = this._instances.get(request.instanceId);
		this._instances.delete(request.instanceId);
		instance?.cancellation.dispose(true);
		const client = instance && this._packages.get(instance.packageId)?.client;
		await client?.close(request.instanceId);
	}

	async ensureCanvas(request: IAgentHostCanvasSourceEnsureRequest, token: CancellationToken): Promise<void> {
		const instance = this._instances.get(request.instanceId);
		const entry = instance && this._packages.get(instance.packageId);
		if (instance?.lost && entry) {
			await this._reconnect(entry, instance, token);
		}
	}

	async listActions(request: IAgentHostCanvasSourceActionsRequest, token: CancellationToken): Promise<readonly IAgentHostCanvasAction[]> {
		const entry = this._packages.get(request.extensionId);
		if (!entry) {
			return [];
		}
		const actions = await this._getClient(entry).listActions(token);
		return actions.map(({ name, description, inputSchema }) => ({ name, description, inputSchema: withoutInstanceId(inputSchema) }));
	}

	async invokeAction(request: IAgentHostCanvasSourceInvokeRequest, token: CancellationToken): Promise<IAgentHostCanvasActionResult> {
		const instance = this._instances.get(request.instanceId);
		const entry = instance && this._packages.get(instance.packageId);
		if (!instance || !entry) {
			throw new Error(`The canvas "${request.canvasId}" is no longer available.`);
		}
		if (instance.lost) {
			await this._reconnect(entry, instance, token);
		}
		const result = await this._getClient(entry).callAction(request.action, request.instanceId, request.input, token);
		const text = truncateWithMarker(result.content.map(block => block.type === 'text' && block.text !== undefined ? block.text : `[${block.type} content omitted]`).join('\n'), MAX_ACTION_RESULT_CHARS);
		return { text, isError: result.isError };
	}

	// --- Server clients and lost instances ---

	private _getClient(entry: IPackageEntry): ICanvasPackageClient {
		if (!entry.client) {
			const client = this._createClient(entry.canvasPackage);
			entry.client = client;
			entry.clientListener.value = client.onDidLoseInstances(instanceIds => this._handleLostInstances(instanceIds));
		}
		return entry.client;
	}

	/** The canvases whose server stopped have no page to show; clearing their URI is how the host marks a canvas unavailable. */
	private _handleLostInstances(instanceIds: readonly string[]): void {
		for (const instanceId of instanceIds) {
			const instance = this._instances.get(instanceId);
			if (instance && !instance.lost) {
				instance.lost = true;
				instance.update({ uri: undefined, status: localize('canvasPackage.serverStopped', "Stopped") });
			}
		}
	}

	/**
	 * Opens a canvas again after its server stopped, under the same instance id, so that the package can restore what it
	 * persisted. The new page replaces the cleared one. The work is shared by concurrent callers and ends with the instance,
	 * so one caller's cancellation only stops that caller from waiting.
	 */
	private _reconnect(entry: IPackageEntry, instance: IInstanceEntry, token: CancellationToken): Promise<void> {
		instance.reconnecting ??= (async () => {
			try {
				const opened = await this._getClient(entry).open(instance.instanceId, instance.input, instance.workspaceFolder, instance.cancellation.token);
				instance.lost = false;
				instance.update({ uri: opened.url, title: opened.title, status: opened.status });
			} finally {
				instance.reconnecting = undefined;
			}
		})();
		return raceCancellationError(instance.reconnecting, token);
	}

	private _resolveWorkspaceFolder(chat: URI): string | undefined {
		const folder = this._configuration.getEffectiveWorkingDirectories(chat.toString())?.[0];
		if (folder === undefined) {
			return undefined;
		}
		try {
			const uri = URI.parse(folder);
			return uri.scheme === 'file' ? uri.fsPath : undefined;
		} catch (error) {
			this._logService.warn(`[CanvasPackageSource] Ignored an unreadable working directory: ${getErrorMessage(error)}`);
			return undefined;
		}
	}

	override dispose(): void {
		super.dispose();
		for (const entry of this._packages.values()) {
			this._disposeEntry(entry);
		}
		this._packages.clear();
		for (const instance of this._instances.values()) {
			instance.cancellation.dispose(true);
		}
		this._instances.clear();
	}
}

function fingerprintOf(canvasPackage: ICanvasPackage): string {
	return JSON.stringify([canvasPackage.directory.toString(), canvasPackage.manifest]);
}

/** The model passes the instance id separately, so it is not offered as an input of the action. */
function withoutInstanceId(schema: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
	const { properties, required, ...rest } = schema;
	const remainingProperties = isRecord(properties) ? Object.fromEntries(Object.entries(properties).filter(([name]) => name !== 'instanceId')) : undefined;
	const remainingRequired = Array.isArray(required) ? required.filter(name => name !== 'instanceId') : undefined;
	return {
		...rest,
		...(remainingProperties !== undefined ? { properties: remainingProperties } : {}),
		...(remainingRequired !== undefined && remainingRequired.length > 0 ? { required: remainingRequired } : {}),
	};
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}
