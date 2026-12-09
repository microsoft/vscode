/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken, CancellationTokenSource } from '../../../base/common/cancellation.js';
import { getErrorMessage } from '../../../base/common/errors.js';
import { Emitter, Event } from '../../../base/common/event.js';
import { Disposable, DisposableStore, IDisposable, toDisposable } from '../../../base/common/lifecycle.js';
import { IObservable, ISettableObservable, observableValue } from '../../../base/common/observable.js';
import { URI } from '../../../base/common/uri.js';
import { generateUuid } from '../../../base/common/uuid.js';
import { createDecorator } from '../../instantiation/common/instantiation.js';
import { ILogService } from '../../log/common/log.js';
import type { AgentCanvasOpenFailure, AgentCanvasOpenResult, IAgentCanvasInfo } from '../common/agent.js';
import { parseHostCanvasExtensionId, qualifyHostCanvasExtensionId } from '../common/agentHostCanvasRegistry.js';
import type { CanvasState } from '../common/state/protocol/channels-canvas/state.js';
import { AgentHostStateManager, IAgentHostStateManager } from './agentHostStateManager.js';

export const IAgentHostCanvasSources = createDecorator<IAgentHostCanvasSources>('agentHostCanvasSources');

/** The chat a canvas source is asked about, with the session that owns it. */
export interface IAgentHostCanvasChat {
	readonly session: URI;
	readonly chat: URI;
}

/** What a canvas shows. A source reports it when the canvas opens and may change it later with {@link IAgentHostCanvasSourceOpenRequest.update}. */
export interface IAgentHostCanvasContent {
	/** Absolute URI of the canvas's live content, typically HTTP(S). Absent while the content is unavailable. */
	readonly uri?: string;
	readonly title?: string;
	readonly status?: string;
	/** Title of the extension or package that provides the canvas. */
	readonly extensionName?: string;
}

/** Opens one canvas instance for a chat. */
export interface IAgentHostCanvasSourceOpenRequest extends IAgentHostCanvasChat {
	/** The extension id the source declared in {@link IAgentHostCanvasSource.listCanvases}, without the host prefix. */
	readonly extensionId: string;
	readonly canvasId: string;
	/** Identifies this instance for its whole lifetime, in {@link IAgentHostCanvasSourceCloseRequest} and in the canvas state the host publishes. */
	readonly instanceId: string;
	/** Input the opener supplied for this instance. The host passes it on as given: the source, or the server behind it, is responsible for validating it against the canvas's declared schema. */
	readonly input?: Readonly<Record<string, unknown>>;
	/**
	 * Replaces the given parts of what the canvas shows, for example when its content moves to a new URI.
	 * A key set to `undefined` clears that part. Ignored until the open call has returned and once the instance is closed.
	 */
	readonly update: (content: Partial<IAgentHostCanvasContent>) => void;
}

export type AgentHostCanvasSourceOpenResult =
	| { readonly kind: 'opened'; readonly content: IAgentHostCanvasContent }
	/** The source declined to open the canvas for a known reason. Any other failure is a thrown error. */
	| { readonly kind: 'failed'; readonly failure: AgentCanvasOpenFailure };

/** Why the host closes a canvas instance. */
export const enum AgentHostCanvasCloseReason {
	/** The canvas was disposed by a client or by the model. */
	Disposed = 'disposed',
	/** The chat that presented the canvas left the host. */
	ChatDisposed = 'chatDisposed',
	/** The source was unregistered. */
	SourceUnregistered = 'sourceUnregistered',
	/** The host is shutting down. */
	HostDisposed = 'hostDisposed',
	/** The source stopped providing the extension that declared the canvas, while it keeps providing others. */
	ExtensionRemoved = 'extensionRemoved',
}

