/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import { alert, status } from '../../../../../../../base/browser/ui/aria/aria.js';
import { CancellationToken } from '../../../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../../../base/common/codicons.js';
import { createStringDataTransferItem, IDataTransferFile, IDataTransferItem, IReadonlyVSDataTransfer, VSDataTransfer } from '../../../../../../../base/common/dataTransfer.js';
import { convertHtmlToMarkdown } from '../../../../../../../base/browser/htmlToMarkdown.js';
import { HierarchicalKind } from '../../../../../../../base/common/hierarchicalKind.js';
import { Disposable } from '../../../../../../../base/common/lifecycle.js';
import { revive } from '../../../../../../../base/common/marshalling.js';
import { Mimes } from '../../../../../../../base/common/mime.js';
import { Schemas } from '../../../../../../../base/common/network.js';
import { extname } from '../../../../../../../base/common/path.js';
import { basename, joinPath } from '../../../../../../../base/common/resources.js';
import { URI, UriComponents } from '../../../../../../../base/common/uri.js';
import { Position } from '../../../../../../../editor/common/core/position.js';
import { IRange, Range } from '../../../../../../../editor/common/core/range.js';
import { DocumentPasteContext, DocumentPasteEdit, DocumentPasteEditProvider, DocumentPasteEditsSession, DocumentPasteTriggerKind, SymbolKinds } from '../../../../../../../editor/common/languages.js';
import { ITextModel } from '../../../../../../../editor/common/model.js';
import { ILanguageFeaturesService } from '../../../../../../../editor/common/services/languageFeatures.js';
import { IModelService } from '../../../../../../../editor/common/services/model.js';
import { IOutlineModelService } from '../../../../../../../editor/contrib/documentSymbols/browser/outlineModel.js';
import { getDefinitionsAtPosition } from '../../../../../../../editor/contrib/gotoSymbol/browser/goToSymbol.js';
import { localize } from '../../../../../../../nls.js';
import { IEnvironmentService } from '../../../../../../../platform/environment/common/environment.js';
import { IFileService } from '../../../../../../../platform/files/common/files.js';
import { IInstantiationService } from '../../../../../../../platform/instantiation/common/instantiation.js';
import { IConfigurationService } from '../../../../../../../platform/configuration/common/configuration.js';
import { ILogService } from '../../../../../../../platform/log/common/log.js';
import { IExtensionService, isProposedApiEnabled } from '../../../../../../services/extensions/common/extensions.js';
import { IChatRequestPasteVariableEntry, IChatRequestVariableEntry, isImageVariableEntry, toPasteVariableEntry, ChatPasteAttachmentMetadata } from '../../../../common/attachments/chatVariableEntries.js';
import { chatVariableLeader } from '../../../../common/requestParser/chatParserTypes.js';
import { IDynamicVariable } from '../../../../common/attachments/chatVariables.js';
import { fromRelativeRange } from '../../../../common/attachments/chatInlineAttachments.js';
import { IChatPasteTarget, IChatPasteTargetService } from '../../../chat.js';
import { getAddedImageIds, IChatUserImageAttachmentService } from '../../../attachments/chatUserImageAttachments.js';
import { chatInputSchemes, isChatInputModel, ChatConfiguration } from '../../../../common/constants.js';
import { cleanupOldImages, createFileForMedia, resizeImage } from '../../../chatImageUtils.js';

const COPY_MIME_TYPES = 'application/vnd.code.additional-editor-data';
export const pastedTextArtifactDefaultMinLength = 10000;
export const CHAT_ATTACHMENT_MIME_TYPE = 'application/vnd.chat.attachment+json';
const GITHUB_ISSUE_OR_PULL_REQUEST_URL_PATTERN = /\bhttps?:\/\/(?:www\.)?github\.com\/(?<owner>[\w.-]+)\/(?<repo>[\w.-]+)\/(?<kind>issues|pull)\/(?<number>\d+)(?![\w-])/gi;
interface SerializedCopyData {
	readonly uri: UriComponents;
	readonly range: IRange;
}

interface ResolvedSymbolReference {
	id: string;
	fullName: string;
	data: {
		uri: URI;
		range: IRange;
	};
	icon: IDynamicVariable['icon'];
}

export class PasteImageProvider implements DocumentPasteEditProvider {
	private readonly imagesFolder: URI;

	public readonly kind = new HierarchicalKind('chat.attach.image');
	public readonly providedPasteEditKinds = [this.kind];

	public readonly copyMimeTypes = [];
	public readonly pasteMimeTypes = ['image/*'];

	constructor(
		private readonly pasteTargetService: IChatPasteTargetService,
		private readonly extensionService: IExtensionService,
		private readonly userImageAttachmentService: IChatUserImageAttachmentService,
		@IFileService private readonly fileService: IFileService,
		@IEnvironmentService private readonly environmentService: IEnvironmentService,
		@ILogService private readonly logService: ILogService,
	) {
		this.imagesFolder = joinPath(this.environmentService.workspaceStorageHome, 'vscode-chat-images');
		cleanupOldImages(this.fileService, this.logService, this.imagesFolder,);
	}

