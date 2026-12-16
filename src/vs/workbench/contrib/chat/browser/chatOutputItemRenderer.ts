/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { getWindow } from '../../../../base/browser/dom.js';
import { raceCancellationError } from '../../../../base/common/async.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { matchesMimeType } from '../../../../base/common/dataTransfer.js';
import { CancellationError } from '../../../../base/common/errors.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { IJSONSchema, TypeFromJsonSchema } from '../../../../base/common/jsonSchema.js';
import { Disposable, DisposableStore, IDisposable } from '../../../../base/common/lifecycle.js';
import { autorun } from '../../../../base/common/observable.js';
import { equalsIgnoreCase } from '../../../../base/common/strings.js';
import { URI } from '../../../../base/common/uri.js';
import * as nls from '../../../../nls.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { ExtensionIdentifier } from '../../../../platform/extensions/common/extensions.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ExtensionKeyedWebviewOriginStore, IWebview, IWebviewService, IWebviewWheelEvent, WebviewContentPurpose } from '../../../contrib/webview/browser/webview.js';
import { IExtensionService, isProposedApiEnabled } from '../../../services/extensions/common/extensions.js';
import { ExtensionsRegistry, IExtensionPointUser } from '../../../services/extensions/common/extensionsRegistry.js';
import { IChatWidgetService } from './chat.js';

export interface IChatOutputItemRenderer {
	renderOutputPart(mime: string, data: Uint8Array, webview: IWebview, context: IChatOutputRenderContext, token: CancellationToken): Promise<void>;
}

export interface IChatOutputRenderContext {
	readonly codeBlockContext?: {
		readonly languageIdentifier: string;
	};
}

interface RegisterOptions {
	readonly extension?: {
		readonly id: ExtensionIdentifier;
		readonly location: URI;
	};
}

export const IChatOutputRendererService = createDecorator<IChatOutputRendererService>('chatOutputRendererService');

export interface IChatOutputRendererService {
	readonly _serviceBrand: undefined;

	registerRenderer(viewType: string, renderer: IChatOutputItemRenderer, options: RegisterOptions): IDisposable;

	hasCodeBlockRenderer(languageIdentifier: string): boolean;

	renderOutputPart(mime: string, data: Uint8Array, parent: HTMLElement, webviewOptions: RenderOutputPartWebviewOptions, token: CancellationToken): Promise<RenderedOutputPart>;

	renderCodeBlock(languageIdentifier: string, data: Uint8Array, parent: HTMLElement, webviewOptions: RenderCodeBlockWebviewOptions, token: CancellationToken): Promise<RenderedOutputPart>;
}

export interface RenderedOutputPart extends IDisposable {
	readonly onDidChangeHeight: Event<number>;
	readonly webview: IWebview;

	reinitialize(): void;
}

interface RenderOutputPartWebviewOptions {
	readonly title?: string;
	readonly webviewState?: string;
	readonly chatSessionResource?: URI;
}

interface RenderCodeBlockWebviewOptions extends RenderOutputPartWebviewOptions {
	readonly chatSessionResource: URI;
}

interface ContributionEntry {
	readonly mimes: readonly string[];
	readonly codeBlockLanguageIdentifiers: readonly string[];
}

interface RendererEntry {
	readonly viewType: string;
	readonly renderer: IChatOutputItemRenderer;
	readonly options: RegisterOptions;
}

export class ChatOutputRendererService extends Disposable implements IChatOutputRendererService {
	_serviceBrand: undefined;

	private readonly _originStore: ExtensionKeyedWebviewOriginStore;

	private readonly _contributions = new Map</*viewType*/ string, ContributionEntry>();

	private readonly _renderers = new Map</*viewType*/ string, RendererEntry>();