/** Closes one canvas instance that {@link IAgentHostCanvasSource.openCanvas} opened. */
export interface IAgentHostCanvasSourceCloseRequest extends IAgentHostCanvasChat {
	readonly extensionId: string;
	readonly canvasId: string;
	readonly instanceId: string;
	readonly reason: AgentHostCanvasCloseReason;
}

/** An action a canvas offers to the model. */
export interface IAgentHostCanvasAction {
	readonly name: string;
	readonly description: string;
	/** JSON schema of the action's input. The instance id is supplied by the host and is not part of it. */
	readonly inputSchema: Readonly<Record<string, unknown>>;
}

/** What an action returned. */
export interface IAgentHostCanvasActionResult {
	readonly text: string;
	/** Set when the action reported a failure; {@link text} then carries its message. */
	readonly isError: boolean;
}

/** Identifies an open canvas instance to the source that opened it. */
export interface IAgentHostCanvasSourceEnsureRequest extends IAgentHostCanvasChat {
	/** The extension id the source declared, without the host prefix. */
	readonly extensionId: string;
	readonly canvasId: string;
	readonly instanceId: string;
}

/** Asks a source which actions a canvas offers. */
export interface IAgentHostCanvasSourceActionsRequest extends IAgentHostCanvasChat {
	/** The extension id the source declared, without the host prefix. */
	readonly extensionId: string;
	readonly canvasId: string;
}

/** Invokes an action of an open canvas instance. */
export interface IAgentHostCanvasSourceInvokeRequest extends IAgentHostCanvasSourceActionsRequest {
	readonly instanceId: string;
	readonly action: string;
	readonly input?: Readonly<Record<string, unknown>>;
}

/**
 * Provides canvases that the agent host serves to the chats of every provider, as opposed to the canvases a provider
 * declares natively. A source declares what a chat can open, opens instances, and is told when each one ends.
 *
 * The host guarantees for every successful {@link openCanvas} exactly one {@link closeCanvas}: when the canvas is disposed,
 * when its chat is disposed, when the source is unregistered, or when the host shuts down. An open that is still pending
 * when one of these happens is cancelled through its token, and an instance it still produces is closed right away.
 */
export interface IAgentHostCanvasSource {
	/**
	 * Identifies the source in the extension ids it declares. Must be non-empty and must not contain `:`, because the host
	 * prefixes every extension id as `host:<id>:<extensionId>` (see `HOST_CANVAS_EXTENSION_PREFIX`).
	 */
	readonly id: string;
	/** Fires when the declarations {@link listCanvases} returns may have changed. */
	readonly onDidChangeCanvases?: Event<void>;
	/** Lists the canvases available to `chat`. Extension ids are the source's own; the host qualifies them. Listing must not start per-chat runtimes. */
	listCanvases(chat: IAgentHostCanvasChat, token: CancellationToken): Promise<readonly IAgentCanvasInfo[]>;
	/** Opens one instance. Throws when it cannot open for an unexpected reason. */
	openCanvas(request: IAgentHostCanvasSourceOpenRequest, token: CancellationToken): Promise<AgentHostCanvasSourceOpenResult>;
	/** Releases one opened instance. Errors are logged and otherwise ignored. */
	closeCanvas(request: IAgentHostCanvasSourceCloseRequest): Promise<void>;
	/**
	 * Called when an open is requested again for an instance that is already open. A source whose runtime lost the instance
	 * restores it here, under the same instance id, so that the canvas shows its content again. Throws when it cannot.
	 */
	ensureCanvas?(request: IAgentHostCanvasSourceEnsureRequest, token: CancellationToken): Promise<void>;
	/** Lists the actions a canvas offers to the model. Sources without actions omit this. May start the runtime that serves the canvas. */
	listActions?(request: IAgentHostCanvasSourceActionsRequest, token: CancellationToken): Promise<readonly IAgentHostCanvasAction[]>;
	/** Invokes an action of an instance this source opened. Throws when the action cannot run; a failure the action reports is a result with `isError`. */
	invokeAction?(request: IAgentHostCanvasSourceInvokeRequest, token: CancellationToken): Promise<IAgentHostCanvasActionResult>;
}

