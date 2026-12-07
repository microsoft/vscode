/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { ITextModel } from '../../../../editor/common/model.js';
import { ILanguageService } from '../../../../editor/common/languages/language.js';
import { IModelService } from '../../../../editor/common/services/model.js';
import { ITextModelContentProvider, ITextModelService } from '../../../../editor/common/services/resolverService.js';
import { localize2 } from '../../../../nls.js';
import { Categories } from '../../../../platform/action/common/actionCommonCategories.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IAiToolUsageService } from '../common/aiToolUsage.js';
import { renderAiToolUsageReport } from './aiToolUsageReport.js';
import { AiToolUsageService } from './aiToolUsageService.js';

registerSingleton(IAiToolUsageService, AiToolUsageService, InstantiationType.Delayed);

const REPORT_URI = URI.from({ scheme: 'vscode-ai-tool-usage', path: '/AI Tool Usage Profile.md' });

class AiToolUsageContribution extends Disposable implements IWorkbenchContribution, ITextModelContentProvider {

	static readonly ID = 'workbench.contrib.aiToolUsage';

	constructor(
		// Creating the service starts observing and the daily report.
		@IAiToolUsageService private readonly _aiToolUsageService: IAiToolUsageService,
		@ITextModelService textModelService: ITextModelService,
		@IModelService private readonly _modelService: IModelService,
		@ILanguageService private readonly _languageService: ILanguageService,
	) {
		super();
		this._register(textModelService.registerTextModelContentProvider(REPORT_URI.scheme, this));
	}

	async provideTextContent(resource: URI): Promise<ITextModel> {
		const profile = this._aiToolUsageService.profile.get() ?? await this._aiToolUsageService.computeProfile(CancellationToken.None);
		return this._modelService.createModel(renderAiToolUsageReport(profile), this._languageService.createById('markdown'), resource);
	}
}

registerWorkbenchContribution2(AiToolUsageContribution.ID, AiToolUsageContribution, WorkbenchPhase.AfterRestored);

registerAction2(class ShowAiToolUsageProfileAction extends Action2 {
	constructor() {
		super({
			id: 'workbench.action.showAiToolUsageProfile',
			title: localize2('showAiToolUsageProfile', "Show AI Tool Usage Profile"),
			category: Categories.Developer,
			f1: true,
		});
	}

	async run(accessor: ServicesAccessor): Promise<void> {
		const aiToolUsageService = accessor.get(IAiToolUsageService);
		const modelService = accessor.get(IModelService);
		const editorService = accessor.get(IEditorService);
		const profile = await aiToolUsageService.computeProfile(CancellationToken.None);
		modelService.getModel(REPORT_URI)?.setValue(renderAiToolUsageReport(profile));
		await editorService.openEditor({ resource: REPORT_URI, options: { pinned: true } });
	}
});
