/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../../../base/common/buffer.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { hashAsync } from '../../../../../base/common/hash.js';
import { ResourceSet } from '../../../../../base/common/map.js';
import { Schemas } from '../../../../../base/common/network.js';
import { basename, getComparisonKey, toLocalResource } from '../../../../../base/common/resources.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { TextEdit } from '../../../../../editor/common/core/edits/textEdit.js';
import { IRange } from '../../../../../editor/common/core/range.js';
import { LineRange } from '../../../../../editor/common/core/ranges/lineRange.js';
import { StringText } from '../../../../../editor/common/core/text/abstractText.js';
import { LineRangeMapping, lineRangeMappingFromRangeMappings, RangeMapping } from '../../../../../editor/common/diff/rangeMapping.js';
import { SymbolKinds } from '../../../../../editor/common/languages.js';
import { IEditorWorkerService } from '../../../../../editor/common/services/editorWorker.js';
import { IModelService } from '../../../../../editor/common/services/model.js';
import { localize } from '../../../../../nls.js';
import { isValidSnapshotFileName } from '../../../../../platform/agentHost/common/meta/agentSnapshotAttachmentMeta.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { IDraggedResourceEditorInput, MarkerTransferData, DocumentSymbolTransferData, NotebookCellOutputTransferData } from '../../../../../platform/dnd/browser/dnd.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { createDecorator } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { MarkerSeverity } from '../../../../../platform/markers/common/markers.js';
import { EditorInputCapabilities, IDiffEditorInput, IResourceDiffEditorInput, isDiffEditorInput, isUntitledResourceEditorInput, Verbosity } from '../../../../common/editor.js';
import { EditorInput } from '../../../../common/editor/editorInput.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { IExtensionService, isProposedApiEnabled } from '../../../../services/extensions/common/extensions.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { ITextFileService } from '../../../../services/textfile/common/textfiles.js';
import { UntitledTextEditorInput } from '../../../../services/untitled/common/untitledTextEditorInput.js';
import { createNotebookOutputVariableEntry, NOTEBOOK_CELL_OUTPUT_MIME_TYPE_LIST_FOR_CHAT_CONST } from '../../../notebook/browser/contrib/chat/notebookChatUtils.js';
import { getOutputViewModelFromId } from '../../../notebook/browser/controller/cellOutputActions.js';
import { getNotebookEditorFromEditorPane } from '../../../notebook/browser/notebookBrowser.js';
import { SCMHistoryItemTransferData } from '../../../scm/browser/scmHistoryChatContext.js';
import { CHAT_ATTACHABLE_IMAGE_MIME_TYPES, getAttachableImageExtension } from '../../common/model/chatModel.js';
import { ChatPasteAttachmentMetadata, IBrowserViewVariableEntry, IChatRequestVariableEntry, OmittedState, IDiagnosticVariableEntry, IDiagnosticVariableEntryFilterData, ISymbolVariableEntry, ISCMHistoryItemVariableEntry, MAX_IMAGE_ATTACHMENT_LIMIT, toPasteVariableEntry } from '../../common/attachments/chatVariableEntries.js';
import { createDiffEditorSide, formatDiffHunks, MAX_DIFF_FILE_SIZE_BYTES } from '../../common/chatDiff.js';
import { imageToHash } from '../widget/input/editor/chatPasteProviders.js';
import { resizeImage } from '../chatImageUtils.js';
import { BrowserViewUri } from '../../../../../platform/browserView/common/browserViewUri.js';
import { BrowserEditorInput } from '../../../browserView/common/browserEditorInput.js';
import { BrowserViewSharingState, IBrowserViewWorkbenchService } from '../../../browserView/common/browserView.js';

export const IChatAttachmentResolveService = createDecorator<IChatAttachmentResolveService>('IChatAttachmentResolveService');

export interface IChatAttachmentResolveService {
	_serviceBrand: undefined;