/** Opens a canvas on behalf of a client or the model. */
export interface IAgentHostCanvasOpenRequest extends IAgentHostCanvasChat {
	/** The canvas channel that identifies this canvas lifetime. */
	readonly resource: string;
	/** The host-qualified extension id from the chat's canvas registry. */
	readonly extensionId: string;
	readonly canvasId: string;
	/** Input for a new instance. Ignored when the channel is already open. */
	readonly input?: Readonly<Record<string, unknown>>;
}

/** A canvas instance that a source opened and the host presents. */
export interface IAgentHostOpenCanvas {
	readonly resource: string;
	readonly chat: string;
	readonly extensionId: string;
	readonly canvasId: string;
	/** Identifies the instance to the source, and to the model when it invokes actions. */
	readonly instanceId: string;
}

/** The host's registry of canvas sources and the instances they opened. */
export interface IAgentHostCanvasSources {
	readonly _serviceBrand: undefined;
	/** Whether at least one source is registered. */
	readonly hasSources: IObservable<boolean>;
	/** Fires when a source is registered or unregistered, or reports changed declarations. */
	readonly onDidChangeCanvases: Event<void>;
	registerSource(source: IAgentHostCanvasSource): IDisposable;
	/** Lists the canvases every source declares for `chat`, with host-qualified extension ids. A failing source is skipped. */
	listCanvases(chat: IAgentHostCanvasChat, token?: CancellationToken): Promise<readonly IAgentCanvasInfo[]>;
	/** Opens a canvas, or returns `opened` when that channel is already open. Publishes it through the state manager. */
	openCanvas(request: IAgentHostCanvasOpenRequest): Promise<AgentCanvasOpenResult>;
	/** Closes a canvas this service opened for `owner`. Does nothing for any other channel, including one that another chat or session opened. */
	closeCanvas(resource: string, owner: IAgentHostCanvasChat): Promise<void>;
	/**
	 * Closes every canvas that `sourceId` opened for the extension `extensionId` (its own id, without the host prefix),
	 * for a source that stops providing that extension while it stays registered.
	 */
	closeExtensionCanvases(sourceId: string, extensionId: string): Promise<void>;
	/** Lists the actions that the canvas `canvasId` of the host-qualified `extensionId` offers. Empty when its source has none. */
	listActions(chat: IAgentHostCanvasChat, extensionId: string, canvasId: string, token?: CancellationToken): Promise<readonly IAgentHostCanvasAction[]>;
	/**
	 * Invokes an action of an open canvas. Reaches only canvases opened in `session`: an instance of any other session is
	 * reported like an unknown one.
	 */
	invokeAction(request: { readonly session: URI; readonly instanceId: string; readonly action: string; readonly input?: Readonly<Record<string, unknown>> }, token?: CancellationToken): Promise<IAgentHostCanvasActionResult>;
	/** Whether `resource` is a canvas this service opened for `owner`. A canvas of another chat or session is reported as unknown. */
	hasCanvas(resource: string, owner: IAgentHostCanvasChat): boolean;
	/** The canvases of `chat` that this service opened. */
	getOpenCanvases(chat: string): readonly IAgentHostOpenCanvas[];
}

interface IInstance {
	readonly source: IAgentHostCanvasSource;
	readonly resource: string;
	readonly chat: IAgentHostCanvasChat;
	readonly extensionId: string;
	readonly canvasId: string;
	readonly instanceId: string;
	readonly input: Readonly<Record<string, unknown>> | undefined;
	readonly qualifiedExtensionId: string;
	readonly cancellation: CancellationTokenSource;
	/** `undefined` until the source has opened the instance. */
	state: CanvasState | undefined;
	/** Set when the instance ended, including while the source is still opening it. */
	closeReason: AgentHostCanvasCloseReason | undefined;
	opening: Promise<AgentCanvasOpenResult> | undefined;
}