	async provideDocumentPasteEdits(model: ITextModel, ranges: readonly IRange[], dataTransfer: IReadonlyVSDataTransfer, context: DocumentPasteContext, token: CancellationToken): Promise<DocumentPasteEditsSession | undefined> {
		if (!this.extensionService.extensions.some(ext => isProposedApiEnabled(ext, 'chatReferenceBinaryData'))) {
			return;
		}

		const supportedMimeTypes = [
			'image/png',
			'image/jpeg',
			'image/jpg',
			'image/bmp',
			'image/gif',
			'image/tiff'
		];

		let mimeType: string | undefined;
		let imageItem: IDataTransferItem | undefined;

		// Find the first matching image type in the dataTransfer
		for (const type of supportedMimeTypes) {
			imageItem = dataTransfer.get(type);
			if (imageItem) {
				mimeType = type;
				break;
			}
		}

		if (!imageItem || !mimeType) {
			return;
		}
		const imageFile = imageItem.asFile();
		const currClipboard = await imageFile?.data();
		if (token.isCancellationRequested || !currClipboard) {
			return;
		}

		const target = this.pasteTargetService.getTarget(model.uri);
		if (!target) {
			return;
		}

		const tempDisplayName = getPastedImageName(imageFile, target.attachments.map(attachment => attachment.name));

		const fileReference = await createFileForMedia(this.fileService, this.imagesFolder, currClipboard, mimeType);
		if (token.isCancellationRequested || !fileReference) {
			return;
		}

		const scaledImageData = await resizeImage(currClipboard);
		if (token.isCancellationRequested || !scaledImageData) {
			return;
		}

		const scaledImageContext = await getImageAttachContext(scaledImageData, mimeType, token, tempDisplayName, fileReference);
		if (token.isCancellationRequested || !scaledImageContext) {
			return;
		}

		// Make sure to attach only new contexts
		const currentContextIds = new Set(target.attachments.map(attachment => attachment.id));
		if (currentContextIds.has(scaledImageContext.id)) {
			return;
		}

		const edit = createCustomPasteEdit(model, [scaledImageContext], mimeType, this.kind, localize('pastedImageAttachment', 'Pasted Image Attachment'), this.pasteTargetService, {
			onDidAttachImages: attachmentIds => this.userImageAttachmentService.didAttachImages({ inputUri: model.uri, attachmentIds, gesture: 'paste' }),
		});
		return createEditSession(edit);
	}
}

/**
 * Names a pasted image after the file it was pasted from (e.g. a file copied in the OS file
 * manager or a screenshot tool that saves to disk), or "Pasted Image" for raw clipboard data.
 * A counter before the extension keeps the name unique among the existing attachments.
 */
export function getPastedImageName(file: IDataTransferFile | undefined, existingNames: readonly string[]): string {
	// Raw clipboard images have a generic name such as "image.png" and no uri. Use the name rather than
	// the uri's basename: the uri is parsed from a native path, so it breaks on Windows paths and on '#'.
	const fileName = file?.uri ? file.name : '';
	const baseName = fileName || localize('pastedImageName', 'Pasted Image');
	const extension = extname(fileName);
	const stem = baseName.slice(0, baseName.length - extension.length);

	let candidate = baseName;
	for (let counter = 2; existingNames.includes(candidate); counter++) {
		candidate = `${stem} ${counter}${extension}`;
	}
	return candidate;
}

async function getImageAttachContext(data: Uint8Array, mimeType: string, token: CancellationToken, displayName: string, resource: URI): Promise<IChatRequestVariableEntry | undefined> {
	const imageHash = await imageToHash(data);
	if (token.isCancellationRequested) {
		return undefined;
	}

	return {
		kind: 'image',
		value: data,
		id: imageHash,
		name: displayName,
		icon: Codicon.fileMedia,
		mimeType,
		isPasted: true,
		references: [{ reference: resource, kind: 'reference' }]
	};
}

export async function imageToHash(data: Uint8Array): Promise<string> {
	const hashBuffer = await crypto.subtle.digest('SHA-256', data);
	const hashArray = Array.from(new Uint8Array(hashBuffer));
	return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
}

export function isImage(array: Uint8Array): boolean {
	if (array.length < 4) {
		return false;
	}

	// Magic numbers (identification bytes) for various image formats
	const identifier: { [key: string]: number[] } = {
		png: [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A],
		jpeg: [0xFF, 0xD8, 0xFF],
		bmp: [0x42, 0x4D],
		gif: [0x47, 0x49, 0x46, 0x38],
		tiff: [0x49, 0x49, 0x2A, 0x00]
	};

	return Object.values(identifier).some((signature) =>
		signature.every((byte, index) => array[index] === byte)
	);
}

