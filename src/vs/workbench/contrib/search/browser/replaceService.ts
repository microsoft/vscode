/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as nls from '../../../../nls.js';
import { URI } from '../../../../base/common/uri.js';
import * as network from '../../../../base/common/network.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { Iterable } from '../../../../base/common/iterator.js';
import { IReplaceService } from './replace.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IModelService } from '../../../../editor/common/services/model.js';
import { ILanguageService } from '../../../../editor/common/languages/language.js';
import { ISearchViewModelWorkbenchService } from './searchTreeModel/searchViewModelWorkbenchService.js';
import { IProgress, IProgressStep } from '../../../../platform/progress/common/progress.js';
import { ITextModelService, ITextModelContentProvider } from '../../../../editor/common/services/resolverService.js';
import { IWorkbenchContribution } from '../../../common/contributions.js';
import { ScrollType } from '../../../../editor/common/editorCommon.js';
import { ITextModel } from '../../../../editor/common/model.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { createTextBufferFactoryFromSnapshot } from '../../../../editor/common/model/textModel.js';
import { ITextFileService } from '../../../services/textfile/common/textfiles.js';
import { IFilesConfigurationService } from '../../../services/filesConfiguration/common/filesConfigurationService.js';
import { IBulkEditService, ResourceTextEdit } from '../../../../editor/browser/services/bulkEditService.js';
import { Range } from '../../../../editor/common/core/range.js';
import { EditOperation, ISingleEditOperation } from '../../../../editor/common/core/editOperation.js';
import { ILabelService } from '../../../../platform/label/common/label.js';
import { dirname } from '../../../../base/common/resources.js';
import { ResourceSet } from '../../../../base/common/map.js';
import { Limiter } from '../../../../base/common/async.js';
import { SaveSourceRegistry } from '../../../common/editor.js';
import { INotebookService } from '../../notebook/common/notebookService.js';
import { CellUri } from '../../notebook/common/notebookCommon.js';
import { INotebookEditorModelResolverService } from '../../notebook/common/notebookEditorModelResolverService.js';
import { ISearchTreeFileMatch, isSearchTreeFileMatch, ISearchTreeMatch, FileMatchOrMatch, isSearchTreeMatch } from './searchTreeModel/searchTreeCommon.js';
import { isIMatchInNotebook } from './notebookSearch/notebookSearchModelBase.js';

const REPLACE_PREVIEW = 'replacePreview';

const toReplaceResource = (fileResource: URI): URI => {
	return fileResource.with({ scheme: network.Schemas.internal, fragment: REPLACE_PREVIEW, query: JSON.stringify({ scheme: fileResource.scheme }) });
};

const toFileResource = (replaceResource: URI): URI => {
	return replaceResource.with({ scheme: JSON.parse(replaceResource.query).scheme, fragment: '', query: '' });
};

export class ReplacePreviewContentProvider implements ITextModelContentProvider, IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.replacePreviewContentProvider';

	constructor(
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@ITextModelService private readonly textModelResolverService: ITextModelService
	) {
		this.textModelResolverService.registerTextModelContentProvider(network.Schemas.internal, this);
	}

	provideTextContent(uri: URI): Promise<ITextModel> | null {
		if (uri.fragment === REPLACE_PREVIEW) {
			return this.instantiationService.createInstance(ReplacePreviewModel).resolve(uri);
		}
		return null;
	}
}

class ReplacePreviewModel extends Disposable {
	constructor(
		@IModelService private readonly modelService: IModelService,
		@ILanguageService private readonly languageService: ILanguageService,
		@ITextModelService private readonly textModelResolverService: ITextModelService,
		@IReplaceService private readonly replaceService: IReplaceService,
		@ISearchViewModelWorkbenchService private readonly searchWorkbenchService: ISearchViewModelWorkbenchService
	) {
		super();
	}

	async resolve(replacePreviewUri: URI): Promise<ITextModel> {
		const fileResource = toFileResource(replacePreviewUri);
		const fileMatch = <ISearchTreeFileMatch>this.searchWorkbenchService.searchModel.searchResult.matches(false).filter(match => match.resource.toString() === fileResource.toString())[0];
		const ref = this._register(await this.textModelResolverService.createModelReference(fileResource));
		const sourceModel = ref.object.textEditorModel;
		const sourceModelLanguageId = sourceModel.getLanguageId();
		const replacePreviewModel = this.modelService.createModel(createTextBufferFactoryFromSnapshot(sourceModel.createSnapshot()), this.languageService.createById(sourceModelLanguageId), replacePreviewUri);
		this._register(fileMatch.onChange(({ forceUpdateModel }) => this.update(sourceModel, replacePreviewModel, fileMatch, forceUpdateModel)));
		this._register(this.searchWorkbenchService.searchModel.onReplaceTermChanged(() => this.update(sourceModel, replacePreviewModel, fileMatch)));
		this._register(fileMatch.onDispose(() => replacePreviewModel.dispose())); // TODO@Sandeep we should not dispose a model directly but rather the reference (depends on https://github.com/microsoft/vscode/issues/17073)
		this._register(replacePreviewModel.onWillDispose(() => this.dispose()));
		this._register(sourceModel.onWillDispose(() => this.dispose()));
		return replacePreviewModel;
	}

