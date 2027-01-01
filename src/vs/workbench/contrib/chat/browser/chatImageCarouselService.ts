/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { getActiveWindow } from '../../../../base/browser/dom.js';
import { renderAsPlaintext } from '../../../../base/browser/markdownRenderer.js';
import { IMarkdownString } from '../../../../base/common/htmlContent.js';
import { stripIcons } from '../../../../base/common/iconLabels.js';
import { getMediaMime } from '../../../../base/common/mime.js';
import { Schemas } from '../../../../base/common/network.js';
import { basename } from '../../../../base/common/resources.js';
import { escapeRegExpCharacters } from '../../../../base/common/strings.js';
import { URI } from '../../../../base/common/uri.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { localize } from '../../../../nls.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import type { IImageCarouselMarkUp } from '../../imageCarousel/browser/imageCarouselTypes.js';
import { OPEN_IMAGE_CAROUSEL_COMMAND_ID } from '../../imageCarousel/browser/imageCarouselCommand.js';
import { getAttachmentLabel, getAttachmentMention, isStandaloneAttachmentMention } from '../common/attachments/chatInlineAttachments.js';
import type { IChatRequestVariableEntry } from '../common/attachments/chatVariableEntries.js';
import { extractImagesFromChatRequest, extractImagesFromChatResponse, extractImagesFromChatVariables, getChatImageResourceComparisonKey, IChatExtractedImage } from '../common/chatImageExtraction.js';
import { IChatSessionsService } from '../common/chatSessionsService.js';
import { IChatRequestViewModel, IChatResponseViewModel, isRequestVM, isResponseVM } from '../common/model/chatViewModel.js';
import { IChatWidgetService } from './chat.js';
import { ChatAttachmentModel } from './attachments/chatAttachmentModel.js';
import { IChatAttachmentWidgetRegistry, IChatImageAttachmentEditor } from './attachments/chatAttachmentWidgetRegistry.js';

export const IChatImageCarouselService = createDecorator<IChatImageCarouselService>('chatImageCarouselService');

export interface IChatImageCarouselOptions {
	readonly preferCurrentInput?: boolean;
	readonly sessionResource?: URI;
	/** Input from a composer that is not registered with the chat widget service. */
	readonly currentInput?: { readonly text: string; readonly attachments: readonly IChatRequestVariableEntry[] };
	readonly additionalImages?: readonly { readonly uri: URI; readonly mimeType: string; readonly name?: string }[];
	/** Include chat history and current input alongside the explicit images. Defaults to true. */
	readonly includeChatImages?: boolean;
	/** Identifies the clicked image when its resource does not, like an image that a response shows (see `getChatMarkdownImageId`). */
	readonly imageId?: string;
}

export interface IChatImageCarouselService {
	readonly _serviceBrand: undefined;

	/**
	 * Opens the image carousel for the given resource URI, collecting all images
	 * from the specified chat, or the focused widget, to populate the carousel.
	 *
	 * @param resource The URI of the clicked image to start the carousel at.
	 * @param data Optional raw image data (e.g. for input attachment images that are Uint8Arrays).
	 */
	openCarouselAtResource(resource: URI, data?: Uint8Array, options?: IChatImageCarouselOptions): Promise<void>;
}

//#region Carousel data types

export interface ICarouselImage {
	readonly id: string;
	readonly name: string;
	readonly mimeType: string;
	readonly data?: Uint8Array;
	readonly uri?: URI;
	readonly caption?: string;
	/** Shows a markup of the image, see the Images Preview's `ICarouselImage.markUp`. */
	readonly markUp?: (container: HTMLElement) => IImageCarouselMarkUp;
}

export interface ICarouselSection {
	readonly title: string;
	readonly images: ICarouselImage[];
}

export interface ICarouselCollectionArgs {
	readonly collection: {
		readonly id: string;
		readonly title: string;
		readonly sections: ICarouselSection[];
	};
	readonly startIndex: number;
}

export interface ICarouselSingleImageArgs {
	readonly name: string;
	readonly mimeType: string;
	readonly data: Uint8Array;
	readonly title: string;
}

//#endregion

//#region Testable helper functions