export class CopyTextProvider implements DocumentPasteEditProvider {
	public readonly providedPasteEditKinds = [];
	public readonly copyMimeTypes = [COPY_MIME_TYPES];
	public readonly pasteMimeTypes = [];

	constructor(
		@IModelService private readonly modelService: IModelService,
		@ILanguageFeaturesService private readonly languageFeaturesService: ILanguageFeaturesService,
		@IOutlineModelService private readonly outlineModelService: IOutlineModelService,
	) { }

	async prepareDocumentPaste(model: ITextModel, ranges: readonly IRange[], dataTransfer: IReadonlyVSDataTransfer, token: CancellationToken): Promise<undefined | IReadonlyVSDataTransfer> {
		if (isChatInputModel(model.uri)) {
			return;
		}

		const customDataTransfer = new VSDataTransfer();
		const data: SerializedCopyData = { range: ranges[0], uri: model.uri.toJSON() };
		customDataTransfer.append(COPY_MIME_TYPES, createStringDataTransferItem(JSON.stringify(data)));

		const text = dataTransfer.get(Mimes.text);
		if (text && ranges.length) {
			void this.primeSymbolReferenceCache(model, ranges[0], text, token);
		}

		return customDataTransfer;
	}

	private async primeSymbolReferenceCache(model: ITextModel, range: IRange, textItem: IDataTransferItem, token: CancellationToken): Promise<void> {
		const copiedText = model.getValueInRange(range);
		if (range.startLineNumber !== range.endLineNumber) {
			return;
		}

		if (token.isCancellationRequested || !identifierPattern.test(copiedText)) {
			return;
		}

		cacheSymbolReference(model.uri, range, copiedText, resolveSymbolReference(
			this.modelService,
			this.languageFeaturesService,
			this.outlineModelService,
			model.uri,
			range,
			copiedText,
			token,
		));
	}
}

class CopyAttachmentsProvider implements DocumentPasteEditProvider {

	public readonly kind = new HierarchicalKind('chat.attach.attachments');
	public readonly providedPasteEditKinds = [this.kind];

	public readonly copyMimeTypes = [CHAT_ATTACHMENT_MIME_TYPE];
	public readonly pasteMimeTypes = [CHAT_ATTACHMENT_MIME_TYPE];

	constructor(
		@IChatPasteTargetService private readonly pasteTargetService: IChatPasteTargetService,
	) { }

	async prepareDocumentPaste(model: ITextModel, _ranges: readonly IRange[], _dataTransfer: IReadonlyVSDataTransfer, _token: CancellationToken): Promise<undefined | IReadonlyVSDataTransfer> {

		const target = this.pasteTargetService.getTarget(model.uri);
		if (!target) {
			return undefined;
		}

		// A copy with inline attachment pills carries references relative to the copied
		// prompt text, which is what the clipboard receives, so they apply wherever it is pasted.
		const copiedInlinePrompt = target.getCopiedInlinePrompt?.(_ranges);
		const dynamicVariables = copiedInlinePrompt?.references ?? target.inlineReferences;
		const referencedIds = new Set(dynamicVariables.map(variable => variable.id));
		// A ranged attachment whose reference is not carried along would be pruned
		// as an orphan by the receiving input, so send it as a plain attachment.
		// Attachments shown inline only go along with their pills.
		const attachments = target.attachments
			.filter(attachment => !copiedInlinePrompt?.excludedAttachmentIds.has(attachment.id))
			.map(attachment => attachment.range && !referencedIds.has(attachment.id) ? { ...attachment, range: undefined } : attachment);

		if (attachments.length === 0 && dynamicVariables.length === 0) {
			return undefined;
		}

		const result = new VSDataTransfer();
		result.append(CHAT_ATTACHMENT_MIME_TYPE, createStringDataTransferItem(JSON.stringify(copiedInlinePrompt ? { attachments, dynamicVariables, relativeReferences: true } : { attachments, dynamicVariables })));
		return result;
	}

