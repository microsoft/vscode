/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { DeferredPromise } from '../../../../base/common/async.js';
import { arrayEquals } from '../../../../base/common/equals.js';
import { CancellationError } from '../../../../base/common/errors.js';
import { Event } from '../../../../base/common/event.js';
import { Disposable, DisposableMap, DisposableStore, IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { autorun, constObservable, derivedOpts, IObservable, IReader, observableFromEvent, observableSignal, observableSignalFromEvent, runOnChange } from '../../../../base/common/observable.js';
import { isEqual } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { CanvasesEnabledSettingId } from '../../../../platform/agentHost/common/agentService.js';
import { IBrowserViewNetwork } from '../../../../platform/browserView/common/browserView.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { EditorActivation, IEditorOptions } from '../../../../platform/editor/common/editor.js';
import { GroupModelChangeKind } from '../../../common/editor.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IUriIdentityService } from '../../../../platform/uriIdentity/common/uriIdentity.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IChatEntitlementService } from '../../../services/chat/common/chatEntitlementService.js';
import { IEditorGroup, IEditorGroupsService } from '../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IBrowserViewModel, IBrowserViewWorkbenchService } from '../../browserView/common/browserView.js';
import { CanvasInput, canPresentCanvasInGroup, ICanvasContextService, ICanvasModelResolution, ICanvasReopenTarget, ICanvasService, ICanvasWorkingSetOwner, ICanvasWorkingSetState, isCanvasOwner } from '../common/canvas.js';
import { canvasOwnerKey, getCanvasReferenceKey, ICanvas, ICanvasOwner, ICanvasReference } from '../../../common/canvasReference.js';

interface ICanvasPresentation {
	readonly reference: ICanvasReference;
	readonly serializationId: string;
	admitted: boolean;
	opened: boolean;
	restoreActive: boolean;
	/**
	 * Whether its editor was the active one when the editors of a folder location were swapped out, by location key,
	 * from least to most recently recorded. Only a window without working sets of its own swaps its editors this way.
	 */
	activeByLocation: Map<string, boolean> | undefined;
	/** Created only to retain the model of a canvas that another surface presents, not as an editor. */
	external: boolean;
	requestId: string | undefined;
	canvas: ICanvas | undefined;
	model: IBrowserViewModel | undefined;
	/** The live source `model` presents, or `undefined` once its provider became unavailable. */
	modelSource: URI | undefined;
	modelPromise: { readonly source: URI; readonly value: Promise<IBrowserViewModel>; readonly model?: IBrowserViewModel; readonly onCreated?: Set<(model: IBrowserViewModel) => void> } | undefined;
	modelDisposeListener: IDisposable | undefined;
	modelGeneration: number;
}

interface ICanvasLookup {
	readonly known: boolean;
	readonly canvas: ICanvas | undefined;
}

const settledWorkingSet: ICanvasWorkingSetState = Object.freeze({ owner: undefined, restoring: false, applying: false });

/** The most folder locations a canvas remembers whether it was the active editor at. */
const MAX_REMEMBERED_LOCATIONS = 20;

export class CanvasService extends Disposable implements ICanvasService {

	declare readonly _serviceBrand: undefined;
	readonly enabled;
	readonly reopenableCanvases;

	private readonly inputs = this._register(new DisposableMap<string, CanvasInput>());
	private readonly inputLifetimes = this._register(new DisposableMap<string, DisposableStore>());
	private readonly dismissed = new Map<string, { readonly reference: ICanvasReference; readonly requestId: string | undefined }>();
	private readonly presentations = new Map<string, ICanvasPresentation>();
	private readonly presentationsBySerializationId = new Map<string, ICanvasPresentation>();
	private readonly requests = new Map<string, string | undefined>();
	private readonly pendingRequests = new Map<string, string>();
	private readonly opening = new Map<CanvasInput, { readonly value: Promise<void>; readonly restoreFallback: boolean; readonly preserveFocus: boolean }>();
	private readonly programmaticCloses = new Set<CanvasInput>();
	/** The editor closes {@link closeInput} awaits, by canvas: until one completes, its canvas does not open again. */
	private readonly pendingCloses = new Map<string, Promise<void>>();
	private readonly workingSetSuspensions = new Set<CanvasInput>();
	private readonly dismissedChanged = observableSignal(this);
	private readonly presentationsChanged = observableSignal(this);
	private readonly workingSetState: IObservable<ICanvasWorkingSetState>;
	private readonly applyingWorkingSet: IObservable<boolean>;
	private restoreSettled: DeferredPromise<boolean> | undefined;
	/** The folder location whose editors the editor area holds: it changes only once a working-set swap is done. */
	private settledLocation: string | undefined;