/**
 * Collects all carousel image sections from chat items.
 * Each request/response pair with images becomes one section containing
 * user attachment images, tool invocation images, inline reference images,
 * and response Markdown images resolved with {@link resolveImageUri}.
 */
export async function collectCarouselSections(
	items: (IChatRequestViewModel | IChatResponseViewModel)[],
	readFile: (uri: URI) => Promise<Uint8Array>,
	currentInput?: IChatImageCarouselOptions['currentInput'],
	resolveImageUri?: (sessionResource: URI, href: string) => string,
): Promise<ICarouselSection[]> {
	const sections: ICarouselSection[] = [];

	// Build a map from request id to request VM for pairing
	const requestMap = new Map<string, IChatRequestViewModel>();
	for (const item of items) {
		if (isRequestVM(item)) {
			requestMap.set(item.id, item);
		}
	}

	for (const item of items) {
		if (!isResponseVM(item)) {
			continue;
		}

		const { title: extractedTitle, images: responseImages } = await extractImagesFromChatResponse(item, async uri => VSBuffer.wrap(await readFile(uri)), resolveImageUri);

		// Also collect images from the corresponding user request
		const request = requestMap.get(item.requestId);
		const requestImages = request ? extractImagesFromChatRequest(request) : [];

		const allImages = [...requestImages, ...responseImages];
		const dedupedImages = deduplicateConsecutiveImages(allImages);
		if (dedupedImages.length > 0) {
			sections.push({
				title: request?.messageText ?? extractedTitle,
				images: dedupedImages.map(image => toCarouselImage(image, requestImages.includes(image)))
			});
		}
	}

	// Handle requests that have no response yet (e.g. pending requests with image attachments)
	const respondedRequestIds = new Set(
		items.filter(isResponseVM).map(r => r.requestId)
	);
	for (const item of items) {
		if (!isRequestVM(item) || respondedRequestIds.has(item.id)) {
			continue;
		}
		const requestImages = extractImagesFromChatRequest(item);
		const dedupedImages = deduplicateConsecutiveImages(requestImages);
		if (dedupedImages.length > 0) {
			sections.push({
				title: item.messageText,
				images: dedupedImages.map(image => toCarouselImage(image, true))
			});
		}
	}

	if (currentInput) {
		const inputImages = deduplicateConsecutiveImages(extractImagesFromChatVariables(currentInput.attachments));
		if (inputImages.length > 0) {
			const labels = new Map<string, string>();
			for (const attachment of currentInput.attachments) {
				const mention = getAttachmentMention(attachment.name);
				if (!labels.has(mention)) {
					labels.set(mention, getAttachmentLabel(attachment));
				}
			}
			const pattern = [...labels.keys()].sort((a, b) => b.length - a.length).map(escapeRegExpCharacters).join('|');
			const title = currentInput.text.trim().replace(new RegExp(pattern, 'g'), (mention, offset: number, text: string) =>
				isStandaloneAttachmentMention(text, offset, offset + mention.length) ? labels.get(mention)! : mention);
			sections.push({
				title: title || localize('chatImageCarousel.currentInput', "Current Input"),
				images: inputImages.map(image => toCarouselImage(image, true))
			});
		}
	}

	return sections;
}

function toCarouselImage({ uri, name, mimeType, data, caption, carouselId }: IChatExtractedImage, isAttachment: boolean): ICarouselImage {
	return {
		id: carouselId ?? uri.toString(), name, mimeType,
		...(data ? { data: data.buffer } : {}),
		...(!data || isAttachment && uri.scheme !== Schemas.data ? { uri } : {}),
		caption: toCaptionText(caption),
	};
}

/**
 * Converts an extracted image caption to plain display text, stripping
 * Markdown syntax (e.g. "Viewed image [](file:///path/img.png)" becomes
 * "Viewed image img.png") the same way chat renders tool invocation messages.
 */
function toCaptionText(caption: string | IMarkdownString | undefined): string | undefined {
	if (caption === undefined) {
		return undefined;
	}
	return typeof caption === 'string' ? caption : stripIcons(renderAsPlaintext(caption, { useLinkFormatter: true }));
}

