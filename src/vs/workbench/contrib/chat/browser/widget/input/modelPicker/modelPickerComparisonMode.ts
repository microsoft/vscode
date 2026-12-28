/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as dom from '../../../../../../../base/browser/dom.js';
import { status } from '../../../../../../../base/browser/ui/aria/aria.js';
import { Button } from '../../../../../../../base/browser/ui/button/button.js';
import { renderLabelWithIcons } from '../../../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { SelectBox } from '../../../../../../../base/browser/ui/selectBox/selectBox.js';
import { Codicon } from '../../../../../../../base/common/codicons.js';
import { Disposable, DisposableStore, IDisposable } from '../../../../../../../base/common/lifecycle.js';
import { autorun } from '../../../../../../../base/common/observable.js';
import { ThemeIcon } from '../../../../../../../base/common/themables.js';
import { localize } from '../../../../../../../nls.js';
import { ITabBarAction } from '../../../../../../../platform/actionWidget/browser/tabbedActionListWidget.js';
import { IContextKeyService } from '../../../../../../../platform/contextkey/common/contextkey.js';
import { IContextViewService } from '../../../../../../../platform/contextview/browser/contextView.js';
import { IKeybindingService } from '../../../../../../../platform/keybinding/common/keybinding.js';
import { defaultButtonStyles, defaultSelectBoxStyles } from '../../../../../../../platform/theme/browser/defaultStyles.js';
import { ILanguageModelChatMetadataAndIdentifier } from '../../../../common/languageModels.js';
import { ILanguageModelPickerMode, ILanguageModelPickerModeHost, ILanguageModelPickerModeSelection } from '../../../languageModels/languageModelPickerMode.js';
import { renderModelCardSection } from '../../../languageModels/modelPickerCard.js';
import { getModelConfigChoices, IModelConfigProperty } from '../../../languageModels/modelPickerModelConfig.js';
import { IModelPickerComparison, IModelPickerComparisonState, isModelComparisonSupported, ModelComparisonAvailableContext, ModelComparisonPickerFocusedContext } from './modelPickerComparison.js';

function isComparisonConfigurationValue(value: unknown): value is string | number | boolean | null {
	return value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
}

/** Chooses the models of a comparison in the model picker, one step after another. */
export class ModelPickerComparisonMode implements ILanguageModelPickerMode {

	readonly className = 'model-picker-comparison';
	/** Leaves room for the instructions, two lines of actions and three model rows. */
	readonly minBodyHeight = 216;
	/** Set while Done closes the picker, so that its owner can tell. */
	private _finished = false;

	constructor(
		private readonly _comparison: IModelPickerComparison,
		@IContextKeyService private readonly _contextKeyService: IContextKeyService,
		@IContextViewService private readonly _contextViewService: IContextViewService,
		@IKeybindingService private readonly _keybindingService: IKeybindingService,
	) { }

	get isAvailable(): boolean {
		return this._comparison.available.get();
	}

	get isOnWhenOpened(): boolean {
		return !!this._comparison.summary.get();
	}

	get selection(): ILanguageModelPickerModeSelection | undefined {
		const step = this._comparison.state.get();
		return step && new ComparisonStepSelection(this._comparison, step);
	}

	get hasFooter(): boolean {
		return !!this._comparison.state.get() || !!this._comparison.showPickerHint?.get();
	}

	/** Whether the picker closed because the comparison was completed, so that the user is ready to write the prompt. Asked once per close. */
	takeFinished(): boolean {
		const finished = this._finished;
		this._finished = false;
		return finished;
	}

	start(): void {
		this._comparison.start();
	}

	cancel(): void {
		this._comparison.cancel();
	}

	reset(): void {
		this._comparison.reset();
	}

	attach(widget: HTMLElement): IDisposable {
		const context = this._contextKeyService.createScoped(widget);
		ModelComparisonAvailableContext.bindTo(context).set(true);
		ModelComparisonPickerFocusedContext.bindTo(context).set(true);
		return context;
	}

	getTabBarAction(host: ILanguageModelPickerModeHost): ITabBarAction {
		const comparison = this._comparison;
		const label = this._labelWithKeybinding(comparison.label);
		const description = comparison.description?.get();
		const isOn = !!comparison.state.get();
		return {
			id: 'comparison',
			icon: Codicon.compare,
			tooltip: description ? localize('comparisonTooltip', "{0}\n\n{1}", label, description) : label,
			// Grouped with Search at the end of the tab bar, away from the provider tabs.
			alignEnd: true,
			useManagedHover: true,
			checked: isOn,
			preserveFocus: true,
			render: !isOn && !comparison.summary.get() && comparison.renderToggle
				? button => comparison.renderToggle!(button)
				: undefined,
			run: () => {
				if (comparison.state.get()) {
					comparison.cancel();
				} else {
					comparison.start();
				}
				host.showList(true);
			},
		};
	}