	constructor(
		@ICanvasContextService private readonly contextService: ICanvasContextService,
		@IEditorService private readonly editorService: IEditorService,
		@IEditorGroupsService private readonly editorGroupsService: IEditorGroupsService,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IBrowserViewWorkbenchService private readonly browserViewService: IBrowserViewWorkbenchService,
		@IChatEntitlementService entitlementService: IChatEntitlementService,
		@IConfigurationService configurationService: IConfigurationService,
		@ILogService private readonly logService: ILogService,
		@INotificationService private readonly notificationService: INotificationService,
		@IWorkspaceContextService private readonly workspaceContextService: IWorkspaceContextService,
		@IUriIdentityService private readonly uriIdentityService: IUriIdentityService,
	) {
		super();
		this.enabled = observableFromEvent(this, Event.any(
			entitlementService.onDidChangeSentiment,
			Event.filter(configurationService.onDidChangeConfiguration, event => event.affectsConfiguration(CanvasesEnabledSettingId)),
		), () => !entitlementService.sentiment.hidden && configurationService.getValue<boolean>(CanvasesEnabledSettingId) === true);
		this.workingSetState = contextService.workingSets?.state ?? constObservable(settledWorkingSet);
		this.applyingWorkingSet = observableFromEvent(this, editorGroupsService.onDidChangeApplyingWorkingSet, () => editorGroupsService.isApplyingWorkingSet);
		this.reopenableCanvases = derivedOpts<readonly ICanvasReopenTarget[]>({ owner: this, equalsFn: (a, b) => arrayEquals(a, b, reopenTargetEquals) }, reader => {
			this.dismissedChanged.read(reader);
			if (!this.enabled.read(reader)) {
				return [];
			}
			const targets: ICanvasReopenTarget[] = [];
			for (const { reference } of this.dismissed.values()) {
				if (!contextService.isOwnerVisible(reference, reader)) {
					continue;
				}
				const context = contextService.contexts.read(reader).find(context => isCanvasOwner(context.owner, reference));
				const canvas = context?.canvases.read(reader)?.find(canvas => isEqual(canvas.resource, reference.canvas));
				if (canvas?.source !== undefined) {
					targets.push({ reference, canvas });
				}
			}
			return targets;
		});
		this._register(contextService.onDidRemoveOwner(owner => this.removeOwner(owner)));
		if (contextService.workingSets) {
			this._register(runOnChange(contextService.workingSets.state, state => {
				if (state.applying) {
					this.markPresentedCanvasesForSuspension();
					return;
				}
				if (state.restoring) {
					return;
				}
				this.workingSetSuspensions.clear();
				this.reconcileRestoredPresentations(state.owner);
				this.restoreSettled?.complete(true);
				this.restoreSettled = undefined;
			}));
		} else {
			this.settledLocation = this.getLocationKey();
			this._register(editorGroupsService.onDidChangeApplyingWorkingSet(applying => {
				if (applying) {
					this.rememberActiveCanvasesByLocation();
				} else {
					this.settledLocation = this.getLocationKey();
				}
			}));
		}
		this._register(toDisposable(() => this.restoreSettled?.complete(false)));
		this._register(toDisposable(() => {
			for (const presentation of this.presentations.values()) {
				this.disposePresentationModel(presentation);
			}
		}));
		this._register(autorun(reader => {
			this.presentationsChanged.read(reader);
			const enabled = this.enabled.read(reader);
			const { owner: workingSetOwner, restoring } = this.workingSetState.read(reader);
			// Only a window without working sets of its own swaps its editors this way; the Agents window tracks its own.
			const applyingWorkingSet = !contextService.workingSets && this.applyingWorkingSet.read(reader);
			const contexts = contextService.contexts.read(reader);
			if (enabled) {
				this.reconcilePresentations(reader);
			}
			const knownOwners = new Set<string>();
			const liveKeys = new Set<string>();
			let anyOwnerVisible = false;
			for (const context of contexts) {
				const canvases = context.canvases.read(reader);
				const visible = enabled && contextService.isOwnerVisible(context.owner, reader);
				if (visible) {
					// Also when its canvases are not settled yet: the window already shows this owner.
					anyOwnerVisible = true;
				}
				if (canvases === undefined) {
					continue;
				}
				knownOwners.add(canvasOwnerKey(context.owner));
				const workingSetPresented = !applyingWorkingSet && ((!restoring && (!workingSetOwner || workingSetIncludes(workingSetOwner, context.owner)))
					|| contextService.presentsOutsideWorkingSets?.(context.owner, reader) === true);
				const requests = context.openRequests?.read(reader);
				for (const canvas of canvases) {
					const reference: ICanvasReference = { ...context.owner, canvas: canvas.resource };
					const key = getCanvasReferenceKey(reference);
					liveKeys.add(key);
					const existingInput = this.inputs.get(key);
					const presentation = this.presentations.get(key);
					const membershipPending = canvas.instanceId === undefined;
					existingInput?.setCanvas(membershipPending && presentation?.canvas ? { ...presentation.canvas, source: undefined } : canvas, membershipPending);
					const request = canvas.instanceId ? requests?.get(canvas.instanceId) : undefined;
					if (request || !this.requests.has(key)) {
						this.requests.set(key, request?.id);
					}
					const requestId = this.requests.get(key);
					if (request?.pending) {
						this.pendingRequests.set(key, request.id);
					} else if (request && !request.succeeded && this.pendingRequests.get(key) === request.id) {
						this.pendingRequests.delete(key);
					}
					if (presentation?.requestId === requestId && this.pendingRequests.get(key) === requestId) {
						this.pendingRequests.delete(key);
					}
					const dismissed = this.dismissed.get(key);
					const modalActive = this.editorGroupsService.activeModalEditorPart !== undefined;
					const freshRequest = request?.succeeded && this.pendingRequests.get(key) === requestId && requestId !== presentation?.requestId && requestId !== dismissed?.requestId;
					if (!visible || !workingSetPresented || canvas.source === undefined
						|| (dismissed && (dismissed.requestId === requestId || !request?.succeeded))
						|| (presentation?.opened && (presentation.requestId === requestId || !request?.succeeded))) {
						if (presentation || existingInput) {
							this.logService.trace(`[Canvas] Reconcile keeps ${key} closed: visible=${visible} workingSetPresented=${workingSetPresented} (applying=${applyingWorkingSet} restoring=${restoring} owner=${workingSetOwner}) source=${canvas.source !== undefined} dismissed=${!!dismissed} opened=${presentation?.opened} hasInput=${!!existingInput}`);
						}
						continue;
					}
					this.logService.trace(`[Canvas] Reconcile opens ${key}: opened=${presentation?.opened} hasInput=${!!existingInput} applying=${applyingWorkingSet}`);
					if ((modalActive || context.background === true) && request?.pending) {
						continue;
					}
					if (!existingInput && this.pendingCloses.has(key)) {
						// Its editor is still closing, which a new one would reveal instead of opening; it opens once that closed.
						continue;
					}
					const input = existingInput ?? this.getOrCreateInput(reference, canvas);
					if (this.opening.has(input)) {
						continue;
					}
					this.deleteDismissed(key);
					if (!(modalActive && freshRequest) && presentation?.opened && request?.succeeded && this.editorService.isVisible(input)) {
						presentation.requestId = requestId;
						this.pendingRequests.delete(key);
						continue;
					}
					const restoreFallback = presentation?.admitted === true && !presentation.opened;
					void this.openInput(key, input, restoreFallback, restoreFallback || (modalActive || context.background === true) && !freshRequest, context.background === true)
						.catch(error => this.reportError('Failed to reveal canvas', error));
				}
			}
			if (enabled) {
				// After inputs are reconciled, so a presentation adopted as an editor is kept.
				this.releaseExternalPresentations(reader);
			}
			for (const [key, dismissed] of this.dismissed) {
				if (knownOwners.has(canvasOwnerKey(dismissed.reference)) && !liveKeys.has(key)) {
					this.deleteDismissed(key);
					this.requests.delete(key);
					this.pendingRequests.delete(key);
				}
			}
			if (!enabled) {
				for (const key of [...this.presentations.keys()]) {
					this.deletePresentation(key);
				}
			}
			for (const key of this.requests.keys()) {
				if (!liveKeys.has(key) && !this.inputs.has(key) && !this.dismissed.has(key) && !this.presentations.has(key)) {
					this.requests.delete(key);
					this.pendingRequests.delete(key);
				}
			}
			for (const [key, input] of this.inputs) {
				// A window without working sets keeps no canvas of a conversation it no longer shows, once it shows another.
				const followsVisibleOwner = !applyingWorkingSet && !contextService.workingSets && anyOwnerVisible && !contextService.isOwnerVisible(input.reference, reader) && !this.opening.has(input);
				if (!enabled || followsVisibleOwner || (knownOwners.has(canvasOwnerKey(input.reference)) && !liveKeys.has(key))) {
					this.logService.trace(`[Canvas] Closing ${key}: enabled=${enabled} followsVisibleOwner=${followsVisibleOwner} ownerGone=${knownOwners.has(canvasOwnerKey(input.reference)) && !liveKeys.has(key)}`);
					void this.closeInput(key, input).catch(error => this.reportError('Failed to close canvas', error));
				}
			}
		}));
		// A group outside the main window presents the canvases of the chats its window shows: once a chat leaves the
		// window, its canvases there close, rather than show an error, to show again beside the chat where it shows next.
		// Not suspended for a working set to restore: that restores into the main window, wherever the chat shows next. A
		// canvas another surface shows, such as a pinned canvas page, keeps its model there.
		// Also as a canvas opens in another group, such as one the user moved it to.
		const canvasOpened = observableSignalFromEvent(this, Event.filter(this.editorService.onDidEditorsChange, ({ event }) => event.kind === GroupModelChangeKind.EDITOR_OPEN && event.editor instanceof CanvasInput));
		this._register(autorun(reader => {
			this.presentationsChanged.read(reader);
			canvasOpened.read(reader);
			for (const [key, input] of this.inputs) {
				if (this.opening.has(input)) {
					continue;
				}
				const presentable = this.editorService.findEditors(input.resource).every(({ editor, groupId }) => {
					const group = editor === input ? this.editorGroupsService.getGroup(groupId) : undefined;
					return !group || canPresentCanvasInGroup(input.reference, group, this.editorGroupsService, contextService, reader);
				});
				if (!presentable) {
					void this.closeInput(key, input, false, true).catch(error => this.reportError('Failed to close canvas', error));
				}
			}
		}));
	}