/**
 * Removes consecutive images with the same identity, keeping only the first occurrence
 * of each run of duplicates.
 */
function deduplicateConsecutiveImages(images: IChatExtractedImage[]): IChatExtractedImage[] {
	const getKey = (image: IChatExtractedImage) => image.carouselId ?? getChatImageResourceComparisonKey(image.uri);
	return images.filter((img, index) => {
		if (index === 0) {
			return true;
		}
		return getKey(images[index - 1]) !== getKey(img);
	});
}

/**
 * Finds the global index of the clicked image across all carousel sections.
 * Tries URI string match, then parsed URI equality, then data buffer equality.
 */
export function findClickedImageIndex(
	sections: ICarouselSection[],
	resource: URI,
	data?: Uint8Array,
	preferredSectionIndex?: number,
): number {
	if (preferredSectionIndex !== undefined && preferredSectionIndex >= 0 && preferredSectionIndex < sections.length) {
		const preferredSection = sections[preferredSectionIndex];
		const uriIndex = findImageInListByUri(preferredSection.images, resource);
		const localIndex = uriIndex >= 0 ? uriIndex : (data ? findImageInListByData(preferredSection.images, data) : -1);
		if (localIndex >= 0) {
			return sections.slice(0, preferredSectionIndex).reduce((total, section) => total + section.images.length, 0) + localIndex;
		}
	}

	let globalOffset = 0;

	for (const section of sections) {
		const localIndex = findImageInListByUri(section.images, resource);
		if (localIndex >= 0) {
			return globalOffset + localIndex;
		}
		globalOffset += section.images.length;
	}

	if (!data) {
		return -1;
	}

	globalOffset = 0;
	for (const section of sections) {
		const localIndex = findImageInListByData(section.images, data);
		if (localIndex >= 0) {
			return globalOffset + localIndex;
		}
		globalOffset += section.images.length;
	}

	return -1;
}

function findImageInListByUri(
	images: ICarouselImage[],
	resource: URI,
): number {
	// Try matching by URI string (for inline references and tool images with URIs)
	const uriStr = resource.toString();
	const byUri = images.findIndex(img => img.id === uriStr);
	if (byUri >= 0) {
		return byUri;
	}

	// Try matching by parsed URI equality (for tool invocation images with generated URIs)
	const byParsedUri = images.findIndex(img => {
		try {
			return getChatImageResourceComparisonKey(URI.parse(img.id)) === getChatImageResourceComparisonKey(resource);
		} catch {
			return false;
		}
	});
	if (byParsedUri >= 0) {
		return byParsedUri;
	}

	return -1;
}

function findImageInListByData(images: ICarouselImage[], data: Uint8Array): number {
	const wrapped = VSBuffer.wrap(data);
	return images.findIndex(img => img.data && VSBuffer.wrap(img.data).equals(wrapped));
}

/**
 * Builds the collection arguments for the carousel command.
 */
export function buildCollectionArgs(
	sections: ICarouselSection[],
	clickedGlobalIndex: number,
	sessionResource: URI,
): ICarouselCollectionArgs {
	const collectionId = sessionResource.toString() + '_carousel';
	const defaultTitle = localize('chatImageCarousel.allImages', "Conversation Images");
	return {
		collection: {
			id: collectionId,
			title: sections.length === 1
				? (sections[0].title || defaultTitle)
				: defaultTitle,
			sections,
		},
		startIndex: clickedGlobalIndex,
	};
}

/**
 * Builds the single-image arguments for the carousel command.
 */
export function buildSingleImageArgs(resource: URI, data: Uint8Array): ICarouselSingleImageArgs {
	let name = resource.path.split('/').pop() ?? 'image';
	try {
		name = decodeURIComponent(name);
	} catch {
		// keep raw segment if it isn't valid percent-encoding
	}
	const mimeType = getMediaMime(resource.path) ?? getMediaMime(name) ?? 'image/png';
	return { name, mimeType, data, title: name };
}

//#endregion

export class ChatImageCarouselService implements IChatImageCarouselService {

	declare readonly _serviceBrand: undefined;