	async provideDocumentPasteEdits(model: ITextModel, _ranges: readonly IRange[], dataTransfer: IReadonlyVSDataTransfer, _context: DocumentPasteContext, token: CancellationToken): Promise<DocumentPasteEditsSession | undefined> {

		const target = this.pasteTargetService.getTarget(model.uri);
		if (!target) {
			return undefined;
		}

		const text = dataTransfer.get(Mimes.text);
		const data = dataTransfer.get(CHAT_ATTACHMENT_MIME_TYPE);
		const rawData = await data?.asString();
		const textdata = await text?.asString();

		if (textdata === undefined || rawData === undefined) {
			return;
		}

		if (token.isCancellationRequested) {
			return;
		}

		let pastedData: { attachments: IChatRequestVariableEntry[]; dynamicVariables: IDynamicVariable[]; relativeReferences?: boolean } | undefined;
		try {
			pastedData = revive(JSON.parse(rawData));
		} catch {
			//
		}

		if (!Array.isArray(pastedData?.attachments) && !Array.isArray(pastedData?.dynamicVariables)) {
			return;
		}

		// References relative to the pasted text start where it is inserted.
		const pasteStart = _ranges.length === 1 ? Range.lift(_ranges[0]).getStartPosition() : undefined;
		const dynamicVariables = !pastedData.relativeReferences
			? pastedData.dynamicVariables
			: pasteStart
				? pastedData.dynamicVariables.map(variable => ({ ...variable, range: fromRelativeRange(variable.range, pasteStart) }))
				: [];

		const edit: DocumentPasteEdit = {
			insertText: textdata,
			title: localize('pastedChatAttachments', 'Insert Prompt & Attachments'),
			kind: this.kind,
			handledMimeType: CHAT_ATTACHMENT_MIME_TYPE,
			additionalEdit: {
				edits: []
			}
		};

		// Attachments that a copy of inline attachment pills brings along, but that the input already has, stay on undo.
		const existingIds = pastedData.relativeReferences ? new Set(target.attachments.map(attachment => attachment.id)) : undefined;
		edit.additionalEdit?.edits.push({
			resource: model.uri,
			redo: () => {
				target.addAttachments(pastedData.attachments);
				for (const dynamicVariable of dynamicVariables) {
					target.addInlineReference(dynamicVariable);
				}
			},
			undo: () => {
				target.removeAttachments(pastedData.attachments.map(c => c.id).filter(id => !existingIds?.has(id)));
			}
		});

		return createEditSession(edit);
	}
}

export function getGitHubIssueOrPullRequestAttachments(input: string, metadata?: Record<string, unknown>): readonly IChatRequestVariableEntry[] {
	const attachments: IChatRequestVariableEntry[] = [];
	const ids = new Set<string>();
	for (const match of input.matchAll(GITHUB_ISSUE_OR_PULL_REQUEST_URL_PATTERN)) {
		const groups = match.groups;
		const number = Number(groups?.['number']);
		if (!groups || !Number.isSafeInteger(number) || number <= 0) {
			continue;
		}
		const owner = groups['owner'];
		const repo = groups['repo'];
		const kind = groups['kind'].toLowerCase();
		const uri = `https://github.com/${owner}/${repo}/${kind}/${number}`;
		const id = `github-context:${uri}`;
		if (ids.has(id)) {
			continue;
		}
		ids.add(id);
		attachments.push({
			kind: 'generic',
			id,
			icon: kind === 'issues' ? Codicon.issues : Codicon.gitPullRequest,
			name: `${owner}/${repo}#${number}`,
			value: `GitHub context: ${uri}`,
			_meta: metadata,
		});
	}
	return attachments;
}

export class PasteTextProvider implements DocumentPasteEditProvider {

	public readonly kind = new HierarchicalKind('chat.attach.text');
	public readonly providedPasteEditKinds = [this.kind];

	public readonly copyMimeTypes = [];
	public readonly pasteMimeTypes = [COPY_MIME_TYPES, Mimes.text];

	constructor(
		private readonly pasteTargetService: IChatPasteTargetService,
		private readonly modelService: IModelService,
		private readonly logService: ILogService,
		private readonly configurationService: IConfigurationService,
	) { }