	isOwnerPresentable(reference: ICanvasReference, reader?: IReader): boolean {
		return this.enabled.read(reader) && this.contextService.isOwnerVisible(reference, reader);
	}

	isPresentable(reference: ICanvasReference, reader?: IReader): boolean {
		return this.enabled.read(reader) && (
			this.contextService.isOwnerVisible(reference, reader)
			|| this.contextService.isPresentedElsewhere?.(reference, reader) === true
		);
	}

	async revealCanvas(requested: ICanvasReference): Promise<void> {
		const owner = this.contextService.resolveOwner?.(requested);
		const reference: ICanvasReference = owner ? { ...owner, canvas: requested.canvas } : requested;
		const key = getCanvasReferenceKey(reference);
		// After a working-set restore, and once an editor of the canvas that is closing closed, which a new one would reveal
		// instead of opening; what to reveal is resolved after both.
		while (true) {
			if (this.workingSetState.get().restoring && !await this.waitForWorkingSetRestore()) {
				this.logService.warn(`[Canvas] Not revealing ${key}: the working set restore did not complete`);
				return;
			}
			const pendingClose = this.pendingCloses.get(key);
			if (!pendingClose) {
				break;
			}
			await pendingClose;
			if (this._store.isDisposed) {
				return;
			}
		}
		if (!this.isOwnerPresentable(reference)) {
			this.logService.warn(`[Canvas] Not revealing ${key}: canvases enabled=${this.enabled.get()}, owner visible=${this.contextService.isOwnerVisible(reference)}`);
			return;
		}
		const context = this.contextService.contexts.get().find(context => isCanvasOwner(context.owner, reference));
		const canvas = context?.canvases.get()?.find(canvas => isEqual(canvas.resource, reference.canvas));
		if (!canvas) {
			this.logService.warn(`[Canvas] Not revealing ${key}: ${context ? 'the owner has no such canvas' : 'no context for the owner'}`);
			return;
		}
		this.deleteDismissed(key);
		if (canvas.source === undefined) {
			this.logService.warn(`[Canvas] Not revealing ${key}: the canvas has no source`);
			return;
		}
		const input = this.getOrCreateInput(reference, canvas);
		input.setCanvas(canvas);
		await this.openInput(key, input);
	}

