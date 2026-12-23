/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/languageModelSelectBox.css';
import * as dom from '../../../../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../../../../base/browser/keyboardEvent.js';
import { getDefaultHoverDelegate } from '../../../../../../../base/browser/ui/hover/hoverDelegateFactory.js';
import { renderIcon } from '../../../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Codicon } from '../../../../../../../base/common/codicons.js';
import { Emitter, Event } from '../../../../../../../base/common/event.js';
import { KeyCode, KeyMod } from '../../../../../../../base/common/keyCodes.js';
import { Disposable, toDisposable } from '../../../../../../../base/common/lifecycle.js';
import { autorun, IObservable } from '../../../../../../../base/common/observable.js';
import { localize } from '../../../../../../../nls.js';
import { AnchorPosition } from '../../../../../../../base/common/layout.js';
import { IContextViewService } from '../../../../../../../platform/contextview/browser/contextView.js';
import { IHoverService } from '../../../../../../../platform/hover/browser/hover.js';
import { IInstantiationService } from '../../../../../../../platform/instantiation/common/instantiation.js';
import { getLanguageModelDisplayNameWithSubscriptionSource } from '../../../../common/languageModelSourcePresentation.js';
import { ILanguageModelChatMetadataAndIdentifier, ILanguageModelsService, IModelConfigurationAccess } from '../../../../common/languageModels.js';
import { LanguageModelPicker, LanguageModelPickerSelectionSource } from './languageModelPicker.js';
import { getModelConfigDescription, getModelConfigSummary } from './modelPickerModelConfig.js';

export interface ILanguageModelSelectBoxSelectionEvent {
	readonly model: ILanguageModelChatMetadataAndIdentifier;
	readonly source: LanguageModelPickerSelectionSource;
}

export interface ILanguageModelSelectBoxOptions {
	/** The models to choose from. */
	readonly models: IObservable<readonly ILanguageModelChatMetadataAndIdentifier[]>;
	/** The model shown as chosen. The picker reports a choice with {@link LanguageModelSelectBox.onDidSelectModel}, and the host sets this. */
	readonly selectedModel: IObservable<ILanguageModelChatMetadataAndIdentifier | undefined>;
	/**
	 * Where a model's settings, such as its effort and context, are read and written. Defaults to the
	 * user's settings for each model. A host that keeps settings of its own, such as a file it edits,
	 * provides them here.
	 */
	readonly modelConfiguration?: IModelConfigurationAccess;
	/** Names the picker for assistive technology, such as "Route 1 model". */
	readonly ariaLabel?: string;
	/** For a host shown above other layers, such as a modal editor, which needs the list on top of it. */
	readonly contextViewLayer?: number;
	/** Where the picker opens relative to the field. Defaults to below for form layouts. */
	readonly preferredAnchorPosition?: AnchorPosition;
}

/**
 * A form field for choosing a language model and its settings, such as its effort and context:
 * it shows the chosen model as a row of the models list does, and opens that list beside it.
 */
export class LanguageModelSelectBox extends Disposable {

	private readonly _onDidSelectModel = this._register(new Emitter<ILanguageModelSelectBoxSelectionEvent>());
	/** Fires when the picker changes selection, distinguishing explicit choices from automatic fallbacks. */
	readonly onDidSelectModel: Event<ILanguageModelSelectBoxSelectionEvent> = this._onDidSelectModel.event;

	private readonly _popup: LanguageModelPicker;
	private readonly _element: HTMLElement;
	private readonly _button: HTMLButtonElement;
	private readonly _model: HTMLElement;
	private readonly _settings: HTMLElement;
	private _tooltip = '';