	constructor(
		@IContextKeyService private readonly _contextKeyService: IContextKeyService,
		@IExtensionService private readonly _extensionService: IExtensionService,
		@IWebviewService private readonly _webviewService: IWebviewService,
		@IChatWidgetService private readonly _chatWidgetService: IChatWidgetService,
		@IStorageService storageService: IStorageService,
	) {
		super();
		this._originStore = new ExtensionKeyedWebviewOriginStore('chatOutputRenderer.origins', storageService);

		this._register(chatOutputRenderContributionPoint.setHandler(extensions => {
			this.updateContributions(extensions);
		}));
	}

	registerRenderer(viewType: string, renderer: IChatOutputItemRenderer, options: RegisterOptions): IDisposable {
		this._renderers.set(viewType, { viewType, renderer, options });
		return {
			dispose: () => {
				this._renderers.delete(viewType);
			}
		};
	}

	hasCodeBlockRenderer(languageIdentifier: string): boolean {
		return Array.from(this._contributions.values()).some(value => value.codeBlockLanguageIdentifiers.some(identifier => equalsIgnoreCase(identifier, languageIdentifier)));
	}

	async renderOutputPart(mime: string, data: Uint8Array, parent: HTMLElement, webviewOptions: RenderOutputPartWebviewOptions, token: CancellationToken): Promise<RenderedOutputPart> {
		const rendererData = await this.getRendererForMime(mime, token);
		if (token.isCancellationRequested) {
			throw new CancellationError();
		}

		if (!rendererData) {
			throw new Error(`No renderer registered found for mime type: ${mime}`);
		}

		return this.doRenderOutputPart(rendererData, mime, data, {}, parent, webviewOptions, token);
	}

	async renderCodeBlock(languageIdentifier: string, data: Uint8Array, parent: HTMLElement, webviewOptions: RenderCodeBlockWebviewOptions, token: CancellationToken): Promise<RenderedOutputPart> {
		const rendererData = await this.getRendererForCodeBlock(languageIdentifier, token);
		if (token.isCancellationRequested) {
			throw new CancellationError();
		}

		if (!rendererData) {
			throw new Error(`No renderer registered found for code block language identifier: ${languageIdentifier}`);
		}

		return this.doRenderOutputPart(rendererData, 'text/x-vscode-chat-code-block', data, { codeBlockContext: { languageIdentifier } }, parent, webviewOptions, token);
	}

	private async doRenderOutputPart(rendererData: RendererEntry, mime: string, data: Uint8Array, context: IChatOutputRenderContext, parent: HTMLElement, webviewOptions: RenderOutputPartWebviewOptions, token: CancellationToken): Promise<RenderedOutputPart> {

		const store = new DisposableStore();

		const webview = store.add(this._webviewService.createWebviewElement({
			title: webviewOptions.title ?? '',
			origin: this.getOrigin(rendererData),
			providedViewType: rendererData.viewType,
			options: {
				enableFindWidget: false,
				purpose: WebviewContentPurpose.ChatOutputItem,
				tryRestoreScrollPosition: false,
			},
			contentOptions: {},
			extension: rendererData.options.extension ? rendererData.options.extension : undefined,
		}));
		webview.setContextKeyService(store.add(this._contextKeyService.createScoped(parent)));
		if (webviewOptions.chatSessionResource) {
			store.add(delegateWebviewScrollToChatWidget(webview, webviewOptions.chatSessionResource, this._chatWidgetService));
		}

		const onDidChangeHeight = store.add(new Emitter<number>());
		store.add(autorun(reader => {
			const height = reader.readObservable(webview.intrinsicContentSize);
			if (height) {
				onDidChangeHeight.fire(height.height);
				parent.style.height = `${height.height}px`;
			}
		}));

		if (webviewOptions.webviewState) {
			webview.state = webviewOptions.webviewState;
		}

		webview.mountTo(parent, getWindow(parent));
		await rendererData.renderer.renderOutputPart(mime, data, webview, context, token);

		return {
			get webview() { return webview; },
			onDidChangeHeight: onDidChangeHeight.event,
			dispose: () => {
				store.dispose();
			},
			reinitialize: () => {
				webview.reinitializeAfterDismount();
			},
		};
	}

	private getOrigin(rendererData: RendererEntry): string | undefined {
		return rendererData.options.extension ? this._originStore.getOrigin(rendererData.viewType, rendererData.options.extension.id) : undefined;
	}