	resolveEditorAttachContext(editor: EditorInput | IDraggedResourceEditorInput): Promise<IChatRequestVariableEntry | undefined>;
	resolveDiffEditorAttachContext(editor: IResourceDiffEditorInput, localEditor?: IDiffEditorInput): Promise<IChatRequestVariableEntry | undefined>;
	resolveUntitledEditorAttachContext(editor: IDraggedResourceEditorInput): Promise<IChatRequestVariableEntry | undefined>;
	resolveResourceAttachContext(resource: URI, isDirectory: boolean): Promise<IChatRequestVariableEntry | undefined>;
	resolveBrowserViewAttachContext(browserId: string): Promise<IBrowserViewVariableEntry | undefined>;

	resolveImageEditorAttachContext(resource: URI, data?: VSBuffer, mimeType?: string): Promise<IChatRequestVariableEntry | undefined>;
	resolveImageAttachContext(images: ImageTransferData[]): Promise<IChatRequestVariableEntry[]>;
	resolveMarkerAttachContext(markers: MarkerTransferData[]): IDiagnosticVariableEntry[];
	resolveSymbolsAttachContext(symbols: DocumentSymbolTransferData[]): ISymbolVariableEntry[];
	resolveNotebookOutputAttachContext(data: NotebookCellOutputTransferData): IChatRequestVariableEntry[];
	resolveSourceControlHistoryItemAttachContext(data: SCMHistoryItemTransferData[]): ISCMHistoryItemVariableEntry[];
	resolveDirectoryImages(directoryUri: URI): Promise<IChatRequestVariableEntry[]>;
	countDirectoryImages(directoryUri: URI): Promise<number>;
}

export class ChatAttachmentResolveService implements IChatAttachmentResolveService {
	_serviceBrand: undefined;

	private readonly directoryImageCounts = new Map<string, Promise<number>>();

	constructor(
		@IFileService private fileService: IFileService,
		@IEditorService private editorService: IEditorService,
		@IExtensionService private extensionService: IExtensionService,
		@IDialogService private dialogService: IDialogService,
		@IBrowserViewWorkbenchService private browserViewService: IBrowserViewWorkbenchService,
		@ILogService private readonly logService: ILogService,
		@IModelService private readonly modelService: IModelService,
		@ITextFileService private readonly textFileService: ITextFileService,
		@IEditorWorkerService private readonly editorWorkerService: IEditorWorkerService,
		@ILabelService private readonly labelService: ILabelService,
		@IWorkbenchEnvironmentService private readonly environmentService: IWorkbenchEnvironmentService,
		@IPathService private readonly pathService: IPathService,
	) { }

	// --- EDITORS ---

	public async resolveEditorAttachContext(editor: EditorInput | IDraggedResourceEditorInput): Promise<IChatRequestVariableEntry | undefined> {
		if (!(editor instanceof EditorInput) && editor.options?.override === BrowserEditorInput.EDITOR_ID) {
			const browserEditor = [...this.browserViewService.getKnownBrowserViews().values()].find(candidate => candidate.matches(editor));
			if (!browserEditor) {
				return undefined;
			}
			editor = browserEditor;
		}

		// untitled editor
		if (!(editor instanceof EditorInput) && isUntitledResourceEditorInput(editor)) {
			return await this.resolveUntitledEditorAttachContext(editor);
		}

		if (!editor.resource) {
			return undefined;
		}

		const browser = BrowserViewUri.parse(editor.resource);
		if (browser) {
			return await this.resolveBrowserViewAttachContext(browser.id);
		}

		let stat;
		try {
			stat = await this.fileService.stat(editor.resource);
		} catch {
			return undefined;
		}

		if (!stat.isDirectory && !stat.isFile) {
			return undefined;
		}

		const imageContext = await this.resolveImageEditorAttachContext(editor.resource);
		if (imageContext) {
			return this.extensionService.extensions.some(ext => isProposedApiEnabled(ext, 'chatReferenceBinaryData')) ? imageContext : undefined;
		}

		return await this.resolveResourceAttachContext(editor.resource, stat.isDirectory);
	}