	async provideDocumentPasteEdits(model: ITextModel, ranges: readonly IRange[], dataTransfer: IReadonlyVSDataTransfer, _context: DocumentPasteContext, token: CancellationToken): Promise<DocumentPasteEditsSession | undefined> {
		if (!isChatInputModel(model.uri)) {
			return;
		}
		const text = dataTransfer.get(Mimes.text);
		const editorData = dataTransfer.get('vscode-editor-data');
		const additionalEditorData = dataTransfer.get(COPY_MIME_TYPES);

		if (!text) {
			return;
		}

		const textdata = await text.asString();
		const target = this.pasteTargetService.getTarget(model.uri);
		if (!target) {
			return;
		}

		if (model.uri.scheme !== Schemas.sessionsChatInput) {
			const currentContextIds = new Set(target.attachments.map(attachment => attachment.id));
			const githubAttachments = getGitHubIssueOrPullRequestAttachments(textdata).filter(attachment => !currentContextIds.has(attachment.id));
			if (githubAttachments.length) {
				if (ranges.length !== 1) {
					return;
				}
				const announcement = githubAttachments.length === 1
					? localize('chat.pastedGitHubContextAttached', "Attached {0} as context", githubAttachments[0].name)
					: localize('chat.pastedGitHubContextsAttached', "Attached {0} GitHub links as context", githubAttachments.length);
				const edit = createCustomPasteEdit(
					model,
					githubAttachments,
					Mimes.text,
					this.kind,
					localize('chat.pasteGitHubContext', "Paste GitHub Context"),
					this.pasteTargetService,
					{ insertText: textdata, statusAnnouncement: announcement },
				);
				return createEditSession(edit);
			}
		}

		let copiedContext: IChatRequestPasteVariableEntry | undefined;
		if (editorData && additionalEditorData) {
			try {
				const metadata = JSON.parse(await editorData.asString());
				const additionalData: SerializedCopyData = JSON.parse(await additionalEditorData.asString());
				const start = additionalData.range.startLineNumber;
				const end = additionalData.range.endLineNumber;
				let isWholeLine = true;
				if (start === end) {
					const textModel = this.modelService.getModel(URI.revive(additionalData.uri));
					isWholeLine = !!textModel && start >= 1 && start <= textModel.getLineCount() && textModel.getLineContent(start) === textdata;
				}

				if (isWholeLine) {
					copiedContext = getCopiedContext(textdata, URI.revive(additionalData.uri), metadata.mode, additionalData.range);
				}
			} catch (error) {
				this.logService.warn('Failed to read copied text metadata', error);
			}
		}

		if (token.isCancellationRequested) {
			return;
		}

		// Clipboard flavors that own the paste outright. Meaningful HTML is not one
		// of them: converting a long paste to Markdown and inserting it inline is
		// exactly what the artifact exists to avoid, so length decides that case.
		const hasRicherPaste = !!copiedContext
			|| dataTransfer.has(CHAT_ATTACHMENT_MIME_TYPE)
			|| dataTransfer.matches('image/*');
		const markdown = hasRicherPaste ? undefined : await getMeaningfulMarkdown(dataTransfer, token);
		if (token.isCancellationRequested) {
			return;
		}
		const artifact = hasRicherPaste ? undefined : createPastedTextArtifact(textdata, target.attachments, {
			content: markdown,
			minLength: this.configurationService.getValue<number>(ChatConfiguration.PasteAsAttachmentThreshold, { resource: model.uri }),
		});
		if (artifact) {
			if (ranges.length !== 1 || target.isTerminalCommandPaste(textdata, ranges[0])) {
				return;
			}
			const pasteRange = ranges[0];
			const referenceRange = new Range(
				pasteRange.startLineNumber,
				pasteRange.startColumn,
				pasteRange.startLineNumber,
				pasteRange.startColumn + artifact.referenceText.length
			);
			const referenceOffset = model.getOffsetAt(referenceRange.getStartPosition());
			const edit = createCustomPasteEdit(
				model,
				[{
					...artifact.attachment,
					range: { start: referenceOffset, endExclusive: referenceOffset + artifact.referenceText.length },
				}],
				Mimes.text,
				this.kind,
				localize('pastedTextArtifact', "Pasted Text Attachment"),
				this.pasteTargetService,
				{
					inlineReference: { text: artifact.referenceText, range: referenceRange },
					announcement: localize('chat.pastedTextAttached', "Attached pasted text as {0}", artifact.attachment.name),
				}
			);
			return createEditSession(edit);
		}

		if (!copiedContext) {
			return;
		}
		const currentContextIds = new Set(target.attachments.map(attachment => attachment.id));
		if (currentContextIds.has(copiedContext.id)) {
			return;
		}

		const edit = createCustomPasteEdit(model, [copiedContext], Mimes.text, this.kind, localize('pastedCodeAttachment', 'Pasted Code Attachment'), this.pasteTargetService);
		edit.yieldTo = [{ kind: HierarchicalKind.Empty.append('text', 'plain') }];
		return createEditSession(edit);
	}
}

export function createPastedTextArtifact(
	text: string,
	existingAttachments: readonly IChatRequestVariableEntry[],
	options?: {
		/** Richer representation to store instead of `text`, e.g. Markdown from pasted HTML. */
		readonly content?: string;
		/** Character count the paste must exceed to become an attachment. */
		readonly minLength?: number;
	},
): { readonly attachment: IChatRequestPasteVariableEntry; readonly referenceText: string } | undefined {
	const trimmed = text.trim();
	const minLength = options?.minLength ?? pastedTextArtifactDefaultMinLength;
	if (!trimmed || trimmed.length < minLength) {
		return undefined;
	}

	let index = 1;
	let name: string;
	do {
		name = localize('pastedTextArtifact.name', "Pasted text #{0}", index++);
	} while (existingAttachments.some(attachment => attachment.name === name));

	const content = options?.content;
	const value = content ?? text;
	const lineCount = countLines(value);
	const pastedLines = lineCount === 1
		? localize('pastedTextArtifact.oneLine', "1 line")
		: localize('pastedTextArtifact.multipleLines', "{0} lines", lineCount);
	const attachment = toPasteVariableEntry(name, value, {
		language: content ? 'markdown' : 'plaintext',
		fileName: name,
		pastedLines,
		_meta: { [ChatPasteAttachmentMetadata.TextArtifact]: true },
	});

	return {
		attachment,
		referenceText: `${chatVariableLeader}attachment:${name}`,
	};
}