	async reopenCanvas(reference: ICanvasReference): Promise<void> {
		if (!this.dismissed.has(getCanvasReferenceKey(reference))) {
			return;
		}
		await this.revealCanvas(reference);
	}

	restoreCanvasInput(serializationId: string): CanvasInput | undefined {
		const presentation = this.presentationsBySerializationId.get(serializationId);
		const { owner, restoring } = this.workingSetState.get();
		if (!presentation?.admitted || !restoring || !owner || !this.enabled.get()
			|| this.dismissed.has(getCanvasReferenceKey(presentation.reference))
			|| !workingSetIncludes(owner, presentation.reference)) {
			return undefined;
		}
		const lookup = this.lookupCanvas(presentation.reference);
		if (!lookup) {
			return undefined;
		}
		if (lookup.known && !lookup.canvas) {
			this.removePresentation(presentation);
			return undefined;
		}
		const membershipPending = !lookup.known || lookup.canvas?.instanceId === undefined;
		const canvas = membershipPending
			? presentation.canvas && { ...presentation.canvas, source: undefined }
			: lookup.canvas;
		const input = this.getOrCreateInput(presentation.reference, canvas, membershipPending);
		input.setCanvas(canvas, membershipPending);
		input.setSerializationId(serializationId);
		presentation.opened = true;
		return input;
	}

	async resolveCanvasModel(reference: ICanvasReference, source: URI, reload = false, onCreated?: (model: IBrowserViewModel) => void): Promise<ICanvasModelResolution> {
		const key = getCanvasReferenceKey(reference);
		if (!isEqual(this.presentations.get(key)?.canvas?.source, source)) {
			// A view outside the editor working set, such as a pinned canvas page, observes the canvas
			// itself and can see an update before this service reconciles the same update. That
			// reconciliation completes synchronously, so judge the source only once the update settled.
			await Promise.resolve();
		}
		const presentation = this.presentations.get(key) ?? (reload ? undefined : this.createExternalPresentation(reference, source));
		if (this._store.isDisposed || !presentation || !isEqual(presentation.canvas?.source, source)
			|| (reload && (!presentation.model || !this.isLiveSource(reference, source)))) {
			throw new CancellationError();
		}
		const createdModel = presentation.model ?? (isEqual(presentation.modelPromise?.source, source) ? presentation.modelPromise?.model : undefined);
		if (createdModel) {
			onCreated?.(createdModel);
		}
		if (!reload && presentation.model && isEqual(presentation.modelSource, source)) {
			return { model: presentation.model, reused: true };
		}
		if (presentation.modelPromise && isEqual(presentation.modelPromise.source, source)) {
			if (!createdModel && onCreated) {
				presentation.modelPromise.onCreated?.add(onCreated);
			}
			return { model: await presentation.modelPromise.value, reused: true };
		}
		if (presentation.model) {
			return { model: await this.navigatePresentationModel(presentation, presentation.model, source, reload), reused: false };
		}
		this.disposePresentationModel(presentation);
		const generation = ++presentation.modelGeneration;
		let loadingModel: IBrowserViewModel | undefined;
		const callbacks = new Set(onCreated ? [onCreated] : []);
		const isCurrent = () => this.presentations.get(key) === presentation
			&& presentation.modelGeneration === generation && isEqual(presentation.canvas?.source, source);
		const value = this.browserViewService.createExternalBrowserView(source.toString(true), 'canvas', { type: 'agent', sessionId: reference.chat.toString() }, model => {
			loadingModel = model;
			if (isCurrent()) {
				for (const callback of callbacks) {
					callback(model);
				}
				callbacks.clear();
			} else {
				model.dispose();
			}
		}, 'theme').then(model => {
			if (isCurrent()) {
				presentation.model = model;
				presentation.modelSource = source;
				presentation.modelDisposeListener = Event.once(model.onWillDispose)(() => {
					if (presentation.model !== model) {
						return;
					}
					presentation.model = undefined;
					presentation.modelSource = undefined;
					presentation.modelDisposeListener = undefined;
					presentation.modelGeneration++;
				});
			} else {
				model.dispose();
			}
			return model;
		}).finally(() => {
			callbacks.clear();
			if (presentation.modelPromise?.value === value) {
				presentation.modelPromise = undefined;
			}
		});
		presentation.modelPromise = { source, value, onCreated: callbacks, get model() { return loadingModel; } };
		return { model: await value, reused: false };
	}