	public async resolveDiffEditorAttachContext(editor: IResourceDiffEditorInput, localEditor?: IDiffEditorInput): Promise<IChatRequestVariableEntry | undefined> {
		const [original, modified] = await Promise.all([this.readDiffSide(editor.original, localEditor?.original.resource), this.readDiffSide(editor.modified, localEditor?.modified.resource)]);
		if (!original || !modified || original.text === modified.text) {
			return undefined;
		}

		let changes: LineRangeMapping[];
		if (!original.lines.length || !modified.lines.length) {
			changes = [new LineRangeMapping(LineRange.ofLength(1, original.lines.length), LineRange.ofLength(1, modified.lines.length))];
		} else {
			const edit = await this.editorWorkerService.computeStringEditFromDiff(original.text, modified.text, { maxComputationTimeMs: 1000 }, 'advanced');
			const originalText = new StringText(original.text);
			const ranges = RangeMapping.fromEdit(TextEdit.fromStringEdit(edit, originalText));
			changes = lineRangeMappingFromRangeMappings(ranges, originalText, new StringText(modified.text));
		}

		const hunks = formatDiffHunks(changes, original.lines, modified.lines, original.endsWithNewline, modified.endsWithNewline);
		const patch = [`--- ${original.path}`, `+++ ${modified.path}`, ...hunks, ''].join('\n');
		if (VSBuffer.fromString(patch).byteLength > MAX_DIFF_FILE_SIZE_BYTES) {
			return undefined;
		}

		const source = localEditor ?? this.editorService.editors.find(input => isDiffEditorInput(input) && input.matches(editor));
		const label = typeof editor.label === 'string' ? editor.label : undefined;
		const description = typeof editor.description === 'string' ? editor.description : undefined;
		const name = source?.getName() ?? (label || localize('diffEditorTitle', "{0} ↔ {1}", original.name, modified.name));
		const from = original.source && basename(original.source);
		const to = modified.source && basename(modified.source);
		const fileName = from && to && from !== to ? `${from}-to-${to}.diff` : `${to || from || 'comparison'}.diff`;
		const sourceUris = new ResourceSet();
		for (const side of [original, modified]) {
			if (side.source && side.source.scheme !== Schemas.untitled) {
				sourceUris.add(side.source);
			}
		}
		return {
			...toPasteVariableEntry(name, patch, {
				id: `chat-diff-${await hashAsync(`${original.resource}\n${modified.resource}\n${patch}`)}`,
				language: 'diff',
				fileName: isValidSnapshotFileName(fileName) ? fileName : 'comparison.diff',
				_meta: { [ChatPasteAttachmentMetadata.TextArtifact]: true, [ChatPasteAttachmentMetadata.FileSnapshot]: true },
			}),
			diff: {
				sourceUris: [...sourceUris],
				editor: { original: original.editorSide, modified: modified.editorSide, label, description },
				title: source?.getTitle(Verbosity.LONG) ?? name,
				description: source?.hasCapability(EditorInputCapabilities.ForceDescription) ? source.getDescription() : undefined,
			},
		};
	}

	private async getGitDiffSource(resource: URI): Promise<URI> {
		let source = resource.with({ query: null, fragment: null });
		const params: { path?: string; ref?: string; submoduleOf?: string } | undefined = resource.query ? JSON.parse(resource.query) : undefined;
		if (typeof params?.path === 'string' && params.path) {
			const file = await this.pathService.fileURI(params.path);
			// Git index links retain the previous query, but quick diff deliberately appends .git to the URI path.
			if (params.ref || params.submoduleOf || resource.path === `${file.path}.git`) {
				source = file;
			}
		}
		return toLocalResource(source, this.environmentService.remoteAuthority, this.pathService.defaultUriScheme);
	}