function countLines(value: string): number {
	return value.split(/\r\n|\r|\n/).length;
}

function getCopiedContext(code: string, file: URI, language: string, range: IRange): IChatRequestPasteVariableEntry {
	const fileName = basename(file);
	const start = range.startLineNumber;
	const end = range.endLineNumber;
	const resultText = `Copied Selection of Code: \n\n\n From the file: ${fileName} From lines ${start} to ${end} \n \`\`\`${code}\`\`\``;
	const pastedLines = start === end ? localize('pastedAttachment.oneLine', '1 line') : localize('pastedAttachment.multipleLines', '{0} lines', end + 1 - start);
	return {
		kind: 'paste',
		value: resultText,
		id: `${fileName}${start}${end}${range.startColumn}${range.endColumn}`,
		name: `${fileName} ${pastedLines}`,
		icon: Codicon.code,
		pastedLines,
		language,
		fileName: file.toString(),
		copiedFrom: {
			uri: file,
			range
		},
		code,
		references: [{
			reference: file,
			kind: 'reference'
		}]
	};
}

function createCustomPasteEdit(
	model: ITextModel,
	context: IChatRequestVariableEntry[],
	handledMimeType: string,
	kind: HierarchicalKind,
	title: string,
	pasteTargetService: IChatPasteTargetService,
	options?: {
		readonly inlineReference?: { readonly text: string; readonly range: IRange };
		readonly announcement?: string;
		readonly insertText?: string;
		readonly statusAnnouncement?: string;
		/** Called once, when the paste first applies, with the ids of the images that it attached and that weren't attached before. */
		readonly onDidAttachImages?: (attachmentIds: readonly string[]) => void;
	},
): DocumentPasteEdit {

	const label = context.length === 1
		? context[0].name
		: localize('pastedAttachment.multiple', '{0} and {1} more', context[0].name, context.length - 1);
	const announceImageAttachment = context.length === 1 && isImageVariableEntry(context[0]);
	const inlineReference = context.length === 1 ? options?.inlineReference : undefined;
	// A redo after an undo puts the attachments back, which is not the user attaching them.
	let applied = false;

	const resolveTarget = (operation: string): IChatPasteTarget => {
		const target = pasteTargetService.getTarget(model.uri);
		if (!target) {
			throw new Error(`No chat paste target found for ${operation}`);
		}
		return target;
	};

	const customEdit = {
		resource: model.uri,
		variable: context,
		undo: () => {
			resolveTarget('undo').removeAttachments(context.map(c => c.id));
		},
		redo: () => {
			const target = resolveTarget('redo');
			const onDidAttachImages = applied ? undefined : options?.onDidAttachImages;
			applied = true;
			const before = onDidAttachImages ? [...target.attachments] : [];
			if (inlineReference) {
				target.addInlineAttachment(context[0], inlineReference.text, inlineReference.range);
			} else {
				target.addAttachments(context);
			}
			if (options?.announcement) {
				alert(options.announcement);
			} else if (options?.statusAnnouncement) {
				status(options.statusAnnouncement);
			} else if (announceImageAttachment) {
				alert(localize('chat.pastedImageAttached', 'Attached image'));
			}
			const addedImageIds = onDidAttachImages ? getAddedImageIds(before, target.attachments) : [];
			if (addedImageIds.length) {
				onDidAttachImages?.(addedImageIds);
			}
		},
		metadata: {
			needsConfirmation: false,
			label
		}
	};

	return {
		insertText: options?.inlineReference ? `${options.inlineReference.text} ` : options?.insertText ?? '',
		title,
		kind,
		handledMimeType,
		additionalEdit: {
			edits: [customEdit],
		}
	};
}

function createEditSession(edit: DocumentPasteEdit): DocumentPasteEditsSession {
	return {
		edits: [edit],
		dispose: () => { },
	};
}

const identifierPattern = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/;
const symbolCacheMaxSize = 3;
type SymbolReferenceCacheEntry = {
	key: string;
	promise?: Promise<ResolvedSymbolReference | undefined>;
};

const symbolReferenceCache: SymbolReferenceCacheEntry[] = [];

function getSymbolReferenceCacheKey(uri: URI, range: IRange, text: string): string {
	return `${uri.toString()}|${range.startLineNumber}:${range.startColumn}-${range.endLineNumber}:${range.endColumn}|${text}`;
}

async function getCachedSymbolReference(uri: URI, range: IRange, text: string): Promise<ResolvedSymbolReference | undefined> {
	const key = getSymbolReferenceCacheKey(uri, range, text);
	return symbolReferenceCache.find(e => e.key === key)?.promise;
}

