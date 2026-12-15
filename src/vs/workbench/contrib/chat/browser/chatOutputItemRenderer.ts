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

/** How long a wheel gesture that scrolled the content of a webview keeps belonging to that content. */
const CONTENT_SCROLL_GESTURE_TIMEOUT_MS = 300;
/** How long after the content last scrolled the rest of a gesture is taken to be trackpad inertia. */
const INERTIA_DETECTION_DELAY_MS = 400;
/** Inertia emits wheel events rapidly, so a short pause ends the gesture. */
const INERTIA_TIMEOUT_MS = 50;
/** How much faster than the previous wheel event of inertia a wheel event must be to start a new gesture. */
const NEW_GESTURE_DELTA_THRESHOLD = 8;

/**
 * Scrolls the chat widget for wheel events in a webview, except for those of a gesture that scrolls the content
 * of the webview. As in a browser, such a gesture does not start to scroll the chat widget when it reaches the
 * end of the content: it takes a new gesture to scroll on from there.
 */
export function delegateWebviewScrollToChatWidget(webview: IWebview, chatSessionResource: URI, chatWidgetService: IChatWidgetService): IDisposable {
	let contentGesture: { readonly contentScrolledAt: number; expiresAt: number; previousDeltaY: number | undefined } | undefined;

	const isContentGesture = (e: IWebviewWheelEvent): boolean => {
		const now = Date.now();
		if (e.scrollsContent) {
			contentGesture = { contentScrolledAt: now, expiresAt: now + CONTENT_SCROLL_GESTURE_TIMEOUT_MS, previousDeltaY: undefined };
			return true;
		}
		if (!contentGesture) {
			return false;
		}

		const isInertia = now - contentGesture.contentScrolledAt > INERTIA_DETECTION_DELAY_MS;
		const previousDeltaY = contentGesture.previousDeltaY;
		const isNewGesture = isInertia && previousDeltaY !== undefined
			&& ((e.deltaY < 0 && e.deltaY < previousDeltaY - NEW_GESTURE_DELTA_THRESHOLD)
				|| (e.deltaY > 0 && e.deltaY > previousDeltaY + NEW_GESTURE_DELTA_THRESHOLD));
		if (now >= contentGesture.expiresAt || isNewGesture) {
			contentGesture = undefined;
			return false;
		}

		contentGesture.expiresAt = now + (isInertia ? INERTIA_TIMEOUT_MS : CONTENT_SCROLL_GESTURE_TIMEOUT_MS);
		// Inertia can emit a wheel event without a delta, which says nothing about its speed.
		if (e.deltaY !== 0) {
			contentGesture.previousDeltaY = e.deltaY;
		}
		return true;
	};

	return webview.onDidWheel(e => {
		if (isContentGesture(e)) {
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