	private async readDiffSide(side: IDraggedResourceEditorInput, localResource?: URI) {
		if (!side || (side.resource !== undefined && !URI.isUri(side.resource))) {
			return undefined;
		}

		// An untitled URI in a transfer from another window can name an unrelated local buffer.
		const resource = localResource ?? (side.resource?.scheme === Schemas.untitled ? undefined : side.resource);
		const editorSide = createDiffEditorSide(resource, localResource?.scheme === Schemas.untitled ? this.modelService.getModel(localResource)?.id : undefined);
		let contents = side.contents;
		if (resource && contents === undefined) {
			const model = this.modelService.getModel(resource);
			if (model && model.getValueLength() > MAX_DIFF_FILE_SIZE_BYTES) {
				return undefined;
			}
			contents = model?.getValue() ?? (await this.textFileService.read(resource, {
				acceptTextOnly: true, limits: { size: MAX_DIFF_FILE_SIZE_BYTES }, encoding: side.encoding,
			})).value;
		}
		if (typeof contents !== 'string' || contents.length > MAX_DIFF_FILE_SIZE_BYTES || contents.includes('\0') || VSBuffer.fromString(contents).byteLength > MAX_DIFF_FILE_SIZE_BYTES) {
			return undefined;
		}

		const source = resource?.scheme === Schemas.git ? await this.getGitDiffSource(resource) : resource;
		const name = typeof side.label === 'string' && side.label ? side.label : (source ? basename(source) : localize('untitledDiffSide', "Untitled"));
		const normalized = contents.replace(/\r\n?/g, '\n');
		const endsWithNewline = normalized.endsWith('\n');
		const text = endsWithNewline ? normalized.slice(0, -1) : normalized;
		return {
			resource,
			source,
			editorSide,
			name,
			path: source ? this.labelService.getUriLabel(source, { relative: true }) : name,
			lines: normalized ? text.split('\n') : [],
			endsWithNewline,
			// Mark an unterminated last line for comparison only, never in the attached patch.
			text: endsWithNewline ? text : text + '\0',
		};
	}

	public async resolveUntitledEditorAttachContext(editor: IDraggedResourceEditorInput): Promise<IChatRequestVariableEntry | undefined> {
		// If the resource is known, we can use it directly
		if (editor.resource) {
			return await this.resolveResourceAttachContext(editor.resource, false);
		}

		// Otherwise, we need to check if the contents are already open in another editor
		const openUntitledEditors = this.editorService.editors.filter(editor => editor instanceof UntitledTextEditorInput) as UntitledTextEditorInput[];
		for (const canidate of openUntitledEditors) {
			const model = await canidate.resolve();
			const contents = model.textEditorModel?.getValue();
			if (contents === editor.contents) {
				return await this.resolveResourceAttachContext(canidate.resource, false);
			}
		}

		return undefined;
	}

	public async resolveResourceAttachContext(resource: URI, isDirectory: boolean): Promise<IChatRequestVariableEntry | undefined> {
		let omittedState = OmittedState.NotOmitted;

		if (!isDirectory) {
			if (/\.(svg)$/i.test(resource.path)) {
				omittedState = OmittedState.Full;
			}
		}

		return {
			kind: isDirectory ? 'directory' : 'file',
			value: resource,
			id: resource.toString(),
			name: basename(resource),
			omittedState
		};
	}

	public async resolveBrowserViewAttachContext(browserId: string): Promise<IBrowserViewVariableEntry | undefined> {
		const views = this.browserViewService.getKnownBrowserViews();
		const editor = views.get(browserId);
		if (!editor) {
			return undefined;
		}

		// Ensure the model is resolved so we can prompt for sharing
		if (!editor.model) {
			await editor.resolve();
		}
		let model = editor.model;
		if (!model) {
			return undefined;
		}
		if (model.sharingState === BrowserViewSharingState.BlockedByNetworkPolicy || model.sharingState === BrowserViewSharingState.Unavailable) {
			return undefined;
		}

		// Prompt user to share the page with the agent if not already shared
		if (model.sharingState === BrowserViewSharingState.Available) {
			const sharedModel = await model.setSharedWithAgent(true);
			if (!sharedModel) {
				return undefined; // User denied sharing
			}
			model = sharedModel;
		}

		const sharedEditor = views.get(model.id);
		if (!sharedEditor) {
			return undefined;
		}
		return {
			kind: 'browserView',
			id: sharedEditor.resource.toString(),
			name: sharedEditor.getName(),
			value: sharedEditor.resource,
			browserId: sharedEditor.id,
			modelDescription: `Browser page: ${sharedEditor.getTitle()}. The pageId is "${sharedEditor.id}".`
		};
	}

	// --- IMAGES ---