	constructor(
		container: HTMLElement,
		private readonly _options: ILanguageModelSelectBoxOptions,
		@IInstantiationService instantiationService: IInstantiationService,
		@ILanguageModelsService private readonly _languageModelsService: ILanguageModelsService,
		@IHoverService hoverService: IHoverService,
		@IContextViewService contextViewService: IContextViewService,
	) {
		super();
		this._element = dom.append(container, dom.$('.language-model-select-box'));
		this._register(toDisposable(() => this._element.remove()));
		// Not a `Button`, which takes Escape and drops the focus: the form around the field decides what Escape does.
		this._button = dom.append(this._element, dom.$<HTMLButtonElement>('button.language-model-select-box-button', { type: 'button' }));
		this._button.setAttribute('aria-haspopup', 'dialog');
		this._button.setAttribute('aria-expanded', 'false');
		this._model = dom.append(this._button, dom.$('span.language-model-select-box-model'));
		this._settings = dom.append(this._button, dom.$('span.language-model-select-box-settings'));
		const chevron = dom.append(this._button, renderIcon(Codicon.chevronDown));
		chevron.classList.add('language-model-select-box-chevron');
		chevron.ariaHidden = 'true';
		// While the list is open, what it puts over the window takes a press here, which closes it. The button isn't clicked then.
		this._register(dom.addDisposableListener(this._button, dom.EventType.CLICK, () => this.open()));
		this._register(dom.addDisposableListener(this._button, dom.EventType.KEY_DOWN, e => {
			const event = new StandardKeyboardEvent(e);
			if ([KeyCode.Enter, KeyCode.Space, KeyCode.DownArrow, KeyCode.UpArrow, KeyMod.Alt | KeyCode.DownArrow, KeyMod.Alt | KeyCode.UpArrow].some(key => event.equals(key))) {
				dom.EventHelper.stop(event, true);
				this.open();
			}
		}));
		this._register(hoverService.setupManagedHover(getDefaultHoverDelegate('mouse'), this._button, () => this._tooltip));

		this._popup = this._register(instantiationService.createInstance(LanguageModelPicker));
		this._register(this._popup.onDidHide(() => {
			this._element.classList.remove('open');
			this._button.setAttribute('aria-expanded', 'false');
			// Focus that was in the popup, or left with it, returns to the field that opened it.
			const focused = dom.getActiveElement();
			if (this._button.isConnected && (focused === dom.getActiveDocument().body || contextViewService.getContextViewElement().contains(focused))) {
				this._button.focus();
			}
		}));
		this._register(autorun(reader => {
			const models = _options.models.read(reader);
			if (this._popup.isVisible) {
				this._popup.refresh(models);
			}
			this._render();
		}));
		this._register(autorun(reader => {
			const selected = _options.selectedModel.read(reader);
			if (this._popup.isVisible) {
				this._popup.setSelectedModel(selected?.identifier);
			}
			this._render();
		}));
		// The user's own settings for a model report a change as one to the models.
		const onDidChangeSettings = _options.modelConfiguration ? _options.modelConfiguration.onDidChange : _languageModelsService.onDidChangeLanguageModels;
		if (onDidChangeSettings) {
			this._register(onDidChangeSettings(() => this._render()));
		}
	}

	/** The picker's outermost element. */
	get element(): HTMLElement {
		return this._element;
	}

	/** Opens the list of models beside the picker, or closes it when it is open. */
	open(): void {
		if (this._button.disabled) {
			return;
		}
		if (this._popup.isVisible) {
			this._popup.hide();
			return;
		}
		this._element.classList.add('open');
		this._button.setAttribute('aria-expanded', 'true');
		this._popup.show(this._element, {
			models: this._options.models.get(),
			selectedModelId: this._options.selectedModel.get()?.identifier,
			configurationAccess: this._options.modelConfiguration,
			preferredAnchorPosition: this._options.preferredAnchorPosition ?? AnchorPosition.BELOW,
			onSelect: (model, source) => {
				this._onDidSelectModel.fire({ model, source });
				// The popup takes the model as chosen before the host is told, and the host may keep another.
				this._popup.setSelectedModel(this._options.selectedModel.get()?.identifier);
			},
			onConfigurationChanged: () => this._render(),
		}, undefined, false, this._options.contextViewLayer);
		if (!this._popup.isVisible) {
			// There was nothing to list.
			this._element.classList.remove('open');
			this._button.setAttribute('aria-expanded', 'false');
		}
	}

	focus(): void {
		this._button.focus();
	}

	setEnabled(enabled: boolean): void {
		this._button.disabled = !enabled;
		this._element.classList.toggle('disabled', !enabled);
		if (!enabled) {
			this._popup.hide();
		}
	}

	private _render(): void {
		const model = this._options.selectedModel.get();
		const configuration = this._options.modelConfiguration ?? this._languageModelsService;
		const name = model
			? getLanguageModelDisplayNameWithSubscriptionSource(model)
			: this._options.models.get().length
				? localize('languageModelSelectBox.placeholder', "Choose a Model")
				: localize('languageModelSelectBox.noModels', "No models available");
		const settings = model ? getModelConfigSummary(model, configuration) : undefined;
		this._model.textContent = name;
		this._settings.textContent = settings ?? '';
		this._settings.hidden = !settings;
		// The settings are read out by name, such as "Effort Level: High", rather than as the short summary shown.
		const value = model && settings ? localize('languageModelSelectBox.value', "{0}, {1}", name, getModelConfigDescription(model, configuration) ?? settings) : name;
		this._button.setAttribute('aria-label', this._options.ariaLabel ? localize('languageModelSelectBox.ariaLabel', "{0}: {1}", this._options.ariaLabel, value) : value);
		this._tooltip = settings ? localize('languageModelSelectBox.tooltip', "{0} · {1}", name, settings) : name;
	}
}
