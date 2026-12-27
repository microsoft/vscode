/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../base/common/codicons.js';
import { basename, isEqual } from '../../../../base/common/resources.js';
import { truncate } from '../../../../base/common/strings.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { BrowserViewUri } from '../../../../platform/browserView/common/browserViewUri.js';
import { BrowserViewSharingState, INavigateOptions, IBrowserEditorViewState, IBrowserViewSessionRequest, IBrowserViewWorkbenchService, BrowserViewEditorId, IBrowserViewModel } from './browserView.js';
import { EditorInputCapabilities, GroupIdentifier, IEditorSerializer, IMoveResult, IUntypedEditorInput, Verbosity } from '../../../common/editor.js';
import { EditorInput } from '../../../common/editor/editorInput.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { TAB_ACTIVE_FOREGROUND } from '../../../common/theme.js';
import { localize } from '../../../../nls.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { hasKey, isObject, isString } from '../../../../base/common/types.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { IntegratedBrowserOpenSource, logBrowserOpen } from '../../../../platform/browserView/common/browserViewTelemetry.js';
import { LRUCachedFunction } from '../../../../base/common/cache.js';
import { Disposable, DisposableStore, IDisposable } from '../../../../base/common/lifecycle.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { BrowserViewStorageScope, getBrowserViewPathComparer, IBrowserViewNetwork, isBrowserViewAssociatedResourceNavigation, remoteUrlToFileUrl, splitUrlSuffix, toBrowserViewSessionOptions } from '../../../../platform/browserView/common/browserView.js';

const LOADING_SPINNER_SVG = (color: string | undefined) => `
	<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" width="16" height="16">
		<path d="M8 1a7 7 0 1 0 0 14 7 7 0 0 0 0-14zm0 1.5a5.5 5.5 0 1 1 0 11 5.5 5.5 0 0 1 0-11z" fill="${color}" opacity="0.3"/>
		<path d="M8 1a7 7 0 0 1 7 7h-1.5A5.5 5.5 0 0 0 8 2.5V1z" fill="${color}">
			<animateTransform attributeName="transform" type="rotate" dur="1s" repeatCount="indefinite" values="0 8 8;360 8 8"/>
		</path>
	</svg>
`;

/**
 * Maximum length for browser page titles before truncation
 */
const MAX_TITLE_LENGTH = 30;

/** Data used to create and serialize a browser editor input. */
export interface IBrowserEditorInputData extends IBrowserEditorViewState {
	readonly id: string;
	readonly associatedResource?: URI;
}

/**
 * Reads browser view state saved or carried in editor options by any build,
 * ignoring values this build does not understand.
 */
export function reviveBrowserEditorViewState(value: object | undefined): IBrowserEditorViewState {
	const state: { readonly [K in keyof IBrowserEditorViewState]?: unknown } = value ?? {};
	return {
		url: isString(state.url) ? state.url : undefined,
		title: isString(state.title) ? state.title : undefined,
		favicon: isString(state.favicon) ? state.favicon : undefined,
		session: reviveBrowserViewSession(state.session),
		...(state.isDefaultLinkOpen === true ? { isDefaultLinkOpen: true } : {}),
	};
}

/** A session this build cannot read is resolved again when the view is created, like a missing one. */
function reviveBrowserViewSession(session: unknown): IBrowserViewSessionRequest | undefined {
	if (!isObject(session)) {
		return undefined;
	}
	const { scope, affinity, network } = session as { scope?: unknown; affinity?: unknown; network?: unknown };
	const revivedAffinity = isString(affinity) ? affinity : undefined;
	const authority = isObject(network) ? (network as { readonly authority?: unknown }).authority : undefined;
	const revivedNetwork = isString(authority) ? { authority } : undefined;
	switch (scope) {
		case undefined:
			return { ...(revivedAffinity !== undefined ? { affinity: revivedAffinity } : {}), ...(revivedNetwork ? { network: revivedNetwork } : {}) };
		case BrowserViewStorageScope.Global:
		case BrowserViewStorageScope.Workspace:
		case BrowserViewStorageScope.Ephemeral:
		case BrowserViewStorageScope.Agent:
			return toBrowserViewSessionOptions(scope, revivedAffinity, revivedNetwork);
		default:
			return undefined;
	}
}

/**
 * Fired before a {@link BrowserEditorInput} is disposed. Listeners may call
 * {@link veto} to prevent disposal and keep the input and its model alive.
 */
export interface IBeforeDisposeBrowserEditorEvent {
	veto(): void;
}

/**
 * Slice both the query and fragment off a raw URL, preserving the exact
 * encoding of the remaining scheme/authority/path.
 */