	private async getRendererForMime(mime: string, token: CancellationToken): Promise<RendererEntry | undefined> {
		return this.getRenderer(value => value.mimes.some(m => matchesMimeType(m, [mime])), token);
	}

	private async getRendererForCodeBlock(languageIdentifier: string, token: CancellationToken): Promise<RendererEntry | undefined> {
		return this.getRenderer(value => value.codeBlockLanguageIdentifiers.some(identifier => equalsIgnoreCase(identifier, languageIdentifier)), token);
	}

	private async getRenderer(matches: (value: ContributionEntry) => boolean, token: CancellationToken): Promise<RendererEntry | undefined> {
		await raceCancellationError(this._extensionService.whenInstalledExtensionsRegistered(), token);
		for (const [id, value] of this._contributions) {
			if (matches(value)) {
				await raceCancellationError(this._extensionService.activateByEvent(`onChatOutputRenderer:${id}`), token);
				const rendererData = this._renderers.get(id);
				if (rendererData) {
					return rendererData;
				}
			}
		}

		return undefined;
	}

	private updateContributions(extensions: readonly IExtensionPointUser<readonly IChatOutputRendererContribution[]>[]) {
		this._contributions.clear();
		for (const extension of extensions) {
			if (!isProposedApiEnabled(extension.description, 'chatOutputRenderer')) {
				continue;
			}

			for (const contribution of extension.value) {
				if (this._contributions.has(contribution.viewType)) {
					extension.collector.error(`Chat output renderer with view type '${contribution.viewType}' already registered`);
					continue;
				}

				const mimeTypes = contribution.mimeTypes ?? [];
				const codeBlockLanguageIdentifiers = contribution.codeBlockLanguageIdentifiers ?? [];
				if (!mimeTypes.length && !codeBlockLanguageIdentifiers.length) {
					extension.collector.error(`Chat output renderer with view type '${contribution.viewType}' must specify at least one mime type or code block language identifier`);
					continue;
				}

				this._contributions.set(contribution.viewType, {
					mimes: mimeTypes,
					codeBlockLanguageIdentifiers,
				});
			}
		}
	}
}

/** How long a pause ends a wheel gesture that scrolled the content of a webview. */
const CONTENT_SCROLL_GESTURE_TIMEOUT_MS = 300;
/** How long after the content last scrolled the rest of a gesture can be trackpad inertia. */
const INERTIA_DETECTION_DELAY_MS = 400;
/** Inertia emits wheel events rapidly, so a short pause ends the gesture. */
const INERTIA_TIMEOUT_MS = 50;
/**
 * A gesture is taken to be inertia when it got slower from each of its most recent periods of this length to the
 * next. Its speed is taken over periods rather than from single wheel events, whose times and deltas are not exact
 * and which follow each other at a rate that depends on the display. It takes more than three periods to tell
 * slowing down steadily from slowing down once, which is part of two periods at most.
 */
const INERTIA_DECELERATION_PERIOD_MS = 50;
const INERTIA_DECELERATION_PERIODS = 4;
/** How much of its speed inertia keeps from one period to the next, at most. */
const INERTIA_DECELERATION_RATIO = 0.93;
/** How long a gesture is still taken to be inertia: the first wheel events of a new gesture are not always faster than inertia yet. */
const INERTIA_HOLD_MS = 150;
/** How much faster than inertia a wheel event must be to start a new gesture: as a ratio and, on top of it, in pixels per millisecond. */
const NEW_GESTURE_SPEED_RATIO = 1.25;
const NEW_GESTURE_SPEED_THRESHOLD = 0.5;

interface IWebviewContentScrollGestureState {
	/** When the content last scrolled. */
	contentScrolledAt: number;
	lastEventAt: number;
	/** When a wheel event last had a delta: the next delta took the time since then. */
	lastDeltaAt: number;
	expiresAt: number;
	/** Until when the gesture is taken to be inertia, and at which signed speed in pixels per millisecond. */
	inertia: { readonly until: number; readonly speed: number } | undefined;
	/** The most recent wheel events with a delta, and the time that each delta took. */
	readonly deltas: { readonly time: number; readonly deltaY: number; readonly elapsed: number }[];
}

