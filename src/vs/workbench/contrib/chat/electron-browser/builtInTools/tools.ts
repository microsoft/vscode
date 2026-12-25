/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../../base/common/lifecycle.js';
import { dirname, extUri } from '../../../../../base/common/resources.js';
import { IFileDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { IWorkbenchContribution } from '../../../../common/contributions.js';
import { ChatExternalPathConfirmationContribution } from '../../common/tools/builtinTools/chatExternalPathConfirmation.js';
import { ILanguageModelToolsConfirmationService } from '../../common/tools/languageModelToolsConfirmationService.js';
import { ILanguageModelToolsService } from '../../common/tools/languageModelToolsService.js';
import { findRepositoryRoot } from '../../common/promptSyntax/utils/repositoryRoot.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { FetchWebPageTool, FetchWebPageToolData } from './fetchPageTool.js';

export class NativeBuiltinToolsContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'chat.nativeBuiltinTools';

	constructor(
		@ILanguageModelToolsService toolsService: ILanguageModelToolsService,
		@IInstantiationService instantiationService: IInstantiationService,
		@ILanguageModelToolsConfirmationService confirmationService: ILanguageModelToolsConfirmationService,
		@IFileService fileService: IFileService,
		@IStorageService storageService: IStorageService,
		@IFileDialogService fileDialogService: IFileDialogService,
		@ILabelService labelService: ILabelService,
		@IPathService pathService: IPathService,
	) {
		super();

		const editTool = instantiationService.createInstance(FetchWebPageTool);
		this._register(toolsService.registerTool(FetchWebPageToolData, editTool));

		// Register external path confirmation contribution for read_file and list_dir
		// They share the same allowlist so approving a folder for reading files also allows listing that directory
		const externalPathConfirmation = new ChatExternalPathConfirmationContribution(
			undefined,
			labelService,
			async pathUri => {
				const root = await findRepositoryRoot(fileService, dirname(pathUri), await pathService.userHome());
				const resolvedRoot = root && await fileService.realpath(root, { strict: true });
				return resolvedRoot && extUri.isEqual(root, resolvedRoot) && extUri.isEqualOrParent(pathUri, resolvedRoot) ? resolvedRoot : undefined;
			},
			storageService,
			async () => {
				const result = await fileDialogService.showOpenDialog({
					canSelectFolders: true,
					canSelectFiles: false,
					canSelectMany: false,
				});
				// Read targets are checked by their resolved location, so store the picked folder the same way.
				return result?.[0] && await fileService.realpath(result[0], { strict: true }).catch(() => undefined);
			}
		);
		this._register(externalPathConfirmation);

		this._register(confirmationService.registerConfirmationContribution(
			'copilot_readFile',
			externalPathConfirmation
		));

		this._register(confirmationService.registerConfirmationContribution(
			'copilot_listDirectory',
			externalPathConfirmation
		));
	}
}