	private isLiveSource(reference: ICanvasReference, source: URI): boolean {
		const canvas = this.lookupCanvas(reference)?.canvas;
		return !this._store.isDisposed && canvas?.instanceId !== undefined && isEqual(canvas.source, source) && this.isPresentable(reference);
	}

	/** Loads a source into the retained page without detaching its view or moving focus. */
	private navigatePresentationModel(presentation: ICanvasPresentation, model: IBrowserViewModel, source: URI, reload = false): Promise<IBrowserViewModel> {
		const generation = ++presentation.modelGeneration;
		// Keep same-source reloads cached so revisiting a failure never retries it automatically.
		if (!reload || !isEqual(presentation.modelSource, source)) {
			presentation.modelSource = undefined;
		}
		const isCurrent = () => presentation.model === model && presentation.modelGeneration === generation
			&& isEqual(presentation.canvas?.source, source) && (!reload || this.isLiveSource(presentation.reference, source));
		if (!isCurrent()) {
			throw new CancellationError();
		}
		const url = source.toString(true);
		const network = model.network;
		const loaded = network ? this.loadOnRemoteNetwork(model, network, url, isCurrent) : model.loadURL(url);
		const value = loaded.then(() => {
			if (!isCurrent()) {
				throw new CancellationError();
			}
			presentation.modelSource = source;
			return model;
		}).finally(() => {
			if (presentation.modelPromise?.value === value) {
				presentation.modelPromise = undefined;
			}
		});
		presentation.modelPromise = { source, value };
		return value;
	}

	/**
	 * Loads a URL into a retained page on a remote network once that network's proxy is ready, as a new page does. The
	 * proxy may be restarting, or may have failed to start, while the canvas provider was away. A network the window
	 * cannot reach rejects like a failed load; the page never falls back to the local network.
	 */
	private async loadOnRemoteNetwork(model: IBrowserViewModel, network: IBrowserViewNetwork, url: string, isCurrent: () => boolean): Promise<void> {
		// A host that cannot proxy browsers holds nothing; the page keeps the network configuration it was created with.
		const hold = await this.browserViewService.acquireNetwork(network);
		try {
			if (!isCurrent()) {
				throw new CancellationError();
			}
			await model.loadURL(url);
		} finally {
			hold.dispose();
		}
	}

	private async waitForWorkingSetRestore(): Promise<boolean> {
		while (this.workingSetState.get().restoring) {
			this.restoreSettled ??= new DeferredPromise<boolean>();
			if (!await this.restoreSettled.p) {
				return false;
			}
		}
		return true;
	}

	private openInput(key: string, input: CanvasInput, restoreFallback = false, preserveFocus = restoreFallback, background = false): Promise<void> {
		const pending = this.opening.get(input);
		if (pending) {
			if (!preserveFocus && pending.preserveFocus) {
				return pending.value.then(() => this.openInput(key, input, false));
			}
			return pending.value;
		}
		const opening = this.doOpenInput(key, input, restoreFallback, preserveFocus, background).finally(() => {
			this.opening.delete(input);
			this.presentationsChanged.trigger(undefined);
		});
		this.opening.set(input, { value: opening, restoreFallback, preserveFocus });
		return opening;
	}

	private async doOpenInput(key: string, input: CanvasInput, restoreFallback: boolean, preserveFocus: boolean, background: boolean): Promise<void> {
		const canvas = input.canvas.get();
		if (!canvas) {
			throw new Error(localize('canvas.closed', "This canvas is no longer available."));
		}
		const presentation = this.getOrCreatePresentation(input.reference, canvas);
		const requestId = this.requests.get(key);
		const suppression = restoreFallback ? this.contextService.workingSets?.suppressEditorPartAutoVisibility() : undefined;
		try {
			if (!this.isOwnerPresentable(input.reference)) {
				this.logService.warn(`[Canvas] Not opening ${key}: its owner is not visible`);
				return;
			}
			const options: IEditorOptions = restoreFallback
				? {
					pinned: true,
					preserveFocus: true,
					// A background context never takes the active tab, whichever tab the canvas was before its editor closed.
					inactive: background || !presentation.restoreActive,
					activation: EditorActivation.PRESERVE,
				}
				: preserveFocus
					? {
						pinned: true,
						revealIfOpened: true,
						preserveFocus: true,
						inactive: true,
						activation: EditorActivation.PRESERVE,
					}
					: { pinned: true, revealIfOpened: true, preserveFocus: false };
			const group = this.contextService.getEditorGroup(input.reference, input, restoreFallback);
			const pane = this.moveToGroup(input, options, group) ? undefined : await this.editorService.openEditor(input, options, group);
			if (this._store.isDisposed || input.isDisposed() || this.inputs.get(key) !== input || this.presentations.get(key) !== presentation) {
				await this.closeEditors(input);
				return;
			}
			const opened = pane || this.editorService.findEditors(input.resource).some(identifier => !identifier.editor.isDisposed() && identifier.editor.matches(input));
			if (!opened) {
				throw new Error(localize('canvas.openFailed', "Canvas editor failed to open"));
			}
			presentation.admitted = true;
			presentation.external = false;
			presentation.opened = true;
			presentation.restoreActive = false;
			presentation.requestId = requestId;
			input.setSerializationId(presentation.serializationId);
			this.presentationsChanged.trigger(undefined);
			if (!this.isOwnerPresentable(input.reference)) {
				await this.closeInput(key, input, this.contextService.workingSets !== undefined);
			}
		} catch (error) {
			if (this.inputs.get(key) === input && this.presentations.get(key) === presentation) {
				this.deletePresentation(key);
				if (this.enabled.get() && !input.isDisposed()) {
					this.rememberDismissed(key, input.reference);
				}
			}
			throw error;
		} finally {
			suppression?.dispose();
		}
	}