	private update(sourceModel: ITextModel, replacePreviewModel: ITextModel, fileMatch: ISearchTreeFileMatch, override: boolean = false): void {
		if (!sourceModel.isDisposed() && !replacePreviewModel.isDisposed()) {
			this.replaceService.updateReplacePreview(fileMatch, override);
		}
	}
}

type ReplaceSave = (onWillWrite: () => void) => Promise<boolean | undefined>;

export class ReplaceService implements IReplaceService {

	declare readonly _serviceBrand: undefined;

	// Keep disk writes moving without flooding formatters or other save participants.
	private static readonly MAX_PARALLEL_SAVE_PARTICIPANTS = 16;
	private static readonly MAX_PARALLEL_SAVES = 128;
	private static readonly REPLACE_SAVE_SOURCE = SaveSourceRegistry.registerSource('searchReplace.source', nls.localize('searchReplace.source', "Search and Replace"));

	constructor(
		@ITextFileService private readonly textFileService: ITextFileService,
		@IEditorService private readonly editorService: IEditorService,
		@ITextModelService private readonly textModelResolverService: ITextModelService,
		@IBulkEditService private readonly bulkEditorService: IBulkEditService,
		@ILabelService private readonly labelService: ILabelService,
		@INotebookEditorModelResolverService private readonly notebookEditorModelResolverService: INotebookEditorModelResolverService,
		@INotebookService private readonly notebookService: INotebookService,
		@IFilesConfigurationService private readonly filesConfigurationService: IFilesConfigurationService
	) { }

	replace(match: ISearchTreeMatch): Promise<any>;
	replace(files: ISearchTreeFileMatch[], progress?: IProgress<IProgressStep>): Promise<any>;
	replace(match: FileMatchOrMatch, progress?: IProgress<IProgressStep>, resource?: URI): Promise<any>;
	async replace(arg: any, progress: IProgress<IProgressStep> | undefined = undefined, resource: URI | null = null): Promise<any> {
		const edits = this.createEdits(arg, resource);

		// Save each file once, including notebooks with matches in multiple cells.
		const files = new ResourceSet();
		const notebooks = new ResourceSet();
		for (const { resource } of edits) {
			if (resource.scheme === network.Schemas.vscodeNotebookCell) {
				const notebook = CellUri.parse(resource)?.notebook;
				if (notebook) {
					notebooks.add(notebook);
				}
			} else {
				files.add(resource);
			}
		}

		const disposables = new DisposableStore();
		try {
			// Auto-save can clean a queued model before its explicit save runs format-on-save.
			for (const target of Iterable.concat(files, notebooks)) {
				disposables.add(this.filesConfigurationService.disableAutoSave(target));
			}
			await this.bulkEditorService.apply(edits, { progress });

			const saves: ReplaceSave[] = [];

			// A queued save must not write edits made after Replace All, or a reopened model.
			for (const file of files) {
				const model = this.textFileService.files.get(file);
				const textModel = model?.textEditorModel;
				if (model && textModel) {
					const version = textModel.getVersionId();
					saves.push(async onWillWrite => {
						if (model.textEditorModel === textModel && !textModel.isDisposed() && textModel.getVersionId() === version) {
							return model.save({ source: ReplaceService.REPLACE_SAVE_SOURCE, onWillWrite });
						}
						return undefined;
					});
				}
			}

			for (const notebook of notebooks) {
				const model = this.notebookService.getNotebookTextModel(notebook);
				const version = model?.versionId;
				saves.push(async () => {
					const ref = await this.notebookEditorModelResolverService.resolve(notebook);
					try {
						if (!model || (ref.object.notebook === model && model.versionId === version)) {
							return await ref.object.save({ source: ReplaceService.REPLACE_SAVE_SOURCE });
						}
						return undefined;
					} finally {
						ref.dispose();
					}
				});
			}

			return await this.saveAll(saves);
		} finally {
			disposables.dispose();
		}
	}

