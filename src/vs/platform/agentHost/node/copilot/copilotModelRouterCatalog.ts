/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createHash } from 'crypto';
import { RunOnceScheduler, raceCancellation } from '../../../../base/common/async.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, DisposableStore, MutableDisposable, type IDisposable } from '../../../../base/common/lifecycle.js';
import { ResourceMap } from '../../../../base/common/map.js';
import { basename, dirname, extUriBiasedIgnorePathCase, isEqual } from '../../../../base/common/resources.js';
import { equals } from '../../../../base/common/objects.js';
import type { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { FileChangeType, FileOperationResult, IFileService, toFileOperationResult, type FileChangesEvent } from '../../../files/common/files.js';
import { ILogService } from '../../../log/common/log.js';
import type { IAgentModelSource } from '../../common/agent.js';
import { MODEL_ROUTER_MAX_FILE_BYTES, MODEL_ROUTER_MODEL_SOURCE_FORMAT, modelRouterModelId, modelRouterNameFromFileName, ModelRouterDiagnosticSeverity, parseModelRouter, type IModelRouter, type IModelRouterDefinition, type IModelRouterDiagnostic, type IModelRouterParseResult, type ModelRouterSkippedRoute, type ModelRouterUnusableModel } from '../../common/modelRouter.js';

export type ModelRouterScope = 'user' | 'workspace' | 'plugin' | 'client';

export interface IModelRouterFile {
	/** The router's file on this host. A router a client registered has none. */
	readonly uri: URI | undefined;
	readonly scope: ModelRouterScope;
	readonly name: string;
	/** Undefined when the file has errors. */
	readonly router: IModelRouter | undefined;
	readonly diagnostics: readonly IModelRouterDiagnostic[];
	/** The registered model source a client's router came from. */
	readonly modelSourceId?: string;
}

/**
 * The model id of a router's row. A router in the host's folders is known by its name. One a
 * client registered is known by its model source, so it never takes the id of a router in the
 * host's folders, or of another source's router, that has the same name. It keeps its id while
 * its source is registered again or its definition changes.
 */
export function modelRouterFileModelId(file: Pick<IModelRouterFile, 'name' | 'modelSourceId'>): string {
	return modelRouterModelId(file.modelSourceId === undefined
		? file.name
		: `${REGISTERED_MODEL_ROUTER_KEY_PREFIX}${createHash('sha256').update(JSON.stringify([file.modelSourceId, MODEL_ROUTER_MODEL_SOURCE_FORMAT])).digest('hex').slice(0, 16)}`);
}

/** Starts the key, in its model id, of a router a client registered. No router name has a `~`. */
const REGISTERED_MODEL_ROUTER_KEY_PREFIX = 'source~';

/** Whether a model id selects a router that a client registered as a model source, whether or not that source is still registered. */
export function isRegisteredModelRouterModelId(modelId: string): boolean {
	return modelId.startsWith(modelRouterModelId(REGISTERED_MODEL_ROUTER_KEY_PREFIX));
}

export interface IModelRouterSnapshot {
	/** Every router found, valid or not, in precedence order with one router per model id. */
	readonly files: readonly IModelRouterFile[];
}

/** Where routers come from: the user's folders, and the routers clients registered. Workspace and plugin sources can be added later. */
export interface IModelRouterSource extends IDisposable {
	readonly scope: ModelRouterScope;
	readonly onDidChange: Event<void>;
	read(token: CancellationToken): Promise<readonly IModelRouterFile[]>;
}

const RESCAN_DELAY_MS = 200;

/**
 * Router files in the user's folders, in order: `~/.agents/model-routers/` and then
 * `~/.copilot/model-routers/`. A name found in an earlier folder wins over a later one.
 */
export class UserModelRouterSource extends Disposable implements IModelRouterSource {
	readonly scope = 'user';

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;

	private readonly _watchers = this._register(new MutableDisposable<DisposableStore>());
	/** The `name` each file last parsed with, so a router keeps its id while an edit has errors. */
	private readonly _lastNames = new ResourceMap<string>();

	constructor(
		private readonly _folders: readonly URI[],
		/** The highest folder to watch while a router folder doesn't exist yet. */
		private readonly _watchRoot: URI,
		@IFileService private readonly _fileService: IFileService,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
		void this._watch();
	}

	async read(token: CancellationToken): Promise<readonly IModelRouterFile[]> {
		const files: IModelRouterFile[] = [];
		const seen = new Map<string, URI>();
		for (const folder of this._folders) {
			let children;
			try {
				children = (await this._fileService.resolve(folder)).children ?? [];
			} catch {
				continue;
			}
			const routerFiles = children
				.filter(child => child.isFile && modelRouterNameFromFileName(child.name) !== undefined)
				.sort((a, b) => a.name.localeCompare(b.name));
			for (const child of routerFiles) {
				if (token.isCancellationRequested) {
					return files;
				}
				const fileName = basename(child.resource);
				let result: IModelRouterParseResult;
				try {
					result = parseModelRouter((await this._fileService.readFile(child.resource, { limits: { size: MODEL_ROUTER_MAX_FILE_BYTES } })).value.toString(), fileName);
				} catch (error) {
					if (toFileOperationResult(error) !== FileOperationResult.FILE_TOO_LARGE) {
						this._logService.warn(`[ModelRouter] Could not read ${child.resource.toString()}`, error);
						continue;
					}
					result = { router: undefined, diagnostics: [{ severity: ModelRouterDiagnosticSeverity.Error, message: `A model router file is at most ${MODEL_ROUTER_MAX_FILE_BYTES / 1024} KiB.` }] };
				}
				const name = result.router?.name ?? result.name ?? this._lastNames.get(child.resource) ?? modelRouterNameFromFileName(fileName)!;
				if (result.name) {
					this._lastNames.set(child.resource, result.name);
				}
				const shadowing = seen.get(name);
				if (shadowing) {
					this._logService.warn(`[ModelRouter] ${child.resource.toString()} is ignored: ${shadowing.toString()} has the same name`);
					continue;
				}
				seen.set(name, child.resource);
				files.push({ uri: child.resource, scope: this.scope, name, router: result.router, diagnostics: result.diagnostics });
			}
		}
		return files;
	}

	/**
	 * Watches each folder, or its nearest existing parent so a folder created later is noticed.
	 * Events come from every watcher in the process, so a parent only counts the creation or
	 * deletion of a folder on the way to a router folder, not every change beneath it.
	 */
	private async _watch(): Promise<void> {
		const store = new DisposableStore();
		const watched: URI[] = [];
		/** Folders between a watched parent and a router folder, including the router folder. */
		const pending: URI[] = [];
		for (const folder of this._folders) {
			let target = folder;
			while (!(await this._fileService.exists(target)) && extUriBiasedIgnorePathCase.isEqualOrParent(dirname(target), this._watchRoot) && !isEqual(target, this._watchRoot)) {
				pending.push(target);
				target = dirname(target);
			}
			if (this._store.isDisposed) {
				store.dispose();
				return;
			}
			if (!watched.some(uri => isEqual(uri, target))) {
				watched.push(target);
				store.add(this._fileService.watch(target, { recursive: false, excludes: [] }));
			}
		}
		const isRouterChange = (event: FileChangesEvent) => this._folders.some(folder => event.affects(folder));
		const isFolderAddedOrRemoved = (event: FileChangesEvent) => pending.some(folder => event.contains(folder, FileChangeType.ADDED, FileChangeType.DELETED));
		store.add(this._fileService.onDidFilesChange(event => {
			const folderChanged = isFolderAddedOrRemoved(event);
			if (!folderChanged && !isRouterChange(event)) {
				return;
			}
			this._onDidChange.fire();
			if (folderChanged) {
				void this._watch();
			}
		}));
		this._watchers.value = store;
	}
}

/**
 * Reads a model router that a client registered as a model source: an
 * {@link IModelRouterDefinition}. Throws, with a message for the user, when the definition is
 * not a router file or the router has errors. Every client of the host can read a definition,
 * so one that carries anything but a router file is declined.
 */
export function readRegisteredModelRouter(source: Pick<IAgentModelSource, 'id' | 'definition'>): IModelRouterFile {
	const { fileName, content } = source.definition;
	if (typeof fileName !== 'string' || typeof content !== 'string' || modelRouterNameFromFileName(fileName) === undefined
		|| /[\\/]/.test(fileName) || Object.keys(source.definition).some(key => key !== 'fileName' && key !== 'content')) {
		throw new Error(localize('modelRouter.source.invalid', "The model router definition is not valid."));
	}
	const { router, diagnostics } = parseModelRouter(content, fileName);
	const file: IModelRouterFile = { uri: undefined, scope: 'client', name: router?.name ?? modelRouterNameFromFileName(fileName)!, router, diagnostics, modelSourceId: source.id };
	if (!router) {
		throw new Error(localize({ key: 'modelRouter.source.errors', comment: ['{0} is the name of a model router file', '{1} is the first error found in it'] }, "{0} has errors: {1}", fileName, firstModelRouterError(file) ?? ''));
	}
	return file;
}

/** The routers clients registered with the host as model sources. */
export class RegisteredModelRouterSource extends Disposable implements IModelRouterSource {
	readonly scope = 'client';

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;

	private _sources: readonly Pick<IAgentModelSource, 'id' | 'definition'>[] = [];
	private _files: readonly IModelRouterFile[] = [];

	constructor(
		sources: readonly IAgentModelSource[],
		@ILogService private readonly _logService: ILogService,
	) {
		super();
		this.set(sources);
	}

	/** Replaces the registered routers. A source that is going away is left out, so no new turn routes with it. */
	set(sources: readonly IAgentModelSource[]): void {
		const next = sources.filter(source => !source.draining).map(({ id, definition }) => ({ id, definition }));
		if (equals(next, this._sources)) {
			return;
		}
		this._sources = next;
		this._files = next.flatMap(source => {
			try {
				return [readRegisteredModelRouter(source)];
			} catch (error) {
				// The host declines a router it cannot read, so this is a registration that changed underneath it.
				this._logService.warn(`[ModelRouter] The registered router ${source.id} is ignored`, error);
				return [];
			}
		});
		this._onDidChange.fire();
	}

	async read(): Promise<readonly IModelRouterFile[]> {
		return this._files;
	}
}

/**
 * The model routers on this host. It rescans when a source changes, and a newer scan
 * always wins, so a slow scan never publishes stale routers.
 */
export class CopilotModelRouterCatalog extends Disposable {
	private readonly _onDidChange = this._register(new Emitter<void>());
	/** Fires when a scan publishes a new snapshot. */
	readonly onDidChange = this._onDidChange.event;

	private _generation = 0;
	private _scan!: Promise<IModelRouterSnapshot>;
	private _snapshot: IModelRouterSnapshot | undefined;
	private readonly _rescan = this._register(new RunOnceScheduler(() => this._startScan(), RESCAN_DELAY_MS));

	constructor(
		private readonly _sources: readonly IModelRouterSource[],
		@ILogService private readonly _logService: ILogService,
	) {
		super();
		for (const source of _sources) {
			this._register(source);
			this._register(source.onDidChange(() => this._rescan.schedule()));
		}
		this._startScan();
	}

	/** The latest finished scan, or `undefined` before the first one finishes. */
	get snapshot(): IModelRouterSnapshot | undefined {
		return this._snapshot;
	}

	/**
	 * The snapshot after the latest scan, following any scan that starts in the meantime.
	 * `undefined` when cancelled, or when the catalog was disposed, as it is when routers are turned off.
	 */
	async whenSettled(token: CancellationToken = CancellationToken.None): Promise<IModelRouterSnapshot | undefined> {
		while (!token.isCancellationRequested) {
			// A change already seen should be in the result, so don't wait out the rescan delay.
			this._rescan.flush();
			const generation = this._generation;
			const snapshot = await raceCancellation(this._scan, token);
			// A scan that was still running when the catalog was disposed is not what the host offers anymore.
			if (this._store.isDisposed) {
				return undefined;
			}
			if (snapshot === undefined || (generation === this._generation && !this._rescan.isScheduled())) {
				return snapshot;
			}
		}
		return undefined;
	}

	private _startScan(): void {
		const generation = ++this._generation;
		this._scan = this._read().then(snapshot => {
			if (generation === this._generation && !this._store.isDisposed) {
				this._snapshot = snapshot;
				this._onDidChange.fire();
			}
			return snapshot;
		});
	}

	private async _read(): Promise<IModelRouterSnapshot> {
		const files: IModelRouterFile[] = [];
		const modelIds = new Set<string>();
		for (const source of this._sources) {
			let read: readonly IModelRouterFile[];
			try {
				read = await source.read(CancellationToken.None);
			} catch (error) {
				this._logService.error(`[ModelRouter] Could not read ${source.scope} routers`, error);
				continue;
			}
			for (const file of read) {
				const modelId = modelRouterFileModelId(file);
				if (!modelIds.has(modelId)) {
					modelIds.add(modelId);
					files.push(file);
				}
			}
		}
		const invalid = files.filter(file => !file.router).length;
		this._logService.info(`[ModelRouter] Found ${files.length} router${files.length === 1 ? '' : 's'}${invalid ? ` (${invalid} with errors)` : ''}`);
		return { files };
	}
}

/**
 * The router a turn's model id selects. `chat` is unused while routers come only from the
 * user's folders; workspace routers will resolve against the chat's own workspace.
 */
export function findModelRouter(snapshot: IModelRouterSnapshot | undefined, _chat: URI, modelId: string): IModelRouterFile | undefined {
	return snapshot?.files.find(file => modelRouterFileModelId(file) === modelId);
}

/** The first error in a router file, for notices. */
export function firstModelRouterError(file: IModelRouterFile): string | undefined {
	return file.diagnostics.find(diagnostic => diagnostic.severity === ModelRouterDiagnosticSeverity.Error)?.message;
}

/**
 * What a router's row in the model picker warns about when routes are left out: each of them,
 * after what is wrong with the models it names.
 */
export function describeSkippedModelRoutes(skipped: readonly ModelRouterSkippedRoute[]): string | undefined {
	const sentences = skipped.flatMap(skip => {
		const label = skip.route.name
			? localize({ key: 'modelRouter.route.named', comment: ['{0} is the name a model router file gives one of its routes'] }, "Route `{0}`", skip.route.name)
			: localize({ key: 'modelRouter.route.numbered', comment: ['{0} is the place of a route in a model router file, counted from 1'] }, "Route {0}", skip.index + 1);
		if (skip.reason === 'sharedKey') {
			return [localize('modelRouter.skipped.sharedKey', "{0} is skipped: `{1}` is the name of one route and the model of another.", label, skip.key)];
		}
		return [
			...skip.unusable.map(model => describeUnusableModel(label, model)),
			localize({ key: 'modelRouter.skipped.unavailable', comment: ['{0} names a route, such as "Route 2"', '{1} is the list of model ids the route names'] }, "{0} ({1}) is skipped: none of its models are available on this account.", label, skip.route.models.join(', ')),
		];
	});
	return sentences.length ? sentences.join(' ') : undefined;
}

function describeUnusableModel(label: string, model: ModelRouterUnusableModel): string {
	const candidates = (values: readonly string[]) => values.map(value => `\`${value}\``).join(', ');
	switch (model.kind) {
		case 'experimental':
			return localize({ key: 'modelRouter.unusable.experimental', comment: ['{0} names a route, such as "Route 2"', '{1} is a model family', '{2} is a list of model ids'] }, "{0}: `{1}` matches only experimental models, which a family never picks; use the id of one, such as {2}.", label, model.reference, candidates(model.candidates));
		case 'ambiguousFamily':
			return localize({ key: 'modelRouter.unusable.ambiguousFamily', comment: ['{0} names a route, such as "Route 2"', '{1} is what the route names as its model', '{2} is a list of model families'] }, "{0}: `{1}` matches more than one model family; use one of {2}.", label, model.reference, candidates(model.candidates));
		case 'ambiguousModel':
			return localize({ key: 'modelRouter.unusable.ambiguousModel', comment: ['{0} names a route, such as "Route 2"', '{1} is what the route names as its model', '{2} is a list of model ids'] }, "{0}: `{1}` matches more than one model; use one of {2}.", label, model.reference, candidates(model.candidates));
		case 'disabledByPolicy':
			return localize({ key: 'modelRouter.unusable.disabledByPolicy', comment: ['{0} names a route, such as "Route 2"', '{1} is the name of a model'] }, "{0}: {1} is disabled by policy.", label, model.model);
	}
}