	private getOrCreateInput(reference: ICanvasReference, canvas: ICanvas | undefined, membershipPending = false): CanvasInput {
		const key = getCanvasReferenceKey(reference);
		const presentation = this.getOrCreatePresentation(reference, membershipPending ? undefined : canvas);
		const existing = this.inputs.get(key);
		if (existing && !existing.isDisposed()) {
			return existing;
		}
		const input = this.instantiationService.createInstance(CanvasInput, reference, canvas);
		input.setCanvas(canvas, membershipPending);
		if (presentation.admitted) {
			input.setSerializationId(presentation.serializationId);
		}
		this.inputs.set(key, input);
		const lifetime = new DisposableStore();
		this.inputLifetimes.set(key, lifetime);
		if (this.contextService.workingSets) {
			lifetime.add(this.contextService.workingSets.registerEditorToRetain(input));
		}
		lifetime.add(Event.once(input.onWillDispose)(() => {
			const isCurrentInput = this.inputs.get(key) === input;
			// Without working sets of its own, a window swaps editors as the folder location changes: an editor closed then
			// is no dismissal by the user. It shows again once its owner is visible and the swap is done.
			const workingSetSuspension = this.workingSetSuspensions.delete(input)
				|| (!this.contextService.workingSets && this.editorGroupsService.isApplyingWorkingSet);
			this.logService.trace(`[Canvas] Editor closing ${key}: current=${isCurrentInput} programmatic=${this.programmaticCloses.has(input)} suspension=${workingSetSuspension} applying=${this.editorGroupsService.isApplyingWorkingSet} ownerVisible=${this.contextService.isOwnerVisible(reference)} disposed=${this._store.isDisposed}`);
			if (isCurrentInput) {
				// First, so nothing that reacts to the presentation changing below still finds this closing editor.
				this.inputs.deleteAndLeak(key);
			}
			if (isCurrentInput && !this._store.isDisposed && !this.programmaticCloses.has(input)) {
				const presentation = this.presentations.get(key);
				if (!workingSetSuspension) {
					this.rememberDismissed(key, reference);
					if (presentation && this.contextService.isPresentedElsewhere?.(reference) === true) {
						// Another surface, such as a pinned canvas page, shows the canvas: only the editor goes away.
						this.retainExternally(presentation);
					} else {
						this.deletePresentation(key);
					}
				} else if (presentation && (presentation.admitted || !this.contextService.workingSets)) {
					presentation.opened = false;
					this.presentationsChanged.trigger(undefined);
				}
			}
			if (this.inputLifetimes.get(key) === lifetime) {
				this.inputLifetimes.deleteAndLeak(key);
			}
			lifetime.dispose();
		}));
		return input;
	}

	private getOrCreatePresentation(reference: ICanvasReference, canvas?: ICanvas): ICanvasPresentation {
		const key = getCanvasReferenceKey(reference);
		let presentation = this.presentations.get(key);
		if (presentation) {
			if (canvas) {
				this.setPresentationCanvas(presentation, canvas);
			}
			return presentation;
		}
		presentation = {
			reference,
			serializationId: generateUuid(),
			admitted: false,
			opened: false,
			restoreActive: false,
			activeByLocation: undefined,
			external: false,
			requestId: undefined,
			canvas,
			model: undefined,
			modelSource: undefined,
			modelPromise: undefined,
			modelDisposeListener: undefined,
			modelGeneration: 0,
		};
		this.presentations.set(key, presentation);
		this.presentationsBySerializationId.set(presentation.serializationId, presentation);
		return presentation;
	}

	private markPresentedCanvasesForSuspension(): void {
		for (const [key, input] of this.inputs) {
			const presentation = this.presentations.get(key);
			if (presentation) {
				presentation.restoreActive = presentation.opened && this.editorService.activeEditor === input;
			}
			this.workingSetSuspensions.add(input);
		}
	}