/** Registry of the canvas sources of this host. See {@link IAgentHostCanvasSource}. */
export class AgentHostCanvasSources extends Disposable implements IAgentHostCanvasSources {
	declare readonly _serviceBrand: undefined;

	private readonly _sources = new Map<string, IAgentHostCanvasSource>();
	private readonly _instances = new Map<string, IInstance>();
	private readonly _hasSources: ISettableObservable<boolean> = observableValue(this, false);
	readonly hasSources: IObservable<boolean> = this._hasSources;
	private readonly _onDidChangeCanvases = this._register(new Emitter<void>());
	readonly onDidChangeCanvases: Event<void> = this._onDidChangeCanvases.event;

	constructor(
		@IAgentHostStateManager private readonly _stateManager: AgentHostStateManager,
		@ILogService private readonly _logService: ILogService,
	) {
		super();
		this._register(_stateManager.onDidUnregisterChat(({ chat }) => this._closeInstances(instance => instance.chat.chat.toString() === chat.toString(), AgentHostCanvasCloseReason.ChatDisposed)));
		this._register(toDisposable(() => this._closeInstances(() => true, AgentHostCanvasCloseReason.HostDisposed)));
	}

	registerSource(source: IAgentHostCanvasSource): IDisposable {
		if (!source.id || source.id.includes(':')) {
			throw new Error(`Invalid canvas source id: '${source.id}'`);
		}
		if (this._sources.has(source.id)) {
			throw new Error(`Canvas source already registered: '${source.id}'`);
		}
		this._sources.set(source.id, source);
		this._hasSources.set(true, undefined);
		const store = new DisposableStore();
		if (source.onDidChangeCanvases) {
			store.add(source.onDidChangeCanvases(() => this._onDidChangeCanvases.fire()));
		}
		store.add(toDisposable(() => {
			if (this._sources.get(source.id) !== source) {
				return;
			}
			this._sources.delete(source.id);
			this._closeInstances(instance => instance.source === source, AgentHostCanvasCloseReason.SourceUnregistered);
			this._hasSources.set(this._sources.size > 0, undefined);
			this._onDidChangeCanvases.fire();
		}));
		this._onDidChangeCanvases.fire();
		return store;
	}

	async listCanvases(chat: IAgentHostCanvasChat, token: CancellationToken = CancellationToken.None): Promise<readonly IAgentCanvasInfo[]> {
		const lists = await Promise.all([...this._sources.values()].map(async source => {
			try {
				const canvases = await source.listCanvases(chat, token);
				return canvases.map((canvas): IAgentCanvasInfo => ({ ...canvas, extensionId: qualifyHostCanvasExtensionId(source.id, canvas.extensionId) }));
			} catch (error) {
				this._logService.warn(`[AgentHostCanvasSources] Source '${source.id}' failed to list canvases: ${getErrorMessage(error)}`);
				return [];
			}
		}));
		return lists.flat();
	}

	async openCanvas(request: IAgentHostCanvasOpenRequest): Promise<AgentCanvasOpenResult> {
		const parsed = parseHostCanvasExtensionId(request.extensionId);
		const source = parsed && this._sources.get(parsed.sourceId);
		if (!parsed || !source) {
			throw new Error(`Canvas source is unavailable for extension '${request.extensionId}'.`);
		}
		const existing = this._instances.get(request.resource);
		if (existing) {
			if (existing.chat.chat.toString() !== request.chat.toString() || existing.qualifiedExtensionId !== request.extensionId || existing.canvasId !== request.canvasId) {
				throw new Error(`Canvas channel is already bound to another declaration: ${request.resource}`);
			}
			if (existing.opening) {
				return existing.opening;
			}
			if (existing.state !== undefined && existing.closeReason === undefined) {
				await source.ensureCanvas?.({ session: existing.chat.session, chat: existing.chat.chat, extensionId: existing.extensionId, canvasId: existing.canvasId, instanceId: existing.instanceId }, existing.cancellation.token);
			}
			return { kind: 'opened' };
		}
		const instance: IInstance = {
			source,
			resource: request.resource,
			chat: { session: request.session, chat: request.chat },
			extensionId: parsed.localId,
			canvasId: request.canvasId,
			instanceId: generateUuid(),
			input: request.input,
			qualifiedExtensionId: request.extensionId,
			cancellation: new CancellationTokenSource(),
			state: undefined,
			closeReason: undefined,
			opening: undefined,
		};
		this._instances.set(request.resource, instance);
		instance.opening = this._open(instance, source).finally(() => {
			instance.opening = undefined;
		});
		return instance.opening;
	}

