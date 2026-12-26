/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IAction, toAction } from '../../../../../base/common/actions.js';
import { IDisposable } from '../../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { localize } from '../../../../../nls.js';
import { IActionListItem } from '../../../../../platform/actionWidget/browser/actionList.js';
import { IActionWidgetDropdownAction } from '../../../../../platform/actionWidget/browser/actionWidgetDropdown.js';
import { ILanguageModelChatMetadataAndIdentifier } from '../../common/languageModels.js';
import { IModelConfigurationAccess, ModelConfigChangeListener } from './modelPickerModelConfig.js';

/** Id of the row action that opens a details page of a host's tab. */
export const TAB_DETAILS_ACTION_ID = 'chat.modelPicker.tabDetails';

/** Prefix of the ids of a host tab's rows that don't select a model; the rest is the id of the row's details page. */
const TAB_DETAILS_ROW_PREFIX = 'tabDetails:';

/** The id of a row of a host's tab that has a details page but no model to select. */
export function getTabDetailsRowId(detailsId: string): string {
	return `${TAB_DETAILS_ROW_PREFIX}${detailsId}`;
}

/** The details page of the row {@link getTabDetailsRowId} named, or `undefined` for any other row. */
export function getTabDetailsIdOfRow(rowId: string): string | undefined {
	return rowId.startsWith(TAB_DETAILS_ROW_PREFIX) ? rowId.slice(TAB_DETAILS_ROW_PREFIX.length) : undefined;
}

/** The action on a row that opens its details page in a host's tab, labelled with `summary` as any model's is. */
export function createTabDetailsAction(name: string, run: () => void, summary?: string): IAction {
	return toAction({
		id: TAB_DETAILS_ACTION_ID,
		label: summary ?? localize('chat.modelPicker.details', "Details"),
		tooltip: summary
			? localize('chat.modelPicker.configurationDetails', "{0} Details, {1}", name, summary)
			: localize('chat.modelPicker.modelDetails', "{0} Details", name),
		run,
	});
}

/** What a host's tab works with: the picker's state at the time, and what its rows and pages can do. */
export interface ILanguageModelPickerTabHost {
	/** The models that the tab lists, see {@link ILanguageModelPickerTab.getModel}. */
	readonly models: readonly ILanguageModelChatMetadataAndIdentifier[];
	readonly selectedModelId: string | undefined;
	readonly configurationAccess: IModelConfigurationAccess;
	/** Whether the picker's Auto model, which is not among `models`, is presented as Copilot Fusion. */
	readonly autoModelFusion: boolean;
	select(model: ILanguageModelChatMetadataAndIdentifier): void;
	showDetails(detailsId: string): void;
	/** Reports that a details page changed a setting of `model`. */
	onDidChangeConfiguration(model: ILanguageModelChatMetadataAndIdentifier, ...change: Parameters<ModelConfigChangeListener>): void;
}

/** How a model of a host's tab is described where it is listed among others, such as in search results. */
export interface ILanguageModelPickerTabModel {
	/** The tab's page that has the model's details. */
	readonly detailsId: string;
	/** The settings the model runs with, shown on its details button. */
	readonly summary: string | undefined;
	readonly ariaDescription: string;
}

/** A page of a host's tab, shown over the list as a model's details are. */
export interface ILanguageModelPickerTabDetails extends IDisposable {
	readonly detailsId: string;
	/** What the page is about, such as a model's name. */
	readonly name: string;
	readonly headerElement: HTMLElement;
	readonly element: HTMLElement;
}

/**
 * A tab of the host's own, for models that it lists and describes in its own way. It is a snapshot: a host
 * whose content changes gives the picker another one with `setHostTab`.
 */
export interface ILanguageModelPickerTab {
	readonly id: string;
	readonly label: string;
	readonly icon: ThemeIcon;
	getItems(host: ILanguageModelPickerTabHost): IActionListItem<IActionWidgetDropdownAction>[];
	/** How the tab describes `model`, or `undefined` when it does not list it. A model it lists is in no other tab. */
	getModel(model: ILanguageModelChatMetadataAndIdentifier, configurationAccess?: IModelConfigurationAccess): ILanguageModelPickerTabModel | undefined;
	createDetails(detailsId: string, host: ILanguageModelPickerTabHost): ILanguageModelPickerTabDetails | undefined;
	/** Shows the tab's content in a page that an earlier snapshot created. Returns false when the page has nothing to show anymore. */
	updateDetails(details: ILanguageModelPickerTabDetails, host: ILanguageModelPickerTabHost): boolean;
}