	/**
	 * The folder location has already changed when its editors are swapped. Each canvas remembers whether it was the
	 * active editor at the location being left, and is restored as the active editor where it was so before. At a location
	 * it was not open at before, it keeps whether it was the active editor at the location being left.
	 * A canvas that an earlier swap closed and that is not open again yet, as when applying the editors of a location failed
	 * and its editor area is emptied instead, or whose owner stays hidden, records nothing: it is restored as it was at the
	 * location being entered, and otherwise keeps how it is restored.
	 * A working set applied without changing the folder location, as source control working sets are, leaves how canvases
	 * are restored unchanged.
	 */
	private rememberActiveCanvasesByLocation(): void {
		const leaving = this.settledLocation;
		const entering = this.getLocationKey();
		if (leaving === entering) {
			return;
		}
		for (const [key, presentation] of this.presentations) {
			if (!presentation.opened) {
				const remembered = entering !== undefined ? presentation.activeByLocation?.get(entering) : undefined;
				if (remembered !== undefined) {
					presentation.restoreActive = remembered;
				}
				continue;
			}
			const input = this.inputs.get(key);
			const active = !!input && this.editorService.activeEditor === input;
			if (leaving !== undefined) {
				const locations = presentation.activeByLocation ??= new Map();
				locations.delete(leaving);
				locations.set(leaving, active);
				if (locations.size > MAX_REMEMBERED_LOCATIONS) {
					locations.delete(locations.keys().next().value!);
				}
			}
			presentation.restoreActive = (entering !== undefined ? presentation.activeByLocation?.get(entering) : undefined) ?? active;
		}
	}

	private getLocationKey(): string | undefined {
		const folder = this.workspaceContextService.getWorkspace().folders.at(0);
		return folder && this.uriIdentityService.extUri.getComparisonKey(folder.uri);
	}

	private reconcileRestoredPresentations(owner: ICanvasWorkingSetOwner | undefined): void {
		if (!owner) {
			return;
		}
		let changed = false;
		for (const [key, presentation] of this.presentations) {
			if (!presentation.opened || !workingSetIncludes(owner, presentation.reference)) {
				continue;
			}
			const input = this.inputs.get(key);
			const opened = !!input && this.editorService.findEditors(input.resource).some(identifier => identifier.editor === input && !input.isDisposed());
			if (!opened) {
				presentation.opened = false;
				changed = true;
			}
		}
		if (changed) {
			this.presentationsChanged.trigger(undefined);
		}
	}

	private reconcilePresentations(reader: IReader): void {
		for (const [key, presentation] of this.presentations) {
			const lookup = this.lookupCanvas(presentation.reference, reader);
			if (!lookup) {
				continue;
			}
			const input = this.inputs.get(key);
			if (lookup.known && !lookup.canvas) {
				this.removePresentation(presentation);
				continue;
			}
			if (lookup.canvas?.instanceId === undefined) {
				input?.setCanvas(presentation.canvas && { ...presentation.canvas, source: undefined }, true);
				continue;
			}
			this.setPresentationCanvas(presentation, lookup.canvas);
			input?.setCanvas(lookup.canvas, false);
		}
	}

	private lookupCanvas(reference: ICanvasReference, reader?: IReader): ICanvasLookup | undefined {
		const canvases = this.contextService.getContext(reference, reader)?.canvases;
		const current = canvases?.read(reader);
		if (current !== undefined) {
			return { known: true, canvas: current.find(candidate => isEqual(candidate.resource, reference.canvas)) };
		}
		// A tracked canvas is live on its own while the membership of its owner is unknown.
		const tracked = this.contextService.getTrackedCanvas?.(reference, reader);
		if (tracked) {
			return { known: true, canvas: tracked };
		}
		return canvases ? { known: false, canvas: undefined } : undefined;
	}

	/**
	 * Retains the model of a canvas that another surface presents outside its owner's
	 * editor working set. Such a presentation is never opened as an editor.
	 */
	private createExternalPresentation(reference: ICanvasReference, source: URI): ICanvasPresentation | undefined {
		if (this._store.isDisposed || !this.isPresentable(reference) || this.contextService.isPresentedElsewhere?.(reference) !== true) {
			return undefined;
		}
		const canvas = this.lookupCanvas(reference)?.canvas;
		if (!canvas || !isEqual(canvas.source, source)) {
			return undefined;
		}
		const presentation = this.getOrCreatePresentation(reference, canvas);
		presentation.external = !presentation.admitted && !this.inputs.has(getCanvasReferenceKey(reference));
		// Track the new presentation so it is released once nothing presents or tracks it.
		this.presentationsChanged.trigger(undefined);
		return presentation;
	}

	/** Disposes retained models of canvases that no editor, other surface or tracker keeps anymore. */
	private releaseExternalPresentations(reader: IReader): void {
		for (const [key, presentation] of this.presentations) {
			if (presentation.external
				&& !this.inputs.has(key)
				&& this.contextService.isCanvasTracked?.(presentation.reference, reader) !== true
				&& this.contextService.isPresentedElsewhere?.(presentation.reference, reader) !== true) {
				this.deletePresentation(key);
			}
		}
	}

	/**
	 * Keeps the model of a canvas whose editor the user closed while another surface shows it.
	 * The canvas is no longer an editor, so a working-set restore does not bring it back.
	 */
	private retainExternally(presentation: ICanvasPresentation): void {
		presentation.admitted = false;
		presentation.opened = false;
		presentation.restoreActive = false;
		presentation.activeByLocation = undefined;
		presentation.external = true;
		this.presentationsChanged.trigger(undefined);
	}

	private removeOwner(owner: ICanvasOwner): void {
		// Establish pending closes before presentation changes reconcile the still-published draft.
		for (const [key, input] of this.inputs) {
			if (isCanvasOwner(input.reference, owner)) {
				void this.closeInput(key, input).catch(error => this.reportError('Failed to close canvas', error));
			}
		}
		for (const [key, presentation] of this.presentations) {
			if (isCanvasOwner(presentation.reference, owner)) {
				this.deletePresentation(key);
			}
		}
		for (const [key, dismissed] of this.dismissed) {
			if (isCanvasOwner(dismissed.reference, owner)) {
				this.deleteDismissed(key);
				this.requests.delete(key);
				this.pendingRequests.delete(key);
			}
		}
	}