/**
 * Tells whether wheel events in a webview belong to a gesture that scrolls the content of the webview. As in a
 * browser, such a gesture keeps belonging to the content when it reaches the end of the content, until a pause
 * or, during trackpad inertia, a wheel event that is faster again starts a new gesture.
 *
 * Time alone does not tell inertia from input that goes on at the end of the content: inertia slows down
 * steadily, which is what the most recent wheel events are checked for. Without that, only a pause starts a
 * new gesture.
 */
class WebviewContentScrollGesture {

	private state: IWebviewContentScrollGestureState | undefined;

	/**
	 * @returns Whether the wheel event belongs to a gesture that scrolls the content.
	 */
	accept(e: IWebviewWheelEvent): boolean {
		const now = e.timeStamp;
		if (this.state && now < this.state.lastEventAt) {
			// Time does not go backwards within a gesture.
			this.state = undefined;
		}

		if (e.scrollsContent) {
			if (!this.state || now >= this.state.expiresAt) {
				this.state = { contentScrolledAt: now, lastEventAt: now, lastDeltaAt: now, expiresAt: now, inertia: undefined, deltas: [] };
			}
			this.state.contentScrolledAt = now;
			this.state.expiresAt = now + CONTENT_SCROLL_GESTURE_TIMEOUT_MS;
			this.state.inertia = undefined;
			this.record(this.state, e);
			return true;
		}
		if (!this.state) {
			return false;
		}

		if (now - this.state.contentScrolledAt > INERTIA_DETECTION_DELAY_MS) {
			const speed = this.getDeceleratingSpeed(this.state, now);
			if (speed !== undefined) {
				this.state.inertia = { until: now + INERTIA_HOLD_MS, speed };
			}
		}
		const inertia = this.state.inertia && now <= this.state.inertia.until ? this.state.inertia : undefined;
		const speed = this.getSpeed(this.state, e);
		const isNewGesture = !!inertia && speed !== undefined && this.isFaster(speed, inertia.speed);
		if (now >= this.state.expiresAt || isNewGesture) {
			this.state = undefined;
			return false;
		}

		this.state.expiresAt = now + (inertia ? INERTIA_TIMEOUT_MS : CONTENT_SCROLL_GESTURE_TIMEOUT_MS);
		this.record(this.state, e);
		return true;
	}

	/**
	 * The signed speed of a wheel event and the one before it, as a single wheel event that follows another one
	 * closely seems to be faster than it is.
	 */
	private getSpeed(state: IWebviewContentScrollGestureState, e: IWebviewWheelEvent): number | undefined {
		const elapsed = e.timeStamp - state.lastDeltaAt;
		if (e.deltaY === 0 || elapsed <= 0) {
			return undefined;
		}
		const previous = state.deltas.at(-1);
		return previous && Math.sign(previous.deltaY) === Math.sign(e.deltaY)
			? (e.deltaY + previous.deltaY) / (elapsed + previous.elapsed)
			: e.deltaY / elapsed;
	}

	/**
	 * Inertia can emit wheel events without a delta and several wheel events can share a time, neither of which
	 * says anything about the speed of the gesture.
	 */
	private record(state: IWebviewContentScrollGestureState, e: IWebviewWheelEvent): void {
		const now = e.timeStamp;
		state.lastEventAt = now;
		if (e.deltaY === 0) {
			return;
		}
		const elapsed = now - state.lastDeltaAt;
		state.lastDeltaAt = now;
		if (elapsed > 0) {
			state.deltas.push({ time: now, deltaY: e.deltaY, elapsed });
		}
		while (state.deltas.length && state.deltas[0].time <= now - INERTIA_DECELERATION_PERIOD_MS * INERTIA_DECELERATION_PERIODS) {
			state.deltas.shift();
		}
	}