function cacheSymbolReference(uri: URI, range: IRange, text: string, valuePromise: Promise<ResolvedSymbolReference | undefined>): void {
	const entry: SymbolReferenceCacheEntry = {
		key: getSymbolReferenceCacheKey(uri, range, text),
		promise: valuePromise,
	};
	symbolReferenceCache.unshift(entry);
	while (symbolReferenceCache.length > symbolCacheMaxSize) {
		symbolReferenceCache.pop();
	}

	valuePromise.catch(() => {
		const i = symbolReferenceCache.indexOf(entry);
		if (i !== -1) {
			symbolReferenceCache.splice(i, 1);
		}
	});
}

async function resolveSymbolReference(
	modelService: IModelService,
	languageFeaturesService: ILanguageFeaturesService,
	outlineModelService: IOutlineModelService,
	sourceUri: URI,
	sourceRange: IRange,
	pastedText: string,
	token: CancellationToken,
): Promise<ResolvedSymbolReference | undefined> {
	const sourceModel = modelService.getModel(sourceUri);
	if (!sourceModel) {
		return;
	}

	const sourcePosition = new Position(sourceRange.startLineNumber, sourceRange.startColumn);
	const definitions = await getDefinitionsAtPosition(languageFeaturesService.definitionProvider, sourceModel, sourcePosition, false, token);
	if (token.isCancellationRequested || !definitions.length) {
		return;
	}

	const def = definitions[0];
	const defRange = def.targetSelectionRange ?? def.range;
	const defLocation = { uri: def.uri, range: defRange };

	let icon = Codicon.symbolProperty;
	const defModel = modelService.getModel(def.uri);
	if (defModel) {
		try {
			const outline = await outlineModelService.getOrCreate(defModel, token);
			if (!token.isCancellationRequested) {
				const element = outline.getItemEnclosingPosition({ lineNumber: defRange.startLineNumber, column: defRange.startColumn });
				if (element) {
					icon = SymbolKinds.toIcon(element.symbol.kind);
				}
			}
		} catch {
			// Use default icon.
		}
	}

	if (token.isCancellationRequested) {
		return;
	}

	return {
		id: `vscode.symbol/${JSON.stringify(defLocation)}`,
		fullName: pastedText,
		data: defLocation,
		icon
	};
}

class PasteSymbolProvider implements DocumentPasteEditProvider {

	public readonly kind = new HierarchicalKind('chat.attach.symbol');
	public readonly providedPasteEditKinds = [this.kind];

	public readonly copyMimeTypes = [];
	public readonly pasteMimeTypes = [COPY_MIME_TYPES];

	constructor(
		@IChatPasteTargetService private readonly pasteTargetService: IChatPasteTargetService,
		@IModelService private readonly modelService: IModelService,
		@ILanguageFeaturesService private readonly languageFeaturesService: ILanguageFeaturesService,
		@IOutlineModelService private readonly outlineModelService: IOutlineModelService,
	) { }

	async provideDocumentPasteEdits(model: ITextModel, ranges: readonly IRange[], dataTransfer: IReadonlyVSDataTransfer, _context: DocumentPasteContext, token: CancellationToken): Promise<DocumentPasteEditsSession | undefined> {
		if (!isChatInputModel(model.uri)) {
			return;
		}

		const text = dataTransfer.get(Mimes.text);
		const additionalEditorData = dataTransfer.get(COPY_MIME_TYPES);
		if (!text || !additionalEditorData) {
			return;
		}

		const pastedText = await text.asString();
		if (!identifierPattern.test(pastedText)) {
			return;
		}

		let additionalData: SerializedCopyData;
		try {
			additionalData = JSON.parse(await additionalEditorData.asString());
		} catch {
			return;
		}

		const sourceUri = URI.revive(additionalData.uri);
		const sourceRange = additionalData.range;

		if (!this.pasteTargetService.getTarget(model.uri)) {
			return;
		}

		const cached = await getCachedSymbolReference(sourceUri, sourceRange, pastedText);
		let resolved = cached;
		if (!resolved) {
			resolved = await resolveSymbolReference(
				this.modelService,
				this.languageFeaturesService,
				this.outlineModelService,
				sourceUri,
				sourceRange,
				pastedText,
				token,
			);
		}
		if (!resolved) {
			return;
		}

		if (token.isCancellationRequested) {
			return;
		}

		const symText = `${chatVariableLeader}sym:${pastedText}`;
		const pasteRange = ranges[0];
		const insertText = `${symText} `;

		const refRange = {
			startLineNumber: pasteRange.startLineNumber,
			startColumn: pasteRange.startColumn,
			endLineNumber: pasteRange.startLineNumber,
			endColumn: pasteRange.startColumn + symText.length
		};

		const dynamicRef = {
			id: resolved.id,
			fullName: resolved.fullName,
			range: refRange,
			data: resolved.data,
			icon: resolved.icon
		};

		const edit: DocumentPasteEdit = {
			insertText,
			title: localize('pastedSymbolReference', 'Pasted Symbol Reference'),
			kind: this.kind,
			handledMimeType: COPY_MIME_TYPES,
			additionalEdit: {
				edits: [{
					resource: model.uri,
					redo: () => {
						this.pasteTargetService.getTarget(model.uri)?.addInlineReference(dynamicRef);
					},
					undo: () => {
						// The text removal by undo is sufficient; the dynamic variable
						// model auto-cleans when the decoration text changes.
					}
				}]
			}
		};

		edit.yieldTo = [{ kind: new HierarchicalKind('chat.attach.text') }];
		return createEditSession(edit);
	}
}

