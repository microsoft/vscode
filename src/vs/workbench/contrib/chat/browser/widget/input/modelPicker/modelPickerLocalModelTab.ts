/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../../../../base/common/codicons.js';
import { localize } from '../../../../../../../nls.js';
import { IAccessibilityService } from '../../../../../../../platform/accessibility/common/accessibility.js';
import { IActionListItem } from '../../../../../../../platform/actionWidget/browser/actionList.js';
import { IActionWidgetDropdownAction } from '../../../../../../../platform/actionWidget/browser/actionWidgetDropdown.js';
import { IOpenerService } from '../../../../../../../platform/opener/common/opener.js';
import { ILanguageModelChatMetadataAndIdentifier, IModelConfigurationAccess } from '../../../../common/languageModels.js';
import { ILanguageModelPickerTab, ILanguageModelPickerTabDetails, ILanguageModelPickerTabHost, ILanguageModelPickerTabModel } from '../../../languageModels/languageModelPickerTab.js';
import { LocalModelCard } from './modelPickerLocalModelCard.js';
import { ILocalModelDetails, IModelPickerLocalModels } from './modelPickerLocalModelItems.js';

/**
 * The "On This Device" tab: a row per family, and a page for each. An installed family's row is also its direct
 * model's, so that each model is listed once.
 */
export class LocalModelPickerTab implements ILanguageModelPickerTab {

	readonly id = 'onDevice';
	readonly label = localize('chat.modelPicker.onDevice', "On This Device");
	readonly icon = Codicon.vm;

	constructor(
		private readonly _localModels: IModelPickerLocalModels,
		@IOpenerService private readonly _openerService: IOpenerService,
		@IAccessibilityService private readonly _accessibilityService: IAccessibilityService,
	) { }

	getItems(host: ILanguageModelPickerTabHost): IActionListItem<IActionWidgetDropdownAction>[] {
		return this._localModels.getItems(host);
	}

	getModel(model: ILanguageModelChatMetadataAndIdentifier, configurationAccess?: IModelConfigurationAccess): ILanguageModelPickerTabModel | undefined {
		const direct = this._localModels.getDirectModel(model, configurationAccess);
		return direct && { detailsId: direct.familyId, summary: direct.summary?.label, ariaDescription: direct.ariaDescription };
	}

	createDetails(familyId: string, host: ILanguageModelPickerTabHost): ILanguageModelPickerTabDetails | undefined {
		const details = this._getDetails(familyId, host);
		return details && new LocalModelCard(details, this._openerService, this._accessibilityService);
	}

	updateDetails(page: ILanguageModelPickerTabDetails, host: ILanguageModelPickerTabHost): boolean {
		if (!(page instanceof LocalModelCard)) {
			return false;
		}
		const details = this._getDetails(page.detailsId, host);
		if (!details) {
			return false;
		}
		page.update(details);
		return true;
	}

	/** What a family's page shows, with its direct model and the chat's configuration of it. */
	private _getDetails(familyId: string, host: ILanguageModelPickerTabHost): ILocalModelDetails | undefined {
		const details = this._localModels.getDetails(familyId);
		if (!details) {
			return undefined;
		}
		const model = host.models.find(candidate => this._localModels.getDirectModel(candidate)?.familyId === familyId);
		return {
			...details,
			autoModelFusion: host.autoModelFusion,
			directModel: model && {
				model,
				configurationAccess: host.configurationAccess,
				onDidChangeConfiguration: (...change) => host.onDidChangeConfiguration(model, ...change),
			},
		};
	}
}