	public async resolveImageEditorAttachContext(resource: URI, data?: VSBuffer, mimeType?: string): Promise<IChatRequestVariableEntry | undefined> {
		if (!resource) {
			return undefined;
		}

		if (mimeType) {
			if (!getAttachableImageExtension(mimeType)) {
				return undefined;
			}
		} else {
			const match = SUPPORTED_IMAGE_EXTENSIONS_REGEX.exec(resource.path);
			if (!match) {
				return undefined;
			}

			mimeType = getMimeTypeFromPath(match);
		}
		const fileName = basename(resource);

		let dataBuffer: VSBuffer | undefined;
		if (data) {
			dataBuffer = data;
		} else {

			let stat;
			try {
				stat = await this.fileService.stat(resource);
			} catch {
				return undefined;
			}

			const readFile = await this.fileService.readFile(resource);

			if (stat.size > 30 * 1024 * 1024) { // 30 MB
				this.dialogService.error(localize('imageTooLarge', 'Image is too large'), localize('imageTooLargeMessage', 'The image {0} is too large to be attached.', fileName));
				throw new Error('Image is too large');
			}

			dataBuffer = readFile.value;
		}

		const isPartiallyOmitted = /\.gif$/i.test(resource.path);
		const imageFileContext = await this.resolveImageAttachContext([{
			id: resource.toString(),
			name: fileName,
			data: dataBuffer.buffer,
			icon: Codicon.fileMedia,
			resource: resource,
			mimeType: mimeType,
			omittedState: isPartiallyOmitted ? OmittedState.Partial : OmittedState.NotOmitted
		}]);

		return imageFileContext[0];
	}

	public resolveImageAttachContext(images: ImageTransferData[]): Promise<IChatRequestVariableEntry[]> {
		return Promise.all(images.map(async image => ({
			id: image.id || await imageToHash(image.data),
			name: image.name,
			fullName: image.resource ? image.resource.path : undefined,
			value: await resizeImage(image.data, image.mimeType),
			icon: image.icon,
			kind: 'image',
			isFile: false,
			isDirectory: false,
			omittedState: image.omittedState || OmittedState.NotOmitted,
			references: image.resource ? [{ reference: image.resource, kind: 'reference' }] : []
		})));
	}

	// --- MARKERS ---

	public resolveMarkerAttachContext(markers: MarkerTransferData[]): IDiagnosticVariableEntry[] {
		return markers.map((marker): IDiagnosticVariableEntry => {
			let filter: IDiagnosticVariableEntryFilterData;
			if (!('severity' in marker)) {
				filter = { filterUri: URI.revive(marker.uri), filterSeverity: MarkerSeverity.Warning };
			} else {
				filter = IDiagnosticVariableEntryFilterData.fromMarker(marker);
			}

			return IDiagnosticVariableEntryFilterData.toEntry(filter);
		});
	}

	// --- SYMBOLS ---

	public resolveSymbolsAttachContext(symbols: DocumentSymbolTransferData[]): ISymbolVariableEntry[] {
		return symbols.map(symbol => {
			const resource = URI.file(symbol.fsPath);
			return {
				kind: 'symbol',
				id: symbolId(resource, symbol.range),
				value: { uri: resource, range: symbol.range },
				symbolKind: symbol.kind,
				icon: SymbolKinds.toIcon(symbol.kind),
				fullName: symbol.name,
				name: symbol.name,
			};
		});
	}

	// --- NOTEBOOKS ---

	public resolveNotebookOutputAttachContext(data: NotebookCellOutputTransferData): IChatRequestVariableEntry[] {
		const notebookEditor = getNotebookEditorFromEditorPane(this.editorService.activeEditorPane);
		if (!notebookEditor) {
			return [];
		}

		const outputViewModel = getOutputViewModelFromId(data.outputId, notebookEditor);
		if (!outputViewModel) {
			return [];
		}

		const mimeType = outputViewModel.pickedMimeType?.mimeType;
		if (mimeType && NOTEBOOK_CELL_OUTPUT_MIME_TYPE_LIST_FOR_CHAT_CONST.includes(mimeType)) {

			const entry = createNotebookOutputVariableEntry(outputViewModel, mimeType, notebookEditor);
			if (!entry) {
				return [];
			}

			return [entry];
		}

		return [];
	}

