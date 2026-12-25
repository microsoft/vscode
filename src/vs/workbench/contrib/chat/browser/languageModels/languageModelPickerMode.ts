/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IDisposable } from '../../../../../base/common/lifecycle.js';
import { ITabBarAction } from '../../../../../platform/actionWidget/browser/tabbedActionListWidget.js';
import { ILanguageModelChatMetadataAndIdentifier } from '../../common/languageModels.js';
import { IModelConfigProperty } from './modelPickerModelConfig.js';

/** What a mode can do with the picker that shows it. */
export interface ILanguageModelPickerModeHost {
	readonly contextViewLayer: number | undefined;
	/** Shows the list for what the mode is now, such as after it is turned on or off. Leaves search unless `keepSearch`. */
	showList(keepSearch?: boolean): void;
	/** Shows a change of the mode in the row and the details of `model`, keeping the popup as it is. */
	refreshModel(model: ILanguageModelChatMetadataAndIdentifier): void;
	hide(): void;
}

/** What is chosen while a mode is on, in place of the one model that a picker otherwise chooses. */
export interface ILanguageModelPickerModeSelection {
	/** Says what to choose, above the list. */
	readonly description: string;
	/** Whether several models can be chosen, which are then shown with checkboxes. */
	readonly multiple: boolean;
	/** Whether `model` can take part. The list leaves out those that can't. */
	accepts(model: ILanguageModelChatMetadataAndIdentifier): boolean;
	isChecked(model: ILanguageModelChatMetadataAndIdentifier): boolean;
	/** Whether `model` can't be chosen for now, such as when no more can be. */
	isDisabled(model: ILanguageModelChatMetadataAndIdentifier): boolean;
	/** Chooses `model`, or no longer does. */
	select(model: ILanguageModelChatMetadataAndIdentifier): void;
	/** The settings shown on the row of `model`, given those it has by itself. */
	getSummary(model: ILanguageModelChatMetadataAndIdentifier, summary: string | undefined): string | undefined;
	/** Adds to the details of `model`, after its effort setting. */
	renderAfterEffort(container: HTMLElement, model: ILanguageModelChatMetadataAndIdentifier, effort: IModelConfigProperty, host: ILanguageModelPickerModeHost): IDisposable;
	/** The effort of `model` was changed in its details. */
	onDidChangeEffort(model: ILanguageModelChatMetadataAndIdentifier, key: string, value: unknown): void;
}

/** Another way to choose than picking one model, which the user turns on in the picker, such as choosing several of them. */
export interface ILanguageModelPickerMode {
	/** Whether the picker offers the mode now. The popup then has one size, whether the mode is on or off. */
	readonly isAvailable: boolean;
	/** Whether the picker opens with the mode on. */
	readonly isOnWhenOpened: boolean;
	/** What is chosen, while the mode is on. */
	readonly selection: ILanguageModelPickerModeSelection | undefined;
	/** The least height of the list, which leaves room for what the mode adds around it. */
	readonly minBodyHeight: number;
	/** A class of the popup while the mode is on. */
	readonly className: string;
	/** The button that turns the mode on and off. */
	getTabBarAction(host: ILanguageModelPickerModeHost): ITabBarAction;
	/** Whether the mode has something to show below the list now. */
	readonly hasFooter: boolean;
	renderFooter(container: HTMLElement, host: ILanguageModelPickerModeHost): IDisposable;
	/** Prepares the popup's element while the mode is available, such as with context keys. */
	attach(widget: HTMLElement): IDisposable;
	start(): void;
	/** Turns the mode off without what was chosen in it, such as when the picker closes. */
	cancel(): void;
	/** One model was chosen instead, so that nothing chosen in the mode applies anymore. */
	reset(): void;
}