export class PasteHtmlProvider implements DocumentPasteEditProvider {

	public readonly kind = new HierarchicalKind('chat.paste.html');
	public readonly providedPasteEditKinds = [this.kind];

	public readonly copyMimeTypes = [];
	public readonly pasteMimeTypes = [Mimes.html];

	async provideDocumentPasteEdits(model: ITextModel, _ranges: readonly IRange[], dataTransfer: IReadonlyVSDataTransfer, context: DocumentPasteContext, token: CancellationToken): Promise<DocumentPasteEditsSession | undefined> {
		if (!isChatInputModel(model.uri)) {
			return;
		}

		// Only activate on automatic paste — for explicit "Paste As" the user
		// likely wants the raw text or an attachment, not a converted markdown form.
		if (context.triggerKind !== DocumentPasteTriggerKind.Automatic) {
			return;
		}

		const markdown = await getMeaningfulMarkdown(dataTransfer, token);
		if (!markdown || token.isCancellationRequested) {
			return;
		}

		return createEditSession({
			insertText: markdown,
			title: localize('pasteHtmlAsMarkdown', 'Paste as Markdown'),
			kind: this.kind,
			handledMimeType: Mimes.html,
			yieldTo: [
				{ kind: new HierarchicalKind('chat.attach.text') },
				{ kind: new HierarchicalKind('chat.attach.image') },
			],
		});
	}
}

/** The Markdown form of pasted HTML, when the HTML carries real formatting. */
async function getMeaningfulMarkdown(dataTransfer: IReadonlyVSDataTransfer, token: CancellationToken): Promise<string | undefined> {
	const htmlText = await dataTransfer.get(Mimes.html)?.asString();
	if (!htmlText || token.isCancellationRequested || !isMeaningfulHtml(htmlText)) {
		return undefined;
	}

	// Clipboard managers can drop editor metadata, and copy providers can replace the HTML independently.
	if (dataTransfer.has(Mimes.text) && /<pre\b[^<>]*\sdata-vscode-editor-copy=["']true["']/i.test(htmlText)) {
		return undefined;
	}

	return convertHtmlToMarkdown(htmlText) || undefined;
}

function isMeaningfulHtml(value: string): boolean {
	return /<(a|strong|b|em|i|h[1-6]|code|pre|ul|ol|li|blockquote|del|s|strike|img|hr)\b/i.test(value);
}

export class ChatPasteProvidersFeature extends Disposable {
	constructor(
		@IInstantiationService instaService: IInstantiationService,
		@ILanguageFeaturesService languageFeaturesService: ILanguageFeaturesService,
		@IChatPasteTargetService pasteTargetService: IChatPasteTargetService,
		@IExtensionService extensionService: IExtensionService,
		@IFileService fileService: IFileService,
		@IModelService modelService: IModelService,
		@IEnvironmentService environmentService: IEnvironmentService,
		@ILogService logService: ILogService,
		@IConfigurationService configurationService: IConfigurationService,
		@IChatUserImageAttachmentService userImageAttachmentService: IChatUserImageAttachmentService,
	) {
		super();
		const chatInputProviders: DocumentPasteEditProvider[] = [
			instaService.createInstance(CopyAttachmentsProvider),
			new PasteImageProvider(pasteTargetService, extensionService, userImageAttachmentService, fileService, environmentService, logService),
			new PasteTextProvider(pasteTargetService, modelService, logService, configurationService),
			new PasteHtmlProvider(),
		];
		for (const scheme of chatInputSchemes) {
			for (const provider of chatInputProviders) {
				this._register(languageFeaturesService.documentPasteEditProvider.register({ scheme, pattern: '*', hasAccessToAllModels: true }, provider));
			}
		}
		// Symbol paste inserts a `#sym:` token that is only meaningful alongside a
		// standalone inline reference, which the widget-backed inputs provide.
		this._register(languageFeaturesService.documentPasteEditProvider.register({ scheme: Schemas.vscodeChatInput, pattern: '*', hasAccessToAllModels: true }, instaService.createInstance(PasteSymbolProvider)));
		this._register(languageFeaturesService.documentPasteEditProvider.register('*', instaService.createInstance(CopyTextProvider)));
	}
}