	renderFooter(container: HTMLElement, host: ILanguageModelPickerModeHost): IDisposable {
		const step = this._comparison.state.get();
		return step ? this._renderStepFooter(container, step, host) : this._renderStartFooter(container, host);
	}

	private _labelWithKeybinding(label: string, context?: IContextKeyService): string {
		const commandId = this._comparison.startCommandId;
		const keybinding = commandId ? this._keybindingService.lookupKeybinding(commandId, context)?.getLabel() : undefined;
		return keybinding ? localize('modelPicker.comparison.withKeybinding', "{0} ({1})", label, keybinding) : label;
	}

	/** Shows the step that `move` leads to, and announces it. */
	private _showStep(move: () => void, host: ILanguageModelPickerModeHost): void {
		move();
		host.showList();
		status(this._comparison.state.get()!.title);
	}

	private _renderStartFooter(container: HTMLElement, host: ILanguageModelPickerModeHost): IDisposable {
		const store = new DisposableStore();
		const context = store.add(this._contextKeyService.createScoped(container));
		ModelComparisonAvailableContext.bindTo(context).set(true);
		ModelComparisonPickerFocusedContext.bindTo(context).set(true);
		const hint = this._labelWithKeybinding(localize('modelPicker.comparison.start', "Send Query to Multiple Models"), context);
		const button = store.add(new Button(container, { ...defaultButtonStyles, secondary: true, ariaLabel: hint }));
		button.label = hint;
		store.add(button.onDidClick(() => this._showStep(() => this._comparison.start(), host)));
		return store;
	}

	private _renderStepFooter(container: HTMLElement, step: IModelPickerComparisonState, host: ILanguageModelPickerModeHost): IDisposable {
		const store = new DisposableStore();
		const comparison = this._comparison;
		container.classList.add('model-picker-comparison-footer');
		if (step.count) {
			const count = step.count;
			const row = dom.append(container, dom.$('.model-picker-comparison-count'));
			dom.append(row, dom.$('span')).textContent = count.label;
			const select = store.add(new SelectBox(
				Array.from({ length: count.max - count.min + 1 }, (_, index) => ({ text: String(index + count.min) })),
				count.value - count.min, this._contextViewService, defaultSelectBoxStyles,
				{ ariaLabel: count.label, contextViewLayer: (host.contextViewLayer ?? 0) + 1 },
			));
			select.render(row);
			store.add(select.onDidSelect(event => comparison.setCount(event.index + count.min)));
		}
		const actions = dom.append(container, dom.$('.model-picker-comparison-actions'));
		const leading = dom.append(actions, dom.$('.model-picker-comparison-leading'));
		let stepStatus: HTMLElement | undefined;
		if (step.canGoBack) {
			const backLabel = step.backLabel ?? localize('modelPicker.comparison.back', "Back");
			// Unthemed, so the quiet text style from CSS applies instead of the secondary button fill.
			const back = store.add(new Button(leading, {
				...defaultButtonStyles, secondary: true, supportIcons: true, ariaLabel: backLabel,
				buttonSecondaryBackground: undefined, buttonSecondaryHoverBackground: undefined, buttonSecondaryForeground: undefined, buttonSecondaryBorder: undefined,
			}));
			back.label = `$(${Codicon.chevronLeft.id}) ${backLabel}`;
			back.element.classList.add('model-picker-comparison-back');
			store.add(back.onDidClick(() => this._showStep(() => comparison.back(), host)));
		} else {
			stepStatus = dom.append(leading, dom.$('span.model-picker-comparison-status'));
		}
		// Done and Next keep their places and are disabled until the selection can be used.
		const trailing = dom.append(actions, dom.$('.model-picker-comparison-trailing'));
		const done = store.add(new Button(trailing, { ...defaultButtonStyles }));
		done.label = localize('modelPicker.comparison.done', "Done");
		done.element.classList.add('model-picker-comparison-done');
		store.add(done.onDidClick(() => {
			comparison.finish();
			this._finished = true;
			host.hide();
		}));
		const next = store.add(new Button(trailing, { ...defaultButtonStyles, secondary: true }));
		next.label = step.nextLabel ?? localize('modelPicker.comparison.next', "Next");
		next.element.classList.add('model-picker-comparison-next');
		store.add(next.onDidClick(() => this._showStep(() => comparison.next(), host)));
		// Checking a model updates the rows in place, so the footer follows the comparison state.
		store.add(autorun(reader => {
			const current = comparison.state.read(reader);
			if (!current) {
				return;
			}
			done.enabled = current.canFinish;
			next.enabled = current.canGoNext;
			dom.setVisibility(current.hasNextStep ?? current.canGoNext, next.element);
			if (stepStatus) {
				stepStatus.textContent = current.status?.text ?? '';
				stepStatus.classList.toggle('warning', !!current.status?.warning);
			}
		}));
		return store;
	}
}

