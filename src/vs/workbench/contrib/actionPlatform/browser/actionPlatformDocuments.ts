/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { ITextModel } from '../../../../editor/common/model.js';
import { ILanguageService } from '../../../../editor/common/languages/language.js';
import { IModelService } from '../../../../editor/common/services/model.js';
import { ITextModelContentProvider, ITextModelService } from '../../../../editor/common/services/resolverService.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';

export const ACTION_PLATFORM_DOCUMENT_SCHEME = 'action-platform';

export const IActionPlatformDocuments = createDecorator<IActionPlatformDocuments>('actionPlatformDocuments');

export interface IActionPlatformDocuments {
	readonly _serviceBrand: undefined;
	open(path: string, content: string, languageId: string): Promise<void>;
}

export class ActionPlatformDocuments extends Disposable implements IActionPlatformDocuments, ITextModelContentProvider {

	declare readonly _serviceBrand: undefined;

	private readonly contents = new Map<string, { readonly content: string; readonly languageId: string }>();

	constructor(
		@ITextModelService textModelService: ITextModelService,
		@IModelService private readonly modelService: IModelService,
		@ILanguageService private readonly languageService: ILanguageService,
		@IEditorService private readonly editorService: IEditorService,
	) {
		super();
		this._register(textModelService.registerTextModelContentProvider(ACTION_PLATFORM_DOCUMENT_SCHEME, this));
	}

	async provideTextContent(resource: URI): Promise<ITextModel | null> {
		const entry = this.contents.get(resource.toString());

		if (!entry) {
			return null;
		}

		return this.modelService.getModel(resource) ?? this.modelService.createModel(entry.content, this.languageService.createById(entry.languageId), resource);
	}

	async open(path: string, content: string, languageId: string): Promise<void> {
		const resource = URI.from({ scheme: ACTION_PLATFORM_DOCUMENT_SCHEME, path: `/${path.replace(/^\/+/, '')}` });

		this.contents.set(resource.toString(), { content, languageId });
		this.modelService.getModel(resource)?.setValue(content);
		await this.editorService.openEditor({ resource, options: { pinned: true } });
	}
}

registerSingleton(IActionPlatformDocuments, ActionPlatformDocuments, InstantiationType.Delayed);