	// --- DIRECTORIES ---

	public countDirectoryImages(directoryUri: URI): Promise<number> {
		const key = getComparisonKey(directoryUri);
		let pending = this.directoryImageCounts.get(key);
		if (!pending) {
			pending = this._countDirectoryImages(directoryUri).finally(() => this.directoryImageCounts.delete(key));
			this.directoryImageCounts.set(key, pending);
		}
		return pending;
	}

	private async _countDirectoryImages(directoryUri: URI): Promise<number> {
		const directories = [{ resource: directoryUri, isRoot: true }];
		let count = 0;
		while (directories.length) {
			const directory = directories.pop()!;
			let stat;
			try {
				stat = await this.fileService.resolve(directory.resource);
			} catch (error) {
				if (directory.isRoot) {
					throw error;
				}
				this.logService.warn('[ChatAttachmentResolveService] Failed to count images in directory', directory.resource, error);
				continue;
			}
			for (const child of stat.children ?? []) {
				if (child.isSymbolicLink) {
					continue;
				}
				if (child.isDirectory) {
					directories.push({ resource: child.resource, isRoot: false });
				} else if (child.isFile && SUPPORTED_IMAGE_EXTENSIONS_REGEX.test(child.resource.path)) {
					if (++count > MAX_IMAGE_ATTACHMENT_LIMIT) {
						return count;
					}
				}
			}
		}
		return count;
	}

	public async resolveDirectoryImages(directoryUri: URI): Promise<IChatRequestVariableEntry[]> {
		const imageEntries: IChatRequestVariableEntry[] = [];
		await this._collectDirectoryImages(directoryUri, imageEntries);
		return imageEntries;
	}

	private async _collectDirectoryImages(directoryUri: URI, results: IChatRequestVariableEntry[]): Promise<void> {
		let stat;
		try {
			stat = await this.fileService.resolve(directoryUri);
		} catch {
			return;
		}

		if (!stat.children) {
			return;
		}

		const childPromises: Promise<void>[] = [];

		for (const child of stat.children) {
			if (child.isDirectory && !child.isSymbolicLink) {
				childPromises.push(this._collectDirectoryImages(child.resource, results));
			} else if (child.isFile && !child.isSymbolicLink && SUPPORTED_IMAGE_EXTENSIONS_REGEX.test(child.resource.path)) {
				childPromises.push(
					this.resolveImageEditorAttachContext(child.resource).then(entry => {
						if (entry) {
							results.push(entry);
						}
					}).catch(() => { /* skip unreadable images */ })
				);
			}
		}

		await Promise.all(childPromises);
	}

	// --- SOURCE CONTROL ---

	public resolveSourceControlHistoryItemAttachContext(data: SCMHistoryItemTransferData[]): ISCMHistoryItemVariableEntry[] {
		return data.map(d => ({
			id: d.historyItem.id,
			name: d.name,
			value: URI.revive(d.resource),
			historyItem: {
				...d.historyItem,
				references: []
			},
			kind: 'scmHistoryItem'
		} satisfies ISCMHistoryItemVariableEntry));
	}
}

function symbolId(resource: URI, range?: IRange): string {
	let rangePart = '';
	if (range) {
		rangePart = `:${range.startLineNumber}`;
		if (range.startLineNumber !== range.endLineNumber) {
			rangePart += `-${range.endLineNumber}`;
		}
	}
	return resource.fsPath + rangePart;
}

export type ImageTransferData = {
	data: Uint8Array;
	name: string;
	icon?: ThemeIcon;
	resource?: URI;
	id?: string;
	mimeType?: string;
	omittedState?: OmittedState;
};
const SUPPORTED_IMAGE_EXTENSIONS_REGEX = new RegExp(`\\.(${Object.keys(CHAT_ATTACHABLE_IMAGE_MIME_TYPES).join('|')})$`, 'i');

function getMimeTypeFromPath(match: RegExpExecArray): string | undefined {
	const ext = match[1].toLowerCase();
	return CHAT_ATTACHABLE_IMAGE_MIME_TYPES[ext];
}