/** What one step of a comparison chooses. */
class ComparisonStepSelection implements ILanguageModelPickerModeSelection {

	readonly description: string;
	readonly multiple: boolean;

	constructor(
		private readonly _comparison: IModelPickerComparison,
		private readonly _step: IModelPickerComparisonState,
	) {
		this.description = _step.description;
		this.multiple = _step.multiple;
	}

	accepts(model: ILanguageModelChatMetadataAndIdentifier): boolean {
		return isModelComparisonSupported(model);
	}

	isChecked(model: ILanguageModelChatMetadataAndIdentifier): boolean {
		return this._step.selectedModelIds.includes(model.identifier);
	}

	isDisabled(model: ILanguageModelChatMetadataAndIdentifier): boolean {
		return this.multiple && !this.isChecked(model) && this._step.selectedModelIds.length >= this._step.maxSelections;
	}

	select(model: ILanguageModelChatMetadataAndIdentifier): void {
		this._comparison.select(model.identifier);
	}

	getSummary(model: ILanguageModelChatMetadataAndIdentifier, summary: string | undefined): string | undefined {
		// A compared row with variants also names how many extra attempts of it are queued, e.g.
		// "High · 1M +1", so the list reflects the comparison's real attempt count at a glance.
		const variants = this._isAttempt(model) ? this._comparison.getVariants(model.identifier) : [];
		return variants.length && summary ? localize('chat.modelPicker.comparisonSummaryWithVariants', "{0} +{1}", summary, variants.length) : summary;
	}

	/**
	 * Lets a checked model be added again at another thinking effort, so e.g. "GPT-5.5 High" and "GPT-5.5 Max"
	 * can run as two separate attempts. Each choice not already queued is one click to add; queued variants
	 * list beside a remove action.
	 */
	renderAfterEffort(container: HTMLElement, model: ILanguageModelChatMetadataAndIdentifier, effort: IModelConfigProperty, host: ILanguageModelPickerModeHost): IDisposable {
		if (!this._isAttempt(model)) {
			return Disposable.None;
		}
		const variants = this._comparison.getVariants(model.identifier);
		const baseConfiguration = isComparisonConfigurationValue(effort.value) ? { [effort.key]: effort.value } : undefined;
		const addable = getModelConfigChoices(effort).filter(choice => !choice.checked && !variants.some(variant => variant.configuration[effort.key] === choice.value));
		if (!addable.length && !variants.length) {
			return Disposable.None;
		}
		const store = new DisposableStore();
		const section = renderModelCardSection(container, localize('chat.modelPicker.compareEffort', "Compare at another effort"));
		const chips = dom.append(section, dom.$('.chat-model-card-comparison-variant-chips'));
		variants.forEach((variant, index) => {
			const chip = dom.append(chips, dom.$('span.chat-model-card-comparison-variant-chip.added', undefined, variant.label));
			const remove = dom.append(chip, dom.$<HTMLButtonElement>('button.chat-model-card-comparison-variant-remove' + ThemeIcon.asCSSSelector(Codicon.close)));
			remove.type = 'button';
			remove.setAttribute('aria-label', localize('chat.modelPicker.removeVariant', "Remove the {0} attempt", variant.label));
			store.add(dom.addDisposableListener(remove, dom.EventType.CLICK, () => {
				this._comparison.removeVariant(model.identifier, index);
				host.refreshModel(model);
			}));
		});
		for (const choice of addable) {
			const chip = dom.append(chips, dom.$('button.chat-model-card-comparison-variant-chip.addable', { 'aria-label': localize('chat.modelPicker.addVariant', "Also compare at {0}", choice.label) }));
			dom.reset(chip, ...renderLabelWithIcons(`$(${Codicon.add.id}) ${choice.label}`));
			store.add(dom.addDisposableListener(chip, dom.EventType.CLICK, () => {
				this._comparison.addVariant(model.identifier, { [effort.key]: choice.value }, choice.label, baseConfiguration);
				host.refreshModel(model);
			}));
		}
		return store;
	}

	onDidChangeEffort(model: ILanguageModelChatMetadataAndIdentifier, key: string, value: unknown): void {
		if (isComparisonConfigurationValue(value)) {
			this._comparison.reconcileVariants?.(model.identifier, { [key]: value });
		}
	}

	/** Whether `model` is one of the attempts being chosen, rather than the one model of another step. */
	private _isAttempt(model: ILanguageModelChatMetadataAndIdentifier): boolean {
		return this.multiple && this.isChecked(model);
	}
}