	private async _open(instance: IInstance, source: IAgentHostCanvasSource): Promise<AgentCanvasOpenResult> {
		let result: AgentHostCanvasSourceOpenResult;
		try {
			result = await source.openCanvas({
				session: instance.chat.session,
				chat: instance.chat.chat,
				extensionId: instance.extensionId,
				canvasId: instance.canvasId,
				instanceId: instance.instanceId,
				...(instance.input !== undefined ? { input: instance.input } : {}),
				update: content => this._update(instance, content),
			}, instance.cancellation.token);
		} catch (error) {
			this._forget(instance);
			throw error;
		}
		if (result.kind === 'failed') {
			this._forget(instance);
			return result;
		}
		if (instance.closeReason !== undefined) {
			// The canvas, its chat or its source ended while the source was opening it: release what the source just made.
			await this._closeAtSource(instance, instance.closeReason);
			instance.cancellation.dispose();
			return { kind: 'failed', failure: 'dismissed' };
		}
		try {
			this._publish(instance, result.content);
		} catch (error) {
			// The canvas cannot be presented, for example because its channel is bound to another chat: release what the source made.
			this._forget(instance);
			await this._closeAtSource(instance, AgentHostCanvasCloseReason.Disposed);
			throw error;
		}
		return { kind: 'opened' };
	}

	closeCanvas(resource: string, owner: IAgentHostCanvasChat): Promise<void> {
		const instance = this._getOwned(resource, owner);
		return instance ? this._close(instance, AgentHostCanvasCloseReason.Disposed) : Promise.resolve();
	}

	async closeExtensionCanvases(sourceId: string, extensionId: string): Promise<void> {
		const qualified = qualifyHostCanvasExtensionId(sourceId, extensionId);
		await Promise.all([...this._instances.values()]
			.filter(instance => instance.qualifiedExtensionId === qualified)
			.map(instance => this._close(instance, AgentHostCanvasCloseReason.ExtensionRemoved)));
	}

	async listActions(chat: IAgentHostCanvasChat, extensionId: string, canvasId: string, token: CancellationToken = CancellationToken.None): Promise<readonly IAgentHostCanvasAction[]> {
		const parsed = parseHostCanvasExtensionId(extensionId);
		const source = parsed && this._sources.get(parsed.sourceId);
		if (!parsed || !source) {
			throw new Error(`Canvas source is unavailable for extension '${extensionId}'.`);
		}
		return await source.listActions?.({ ...chat, extensionId: parsed.localId, canvasId }, token) ?? [];
	}

	async invokeAction(request: { readonly session: URI; readonly instanceId: string; readonly action: string; readonly input?: Readonly<Record<string, unknown>> }, token: CancellationToken = CancellationToken.None): Promise<IAgentHostCanvasActionResult> {
		const instance = [...this._instances.values()].find(candidate => candidate.instanceId === request.instanceId
			&& candidate.state !== undefined
			&& candidate.closeReason === undefined
			&& candidate.chat.session.toString() === request.session.toString());
		if (!instance) {
			throw new Error(`No open canvas has the instanceId "${request.instanceId}" in this session. Call list_canvas_capabilities to see the open canvases.`);
		}
		if (!instance.source.invokeAction) {
			throw new Error(`The canvas "${instance.canvasId}" does not offer actions.`);
		}
		return instance.source.invokeAction({
			session: instance.chat.session,
			chat: instance.chat.chat,
			extensionId: instance.extensionId,
			canvasId: instance.canvasId,
			instanceId: instance.instanceId,
			action: request.action,
			...(request.input !== undefined ? { input: request.input } : {}),
		}, token);
	}