	/**
	 * The signed speed of the most recent period before a time, if the gesture kept its direction and got slower
	 * from each of the most recent periods to the next.
	 */
	private getDeceleratingSpeed(state: IWebviewContentScrollGestureState, now: number): number | undefined {
		const periods = Array.from({ length: INERTIA_DECELERATION_PERIODS }, () => ({ deltaY: 0, elapsed: 0 }));
		for (const delta of state.deltas) {
			// The most recent period comes last.
			const period = periods[INERTIA_DECELERATION_PERIODS - 1 - Math.floor((now - delta.time) / INERTIA_DECELERATION_PERIOD_MS)];
			if (period) {
				period.deltaY += delta.deltaY;
				period.elapsed += delta.elapsed;
			}
		}
		if (periods.some(period => period.elapsed === 0)) {
			return undefined;
		}

		const speeds = periods.map(period => period.deltaY / period.elapsed);
		for (let i = 1; i < speeds.length; i++) {
			if (Math.sign(speeds[i]) !== Math.sign(speeds[0]) || Math.abs(speeds[i]) > Math.abs(speeds[i - 1]) * INERTIA_DECELERATION_RATIO) {
				return undefined;
			}
		}
		return speeds[speeds.length - 1];
	}

	/**
	 * Whether a wheel event is faster than inertia by more than inertia varies, or goes the other way.
	 */
	private isFaster(speed: number, inertiaSpeed: number): boolean {
		return Math.sign(speed) === Math.sign(inertiaSpeed)
			? Math.abs(speed) > Math.abs(inertiaSpeed) * NEW_GESTURE_SPEED_RATIO + NEW_GESTURE_SPEED_THRESHOLD
			: Math.abs(speed) > NEW_GESTURE_SPEED_THRESHOLD;
	}
}

/**
 * Scrolls the chat widget for wheel events in a webview, except for those of a gesture that scrolls the content
 * of the webview.
 */
export function delegateWebviewScrollToChatWidget(webview: IWebview, chatSessionResource: URI, chatWidgetService: IChatWidgetService): IDisposable {
	const contentGesture = new WebviewContentScrollGesture();

	return webview.onDidWheel(e => {
		if (contentGesture.accept(e)) {
			return;
		}
		chatWidgetService.getWidgetBySessionResource(chatSessionResource)?.delegateScrollFromMouseWheelEvent({
			...e,
			preventDefault: () => { },
			stopPropagation: () => { }
		});
	});
}

const chatOutputRendererContributionSchema = {
	type: 'object',
	additionalProperties: false,
	required: ['viewType'],
	properties: {
		viewType: {
			type: 'string',
			description: nls.localize('chatOutputRenderer.viewType', 'Unique identifier for the renderer.'),
		},
		mimeTypes: {
			type: 'array',
			description: nls.localize('chatOutputRenderer.mimeTypes', 'MIME types that this renderer can handle'),
			uniqueItems: true,
			items: {
				type: 'string'
			}
		},
		codeBlockLanguageIdentifiers: {
			type: 'array',
			description: nls.localize('chatOutputRenderer.codeBlockLanguageIdentifiers', 'Code block language identifiers that this renderer can handle'),
			uniqueItems: true,
			items: {
				type: 'string'
			}
		}
	}
} as const satisfies IJSONSchema;

type IChatOutputRendererContribution = TypeFromJsonSchema<typeof chatOutputRendererContributionSchema>;

const chatOutputRenderContributionPoint = ExtensionsRegistry.registerExtensionPoint<IChatOutputRendererContribution[]>({
	extensionPoint: 'chatOutputRenderers',
	activationEventsGenerator: function* (contributions) {
		for (const contrib of contributions) {
			yield `onChatOutputRenderer:${contrib.viewType}`;
		}
	},
	jsonSchema: {
		description: nls.localize('vscode.extension.contributes.chatOutputRenderer', 'Contributes a renderer for specific MIME types and code block language identifiers in chat outputs'),
		type: 'array',
		items: chatOutputRendererContributionSchema,
	}
});