function stripUrlQueryAndFragment(url: string): string {
	const suffix = url.search(/[?#]/);
	return suffix === -1 ? url : url.slice(0, suffix);
}

export class BrowserEditorInput extends EditorInput {
	static readonly ID = 'workbench.editorinputs.browser';
	static readonly EDITOR_ID = BrowserViewEditorId;
	static readonly DEFAULT_LABEL = localize('browser.editorLabel', "Browser");

	private readonly _id: string;
	private readonly _associatedResource: URI | undefined;
	private _initialData: IBrowserEditorInputData;

	private _model: IBrowserViewModel | undefined;
	private _modelPromise: Promise<IBrowserViewModel> | undefined;
	private _modelStore = this._register(new DisposableStore());

	private readonly _onBeforeDispose = this._register(new Emitter<IBeforeDisposeBrowserEditorEvent>());
	readonly onBeforeDispose: Event<IBeforeDisposeBrowserEditorEvent> = this._onBeforeDispose.event;

	private readonly _onDidResolveModel = this._register(new Emitter<IBrowserViewModel>());
	readonly onDidResolveModel: Event<IBrowserViewModel> = this._onDidResolveModel.event;

	constructor(
		options: IBrowserEditorInputData,
		private _resolveModel: () => Promise<IBrowserViewModel>,
		@IThemeService private readonly themeService: IThemeService,
		@ITelemetryService private readonly telemetryService: ITelemetryService,
		@IBrowserViewWorkbenchService private readonly browserViewWorkbenchService: IBrowserViewWorkbenchService,
	) {
		super();
		this._id = options.id;
		this._associatedResource = options.associatedResource;
		this._initialData = options;
	}

	get model(): IBrowserViewModel | undefined {
		return this._model;
	}

	set model(model: IBrowserViewModel) {
		if (this._model === model) {
			return;
		}

		this._modelStore.clear();
		this._model = model;

		// Set up cleanup when the model is disposed
		this._modelStore.add(this._model.onWillDispose(() => {
			this._modelStore.clear();
			this._model = undefined;
		}));

		// Auto-close editor when webcontents closes
		this._modelStore.add(this._model.onDidClose(() => {
			this.dispose(true);
		}));

		// Listen for label-relevant changes to fire onDidChangeLabel
		this._modelStore.add(this._model.onDidChangeTitle(() => this._onDidChangeLabel.fire()));
		this._modelStore.add(this._model.onDidChangeFavicon(() => this._onDidChangeLabel.fire()));
		this._modelStore.add(this._model.onDidChangeLoadingState(() => this._onDidChangeLabel.fire()));
		this._modelStore.add(this._model.onDidNavigate(() => {
			this._initialData = { ...this._initialData, title: undefined, favicon: undefined };
			this._onDidChangeLabel.fire();
		}));

		this._onDidChangeLabel.fire();
		this._onDidResolveModel.fire(model);
	}

	onceModelResolves(cb: (model: IBrowserViewModel) => void): IDisposable {
		if (this._model) {
			cb(this._model);
			return Disposable.None;
		} else {
			return Event.once(this.onDidResolveModel)(cb);
		}
	}

	get id() {
		return this._id;
	}

	get associatedResource(): URI | undefined {
		return this._associatedResource;
	}

	/** The saved session request, which may differ from the model's session under current restrictions, such as a host that cannot proxy browsers. A network whose proxy fails to start fails the view instead. */
	get session(): IBrowserViewSessionRequest | undefined {
		return this._initialData.session;
	}

	/** The remote network this tab was requested to open on, or `undefined` for the local network. Fixed by the saved session, unlike {@link activeNetwork}. */
	get network(): IBrowserViewNetwork | undefined {
		const session = this._initialData.session;
		return session?.scope === BrowserViewStorageScope.Global ? undefined : session?.network;
	}

	/** The network the page actually runs on, which may be the local network the requested {@link network} fell back to. Falls back to the request before the model resolves. */
	get activeNetwork(): IBrowserViewNetwork | undefined {
		return this.model ? this.model.network : this.network;
	}

	/** Whether navigating to {@link target} keeps the page on the {@link associatedResource}, apart from its query and fragment. */
	isAssociatedResourceNavigation(target: string): boolean {
		if (!this._associatedResource) {
			return false;
		}
		const network = this.activeNetwork;
		return isBrowserViewAssociatedResourceNavigation(this._associatedResource, target, network, getBrowserViewPathComparer(network && this.browserViewWorkbenchService.getNetworkFileSystem(network).caseSensitive));
	}

	get url(): string | undefined {
		return this._model?.url || this._initialData.url;
	}

	get title(): string | undefined {
		return this._model?.title || this._initialData.title;
	}

	get favicon(): string | undefined {
		return this._model?.favicon ?? this._initialData.favicon;
	}

	/**
	 * Whether this editor was opened via a default localhost link open (setting
	 * not explicitly configured by the user). Transient — not serialized.
	 */
	get isDefaultLinkOpen(): boolean {
		return !!this._initialData.isDefaultLinkOpen;
	}

	get isSharingAvailable(): boolean {
		return this._model
			? this._model.sharingState === BrowserViewSharingState.Shared || this._model.sharingState === BrowserViewSharingState.Available
			: this.browserViewWorkbenchService.isSharingAvailable;
	}

	navigate(url: string, options?: INavigateOptions): void {
		const destination = url.trim();
		if (this._model) {
			void this._model.loadURL(destination, options);
		} else {
			this._initialData = {
				id: this._id,
				url: destination,
				session: this._initialData.session,
			};
			this._onDidChangeLabel.fire();
		}
	}

	override async resolve(): Promise<IBrowserViewModel> {
		if (!this._model && !this._modelPromise) {
			this._modelPromise = (async () => {
				try {
					this._model = await this._resolveModel();
					return this._model;
				} finally {
					// A failed resolution (e.g. a proxy that did not start) is retried on the next call.
					this._modelPromise = undefined;
				}
			})();
		}
		return this._model || this._modelPromise!;
	}

	override get typeId(): string {
		return BrowserEditorInput.ID;
	}

	override get editorId(): string {
		return BrowserEditorInput.EDITOR_ID;
	}

	override get capabilities(): EditorInputCapabilities {
		// Drags dropped into the editor, as while Shift is held over its drop overlay, go to the page.
		return EditorInputCapabilities.ForceReveal | EditorInputCapabilities.Readonly | EditorInputCapabilities.CanDropIntoEditor;
	}

	override get resource(): URI {
		return BrowserViewUri.forId(this._id);
	}

	get preferredResource(): URI {
		return this._associatedResource ?? this.resource;
	}

	override getIcon(): ThemeIcon | URI | undefined {
		const defaultIcon = this._associatedResource ? undefined : Codicon.globe;

		if (this._model) {
			if (this._model.loading) {
				const color = this.themeService.getColorTheme().getColor(TAB_ACTIVE_FOREGROUND);
				return URI.parse('data:image/svg+xml;utf8,' + encodeURIComponent(LOADING_SPINNER_SVG(color?.toString())));
			}
			if (this._model.favicon) {
				return URI.parse(this._model.favicon);
			}
		}
		if (this._initialData.favicon) {
			return URI.parse(this._initialData.favicon);
		}
		return defaultIcon;
	}

	override getName(): string {
		if (this.title) {
			return truncate(this.title!, MAX_TITLE_LENGTH);
		}

		const name = this._associatedResource ? basename(this._associatedResource) : this.url && this.getURLTitles.get(this.url)[Verbosity.SHORT] || BrowserEditorInput.DEFAULT_LABEL;
		return truncate(name, MAX_TITLE_LENGTH);
	}

	override getTitle(verbosity = Verbosity.MEDIUM): string {
		const description = this.url && this.getURLTitles.get(this.url)[verbosity];
		const title = this.title ? `${this.title} (${description})` : description;
		return title || BrowserEditorInput.DEFAULT_LABEL;
	}

	override getDescription(verbosity = Verbosity.MEDIUM): string | undefined {
		return this.url && this.getURLTitles.get(this.url)[verbosity];
	}

	private readonly getURLTitles = new LRUCachedFunction((url: string) => {
		let _short: string | undefined = undefined;
		let _mediumlong: string | undefined = undefined;
		const mediumlong = () => {
			if (_mediumlong === undefined) {
				_mediumlong = stripUrlQueryAndFragment(url);
			}
			return _mediumlong;
		};
		return {
			// Host only for network URLs, path only for file URLs.
			get [Verbosity.SHORT]() {
				if (_short === undefined) {
					const parsed = URL.parse(url);
					_short = parsed ? parsed.protocol === 'file:' ? parsed.pathname : parsed.host : stripUrlQueryAndFragment(url);
				}
				return _short;
			},
			// Raw URL without the query/fragment. Computed by string slicing
			// (not a URI round-trip) so the displayed text stays byte-for-byte
			// consistent with the canonical URL shown in the navbar.
			get [Verbosity.MEDIUM]() {
				return mediumlong();
			},
			// Raw URL without the query/fragment.
			get [Verbosity.LONG]() {
				return mediumlong();
			}
		};
	});

	override canReopen(): boolean {
		return true;
	}

	override matches(otherInput: EditorInput | IUntypedEditorInput): boolean {
		if (this._associatedResource && !(otherInput instanceof EditorInput) && hasKey(otherInput, { resource: true }) && isEqual(this._associatedResource, otherInput.resource)) {
			return otherInput.options?.override === BrowserEditorInput.EDITOR_ID;
		}

		if (super.matches(otherInput)) {
			return true;
		}

		if (otherInput instanceof BrowserEditorInput) {
			return this._id === otherInput._id;
		}

		// Check if it's an untyped input with a browser view resource
		if (hasKey(otherInput, { resource: true }) && otherInput.resource?.scheme === BrowserViewUri.scheme) {
			const parsed = BrowserViewUri.parse(otherInput.resource);
			if (parsed) {
				return this._id === parsed.id;
			}
		}

		return false;
	}

	/**
	 * Creates a copy of this browser editor input with a new unique ID, creating an independent browser view with no linked state.
	 * Used by Duplicate Tab and Copy into New Window.
	 */
	override copy(source: IntegratedBrowserOpenSource = 'copyToNewWindow'): EditorInput {
		logBrowserOpen(this.telemetryService, source);

		return this.browserViewWorkbenchService.getOrCreateLazy({
			id: generateUuid(),
			url: this.url,
			title: this.title,
			favicon: this.favicon,
			session: this._initialData.session,
			associatedResource: this._associatedResource
		});
	}

	override toUntyped(): IUntypedEditorInput {
		return {
			resource: this.preferredResource,
			options: {
				override: BrowserEditorInput.EDITOR_ID,
				viewState: this.getViewState()
			}
		};
	}

	override async rename(_group: GroupIdentifier, target: URI): Promise<IMoveResult | undefined> {
		if (!this._associatedResource) {
			return undefined;
		}

		const currentUrl = this.url;
		let renamedUrl = currentUrl;
		if (currentUrl && this.isAssociatedResourceNavigation(currentUrl)) {
			// Map the target to the URL the page displays first, then carry over the page's query and fragment as written.
			const { query, fragment } = splitUrlSuffix(currentUrl);
			renamedUrl = splitUrlSuffix(remoteUrlToFileUrl(this.activeNetwork, target.toString())).base + query + fragment;
		}
		return {
			editor: {
				resource: target,
				options: {
					override: BrowserEditorInput.EDITOR_ID,
					viewState: {
						...this.getViewState(),
						url: renamedUrl,
					}
				}
			}
		};
	}

	override dispose(force?: boolean): void {
		if (!force) {
			let vetoed = false;
			this._onBeforeDispose.fire({ veto: () => { vetoed = true; } });
			if (vetoed) {
				return;
			}
		}

		super.dispose(); // Emit `onWillDispose` event first, then clean up the model.
		if (this._model) {
			// `toUntyped()` is called after disposal. Store the latest data in `_initialData` so we can still get them there.
			this._initialData = {
				id: this._id,
				url: this._model.url,
				title: this._model.title,
				favicon: this._model.favicon,
				session: this._initialData.session,
			};
			this._model.dispose();
			this._model = undefined;
		}
	}

	serialize(): IBrowserEditorInputData {
		return {
			id: this._id,
			associatedResource: this._associatedResource,
			...this.getViewState(),
		};
	}

	private getViewState(): IBrowserEditorViewState {
		return {
			url: this.url,
			title: this.title,
			favicon: this.favicon,
			session: this.session,
		};
	}
}

export class BrowserEditorSerializer implements IEditorSerializer {
	canSerialize(editorInput: EditorInput): editorInput is BrowserEditorInput {
		return editorInput instanceof BrowserEditorInput;
	}

	serialize(editorInput: EditorInput): string | undefined {
		if (!this.canSerialize(editorInput)) {
			return undefined;
		}

		return JSON.stringify(editorInput.serialize());
	}

	deserialize(instantiationService: IInstantiationService, serializedEditor: string): EditorInput | undefined {
		try {
			const data: IBrowserEditorInputData = JSON.parse(serializedEditor);
			const { url, title, favicon, session } = reviveBrowserEditorViewState(data);
			return instantiationService.invokeFunction((accessor) => {
				const browserViewWorkbenchService = accessor.get(IBrowserViewWorkbenchService);
				return browserViewWorkbenchService.getOrCreateLazy({
					id: data.id,
					url,
					title,
					favicon,
					session,
					associatedResource: URI.revive(data.associatedResource)
				});
			});
		} catch {
			return undefined;
		}
	}
}