	constructor(
		@IChatWidgetService private readonly chatWidgetService: IChatWidgetService,
		@ICommandService private readonly commandService: ICommandService,
		@IFileService private readonly fileService: IFileService,
		@IChatSessionsService private readonly chatSessionsService: IChatSessionsService,
		@IChatAttachmentWidgetRegistry private readonly attachmentWidgetRegistry: IChatAttachmentWidgetRegistry,
	) { }

	async openCarouselAtResource(resource: URI, data?: Uint8Array, options?: IChatImageCarouselOptions): Promise<void> {
		// Collecting images can take long enough for another window to gain focus.
		const windowId = getActiveWindow().vscodeWindowId;
		const widget = options?.includeChatImages === false ? undefined : options?.sessionResource ? this.chatWidgetService.getWidgetBySessionResource(options.sessionResource) : options?.currentInput ? undefined : this.chatWidgetService.lastFocusedWidget;
		const items = widget?.viewModel?.getItems().filter(
			(item): item is IChatRequestViewModel | IChatResponseViewModel => isRequestVM(item) || isResponseVM(item)
		) ?? [];
		const readFile = async (uri: URI) => (await this.fileService.readFile(uri)).value.buffer;
		const sections = await collectCarouselSections(items, readFile, undefined, (sessionResource, href) => this.chatSessionsService.resolveChatResponseUri(sessionResource, href, 'image'));
		const currentInput = options?.includeChatImages === false ? undefined : options?.currentInput ?? (widget ? {
			text: widget.getInput(),
			attachments: widget.attachmentModel.attachments,
		} : undefined);
		let currentInputSections = await collectCarouselSections([], readFile, currentInput);
		// The images of the widget's own input can be marked up, which keeps them attached with their changes.
		const attachmentModel = currentInput && !options?.currentInput ? widget?.attachmentModel : undefined;
		const imageEditor = this.attachmentWidgetRegistry.imageEditor;
		if (attachmentModel && currentInputSections.length > 0 && imageEditor) {
			currentInputSections = this.withMarkUp(currentInputSections, attachmentModel, imageEditor);
		}
		const preferredSectionIndex = options?.preferCurrentInput && currentInputSections.length > 0 ? sections.length : undefined;
		sections.push(...currentInputSections);
		const additionalImages = options?.additionalImages?.filter(image => findClickedImageIndex(sections, image.uri) < 0) ?? [];
		if (additionalImages.length > 0) {
			sections.push({
				title: localize('chatImageCarousel.artifacts', "Artifact Images"),
				images: additionalImages.map(image => ({ id: image.uri.toString(), name: image.name ?? basename(image.uri), mimeType: image.mimeType, uri: image.uri })),
			});
		}
		const clickedById = options?.imageId === undefined ? -1 : sections.flatMap(section => section.images).findIndex(image => image.id === options.imageId);
		const clickedGlobalIndex = clickedById >= 0 ? clickedById : findClickedImageIndex(sections, resource, data, preferredSectionIndex);

		const args = clickedGlobalIndex === -1 || sections.length === 0
			? buildSingleImageArgs(resource, data ?? await readFile(resource))
			: buildCollectionArgs(sections, clickedGlobalIndex, options?.sessionResource ?? widget?.viewModel?.sessionResource ?? resource);
		await this.commandService.executeCommand(OPEN_IMAGE_CAROUSEL_COMMAND_ID, args, windowId);
	}

	/** Lets the user mark up the images of the input, which belong to the given attachments. */
	private withMarkUp(sections: readonly ICarouselSection[], attachmentModel: ChatAttachmentModel, imageEditor: IChatImageAttachmentEditor): ICarouselSection[] {
		const attachmentIds = new Map<string, string>();
		for (const attachment of attachmentModel.attachments) {
			const [image] = extractImagesFromChatVariables([attachment]);
			if (image && !attachmentIds.has(image.id)) {
				attachmentIds.set(image.id, attachment.id);
			}
		}
		return sections.map(section => ({
			...section,
			images: section.images.map(image => {
				const attachmentId = attachmentIds.get(image.id);
				return attachmentId === undefined ? image : { ...image, markUp: (container: HTMLElement) => imageEditor.createMarkUp(container, attachmentModel, attachmentId) };
			}),
		}));
	}

}