	private async saveAll(saves: ReplaceSave[]): Promise<(boolean | undefined)[]> {
		const participants = new Limiter<void>(ReplaceService.MAX_PARALLEL_SAVE_PARTICIPANTS);
		const pending = saves.entries();
		const results: (boolean | undefined)[] = [];
		let firstError: unknown;

		const saveNext = async () => {
			for (const [index, save] of pending) {
				try {
					let result: Promise<boolean | undefined> | undefined;
					await participants.queue(async () => {
						const writing = Promise.withResolvers<void>();
						result = save(writing.resolve);
						// A skipped, joined or failed save may never start a write.
						await Promise.race([writing.promise, result]);
					});
					results[index] = await result;
				} catch (error) {
					firstError ??= error;
				}
			}
		};

		try {
			const count = Math.min(saves.length, ReplaceService.MAX_PARALLEL_SAVES);
			await Promise.all(Array.from({ length: count }, saveNext));
			if (firstError !== undefined) {
				throw firstError;
			}
			return results;
		} finally {
			participants.dispose();
		}
	}

	async openReplacePreview(element: FileMatchOrMatch, preserveFocus?: boolean, sideBySide?: boolean, pinned?: boolean): Promise<any> {
		const fileMatch = isSearchTreeMatch(element) ? element.parent() : element;

		const editor = await this.editorService.openEditor({
			original: { resource: fileMatch.resource },
			modified: { resource: toReplaceResource(fileMatch.resource) },
			label: nls.localize('fileReplaceChanges', "{0} ↔ {1} (Replace Preview)", fileMatch.name(), fileMatch.name()),
			description: this.labelService.getUriLabel(dirname(fileMatch.resource), { relative: true }),
			options: {
				preserveFocus,
				pinned,
				revealIfVisible: true
			}
		});
		const input = editor?.input;
		const disposable = fileMatch.onDispose(() => {
			input?.dispose();
			disposable.dispose();
		});
		await this.updateReplacePreview(fileMatch);
		if (editor) {
			const editorControl = editor.getControl();
			if (isSearchTreeMatch(element) && editorControl) {
				editorControl.revealLineInCenter(element.range().startLineNumber, ScrollType.Immediate);
			}
		}
	}

	async updateReplacePreview(fileMatch: ISearchTreeFileMatch, override: boolean = false): Promise<void> {
		const replacePreviewUri = toReplaceResource(fileMatch.resource);
		const [sourceModelRef, replaceModelRef] = await Promise.all([this.textModelResolverService.createModelReference(fileMatch.resource), this.textModelResolverService.createModelReference(replacePreviewUri)]);
		const sourceModel = sourceModelRef.object.textEditorModel;
		const replaceModel = replaceModelRef.object.textEditorModel;
		// If model is disposed do not update
		try {
			if (sourceModel && replaceModel) {
				if (override) {
					replaceModel.setValue(sourceModel.getValue());
				} else {
					replaceModel.undo();
				}
				this.applyEditsToPreview(fileMatch, replaceModel);
			}
		} finally {
			sourceModelRef.dispose();
			replaceModelRef.dispose();
		}
	}

	private applyEditsToPreview(fileMatch: ISearchTreeFileMatch, replaceModel: ITextModel): void {
		const resourceEdits = this.createEdits(fileMatch, replaceModel.uri);
		const modelEdits: ISingleEditOperation[] = [];
		for (const resourceEdit of resourceEdits) {
			modelEdits.push(EditOperation.replaceMove(
				Range.lift(resourceEdit.textEdit.range),
				resourceEdit.textEdit.text)
			);
		}
		replaceModel.pushEditOperations([], modelEdits.sort((a, b) => Range.compareRangesUsingStarts(a.range, b.range)), () => []);
	}

	private createEdits(arg: FileMatchOrMatch | ISearchTreeFileMatch[], resource: URI | null = null): ResourceTextEdit[] {
		const edits: ResourceTextEdit[] = [];

		if (isSearchTreeMatch(arg)) {
			if (!arg.isReadonly) {
				if (isIMatchInNotebook(arg)) {
					// only apply edits if it's not a webview match, since webview matches are read-only
					const match = arg;
					edits.push(this.createEdit(match, match.replaceString, match.cell?.uri));
				} else {
					const match = <ISearchTreeMatch>arg;
					edits.push(this.createEdit(match, match.replaceString, resource));
				}
			}
		}

		if (isSearchTreeFileMatch(arg)) {
			arg = [arg];
		}

		if (arg instanceof Array) {
			arg.forEach(element => {
				const fileMatch = <ISearchTreeFileMatch>element;
				if (fileMatch.count() > 0) {
					edits.push(...fileMatch.matches().flatMap(
						match => this.createEdits(match, resource)
					));
				}
			});
		}
		return edits;
	}

	private createEdit(match: ISearchTreeMatch, text: string, resource: URI | null = null): ResourceTextEdit {
		const fileMatch: ISearchTreeFileMatch = match.parent();
		return new ResourceTextEdit(
			resource ?? fileMatch.resource,
			{ range: match.range(), text }, undefined, undefined
		);
	}
}