	/**
	 * Closes the editor of `input` without recording a dismissal. With `suspend`, an admitted presentation stays for its
	 * working set to restore. With `retainElsewhere`, a presentation another surface shows, such as a pinned canvas page,
	 * keeps its model there, as when the user closes the editor.
	 */
	private async closeInput(key: string, input: CanvasInput, suspend = false, retainElsewhere = false): Promise<void> {
		if (this.programmaticCloses.has(input) || this.inputs.get(key) !== input) {
			return;
		}
		this.workingSetSuspensions.delete(input);
		this.programmaticCloses.add(input);
		const closed = new DeferredPromise<void>();
		// Before the presentation changes below, which reconcile it
		this.pendingCloses.set(key, closed.p);
		this.inputs.deleteAndLeak(key);
		const lifetime = this.inputLifetimes.deleteAndLeak(key);
		this.deleteDismissed(key);
		const presentation = this.presentations.get(key);
		if (suspend && presentation?.admitted) {
			presentation.opened = false;
			this.presentationsChanged.trigger(undefined);
		} else if (retainElsewhere && presentation && this.contextService.isPresentedElsewhere?.(input.reference) === true) {
			this.retainExternally(presentation);
		} else {
			this.deletePresentation(key);
			this.requests.delete(key);
			this.pendingRequests.delete(key);
		}
		try {
			await this.closeEditors(input);
		} finally {
			input.dispose();
			lifetime?.dispose();
			this.programmaticCloses.delete(input);
			if (this.pendingCloses.get(key) === closed.p) {
				this.pendingCloses.delete(key);
			}
			closed.complete();
			if (!this._store.isDisposed) {
				// Its canvas may show again meanwhile, such as beside its chat in another window.
				this.presentationsChanged.trigger(undefined);
			}
		}
	}

	/**
	 * Opening into an explicit group does not enforce the singleton capability, so
	 * a canvas that is already open in another group moves instead of duplicating.
	 */
	private moveToGroup(input: CanvasInput, options: IEditorOptions, target: IEditorGroup | undefined): boolean {
		const source = target && this.editorService.findEditors(input.resource).find(identifier => identifier.editor === input && identifier.groupId !== target.id);
		return !!source && !!this.editorGroupsService.getGroup(source.groupId)?.moveEditor(input, target, options);
	}

	private closeEditors(input: CanvasInput): Promise<void> {
		return this.editorService.closeEditors(this.editorService.findEditors(input.resource).filter(editor => editor.editor === input), { preserveFocus: true });
	}

	private removePresentation(presentation: ICanvasPresentation): void {
		const key = getCanvasReferenceKey(presentation.reference);
		const input = this.inputs.get(key);
		this.deleteDismissed(key);
		if (input) {
			void this.closeInput(key, input).catch(error => this.reportError('Failed to close canvas', error));
		} else {
			this.deletePresentation(key);
		}
	}

	private deletePresentation(key: string): void {
		const presentation = this.presentations.get(key);
		if (!presentation) {
			return;
		}
		this.presentations.delete(key);
		if (this.presentationsBySerializationId.get(presentation.serializationId) === presentation) {
			this.presentationsBySerializationId.delete(presentation.serializationId);
		}
		this.disposePresentationModel(presentation);
		this.presentationsChanged.trigger(undefined);
	}

	private setPresentationCanvas(presentation: ICanvasPresentation, canvas: ICanvas): void {
		presentation.canvas = canvas;
		if (!canvas.source) {
			// Keep the last page while the provider is unavailable; the next source loads into it in place.
			presentation.modelSource = undefined;
			presentation.modelPromise?.model?.dispose();
			presentation.modelPromise = undefined;
			presentation.modelGeneration++;
		}
	}

	private disposePresentationModel(presentation: ICanvasPresentation): void {
		presentation.modelGeneration++;
		const model = presentation.model ?? presentation.modelPromise?.model;
		presentation.modelPromise = undefined;
		presentation.modelDisposeListener?.dispose();
		presentation.modelDisposeListener = undefined;
		presentation.model = undefined;
		presentation.modelSource = undefined;
		model?.dispose();
	}

	private reportError(message: string, error: Error): void {
		this.logService.error(`[CanvasService] ${message}`, error);
		this.notificationService.error(error);
	}

	private rememberDismissed(key: string, reference: ICanvasReference): void {
		this.dismissed.delete(key);
		this.dismissed.set(key, { reference, requestId: this.requests.get(key) });
		this.dismissedChanged.trigger(undefined);
	}

	private deleteDismissed(key: string): void {
		if (this.dismissed.delete(key)) {
			this.dismissedChanged.trigger(undefined);
		}
	}
}

function workingSetIncludes(owner: ICanvasWorkingSetOwner, canvasOwner: ICanvasOwner): boolean {
	return isEqual(owner.sessionResource, canvasOwner.session) && (owner.chatResource === undefined || isEqual(owner.chatResource, canvasOwner.chat));
}

function reopenTargetEquals(a: ICanvasReopenTarget, b: ICanvasReopenTarget): boolean {
	return a.canvas === b.canvas
		&& isCanvasOwner(a.reference, b.reference)
		&& isEqual(a.reference.canvas, b.reference.canvas);
}