	hasCanvas(resource: string, owner: IAgentHostCanvasChat): boolean {
		return this._getOwned(resource, owner) !== undefined;
	}

	private _getOwned(resource: string, owner: IAgentHostCanvasChat): IInstance | undefined {
		const instance = this._instances.get(resource);
		return instance && instance.chat.chat.toString() === owner.chat.toString() && instance.chat.session.toString() === owner.session.toString() ? instance : undefined;
	}

	getOpenCanvases(chat: string): readonly IAgentHostOpenCanvas[] {
		return [...this._instances.values()]
			.filter(instance => instance.state !== undefined && instance.chat.chat.toString() === chat)
			.map(instance => ({ resource: instance.resource, chat, extensionId: instance.qualifiedExtensionId, canvasId: instance.canvasId, instanceId: instance.instanceId }));
	}

	private _publish(instance: IInstance, content: IAgentHostCanvasContent): void {
		const { uri, title, status, extensionName } = content;
		instance.state = {
			instanceId: instance.instanceId,
			extensionId: instance.qualifiedExtensionId,
			canvasId: instance.canvasId,
			...(extensionName !== undefined ? { extensionName } : {}),
			...(title !== undefined ? { title } : {}),
			...(status !== undefined ? { status } : {}),
			...(uri !== undefined ? { uri } : {}),
		};
		this._stateManager.setHostCanvas(instance.chat.chat.toString(), instance.resource, instance.state);
	}

	private _update(instance: IInstance, content: Partial<IAgentHostCanvasContent>): void {
		if (instance.closeReason !== undefined || !instance.state) {
			return;
		}
		const { instanceId: _instanceId, extensionId: _extensionId, canvasId: _canvasId, ...current } = instance.state;
		this._publish(instance, { ...current, ...content });
	}

	private _forget(instance: IInstance): void {
		if (this._instances.get(instance.resource) === instance) {
			this._instances.delete(instance.resource);
		}
		instance.closeReason ??= AgentHostCanvasCloseReason.Disposed;
		instance.cancellation.dispose();
	}

	private _closeInstances(predicate: (instance: IInstance) => boolean, reason: AgentHostCanvasCloseReason): void {
		for (const instance of [...this._instances.values()]) {
			if (predicate(instance)) {
				void this._close(instance, reason);
			}
		}
	}

	private async _close(instance: IInstance, reason: AgentHostCanvasCloseReason): Promise<void> {
		if (instance.closeReason !== undefined) {
			return;
		}
		const opened = instance.state !== undefined;
		instance.closeReason = reason;
		instance.cancellation.cancel();
		this._instances.delete(instance.resource);
		if (!opened) {
			// Still opening: the open call releases the instance once the source returns it.
			return;
		}
		this._stateManager.removeHostCanvas(instance.chat.chat.toString(), instance.resource);
		await this._closeAtSource(instance, reason);
		instance.cancellation.dispose();
	}

	private async _closeAtSource(instance: IInstance, reason: AgentHostCanvasCloseReason): Promise<void> {
		try {
			await instance.source.closeCanvas({
				session: instance.chat.session,
				chat: instance.chat.chat,
				extensionId: instance.extensionId,
				canvasId: instance.canvasId,
				instanceId: instance.instanceId,
				reason,
			});
		} catch (error) {
			this._logService.warn(`[AgentHostCanvasSources] Source '${instance.source.id}' failed to close a canvas: ${getErrorMessage(error)}`);
		}
	}
}
