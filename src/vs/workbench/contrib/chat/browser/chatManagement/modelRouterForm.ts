/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../../../mcp/browser/media/mcpServerConfigurationForm.css';
import * as DOM from '../../../../../base/browser/dom.js';
import { StandardKeyboardEvent } from '../../../../../base/browser/keyboardEvent.js';
import { status } from '../../../../../base/browser/ui/aria/aria.js';
import { ActionBar } from '../../../../../base/browser/ui/actionbar/actionbar.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { HoverStyle } from '../../../../../base/browser/ui/hover/hover.js';
import { renderIcon } from '../../../../../base/browser/ui/iconLabel/iconLabels.js';
import { InputBox, MessageType } from '../../../../../base/browser/ui/inputbox/inputBox.js';
import { ISelectOptionItem, SelectBox } from '../../../../../base/browser/ui/selectBox/selectBox.js';
import { IRadioOptionItem, Radio } from '../../../../../base/browser/ui/radio/radio.js';
import { Checkbox } from '../../../../../base/browser/ui/toggle/toggle.js';
import { Action } from '../../../../../base/common/actions.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { getErrorMessage } from '../../../../../base/common/errors.js';
import { KeyCode } from '../../../../../base/common/keyCodes.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Disposable, DisposableStore } from '../../../../../base/common/lifecycle.js';
import { formatTokenCount } from '../../../../../base/common/numbers.js';
import { equals } from '../../../../../base/common/objects.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { getFusionAutoModeTierLabel } from '../../../../../platform/agentHost/common/autoModeTiers.js';
import { isSameModelReference, MODEL_ROUTER_FUSION_FALLBACK, MODEL_ROUTER_MAX_ROUTES, ModelRouterContextSize, ModelRouterEffortLevel, ModelRouterFusionFallback, modelRouterFusionFallbacks, ModelRouterSwitching } from '../../../../../platform/agentHost/common/modelRouter.js';
import { getReasoningEffortLabel, reasoningEffortLevels } from '../../../../../platform/agentHost/common/reasoningEffort.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { IContextKey, IContextKeyService, RawContextKey } from '../../../../../platform/contextkey/common/contextkey.js';
import { IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { hasNativeContextMenu } from '../../../../../platform/window/common/window.js';
import { ILabelService } from '../../../../../platform/label/common/label.js';
import { defaultButtonStyles, defaultCheckboxStyles, defaultSelectBoxStyles, getInputBoxStyle } from '../../../../../platform/theme/browser/defaultStyles.js';
import { settingsTextInputBorder } from '../../../preferences/common/settingsEditorColorRegistry.js';
import { IconPicker } from '../../../../services/userDataProfile/browser/iconPicker.js';
import { getModelRouterIcon } from '../widget/input/modelPicker/modelProviderIcons.js';
import { IModelRouterFusion, IModelRouterFusionLevel, IOpenedModelRouter, IRoutableModel, ModelRoutersViewModel } from './modelRoutersViewModel.js';

const $ = DOM.$;

/** Whether the focus is in a model router form that holds something other than what it opened with. */
export const ModelRouterFormChangedContext = new RawContextKey<boolean>('modelRouterFormChanged', false, localize('modelRouterFormChanged', "Whether the focus is in a model router form that has changes"));

// Match the Settings editor, whose inputs stay visible on themes with a faint `input.border`.
const formInputBoxStyles = getInputBoxStyle({ inputBorder: settingsTextInputBorder });

interface IModelRouterFormRoute {
	name: string;
	/** What the file writes for the route's models, in preference order. The first is the one shown. */
	models: readonly string[];
	effort: ModelRouterEffortLevel | undefined;
	contextSize: ModelRouterContextSize | undefined;
	when: string;
	guidance: string;
	/** The index of the route of the file it was read from, so that saving changes only what changed in it. */
	readonly from?: number;
}

/** What the form holds, as it is saved. */
interface IModelRouterFormInput {
	readonly name: string;
	/** The name of the router's icon, or `undefined` for the one routers have. Left out while it is the one the form opened with. */
	readonly icon?: string;
	readonly description: string;
	readonly switching: ModelRouterSwitching;
	readonly routes: IModelRouterFormRoute[];
	/** What a chat runs on when no route clearly fits: the index of a route, or Copilot Fusion at one of its levels. */
	readonly fallback: number | ModelRouterFusionFallback;
}

function newRoute(model: IRoutableModel | undefined): IModelRouterFormRoute {
	return { name: '', models: model ? [model.reference] : [], effort: undefined, contextSize: undefined, when: '', guidance: '' };
}

/** The form for a model router, new or read from its file: its name, its description, whether its chats can change route, and its routes. The view model writes the file. */
export class ModelRouterForm extends Disposable {
	/** Tells one form's elements from another's, as an element is named by its id. */
	private static lastId = 0;

	readonly element: HTMLElement;

	private readonly _onDidCancel = this._register(new Emitter<void>());
	readonly onDidCancel: Event<void> = this._onDidCancel.event;
	private readonly _onDidSave = this._register(new Emitter<URI>());
	/** Fires with the router's file once it is written. */
	readonly onDidSave: Event<URI> = this._onDidSave.event;

	private readonly nameInput: InputBox;
	private readonly descriptionInput: InputBox;
	private readonly fileHint: HTMLElement;
	private readonly switchingCheckbox: Checkbox;
	private readonly switchingLabel: HTMLElement;
	private readonly switchingHint: HTMLElement;
	private readonly routesElement: HTMLElement;
	private readonly addRouteButton: Button;
	private readonly errorElement: HTMLElement;
	private readonly saveButton: Button;
	private readonly routeDisposables = this._register(new DisposableStore());
	private models: readonly IRoutableModel[];
	private readonly routes: IModelRouterFormRoute[];
	/** The route a chat runs on when none clearly fits. */
	private fallbackRoute: IModelRouterFormRoute | undefined;
	/** Copilot Fusion as the agent lists it, when it has it. */
	private fusion: IModelRouterFusion | undefined;
	/** Whether a chat that fits no route runs on Copilot Fusion. No route is the fallback then. */
	private usesFusion: boolean;
	/** The level Copilot Fusion runs at as the fallback. */
	private fusionLevel: ModelRouterFusionFallback;
	private readonly fallbackField: HTMLElement;
	/** Chooses the fallback: Copilot Fusion, where the router can fall back to it, or one of the routes. */
	private readonly fallbackRadio: Radio;
	/** Chooses the level Copilot Fusion runs at, while it is the fallback. */
	private readonly fusionLevelRadio: Radio;
	/** What each group offers, as it was last drawn. A group is drawn again only when that changes, as doing so takes the keyboard focus from it. */
	private readonly drawnRadios = new Map<Radio, string>();
	/** Whether the fallback was chosen in the form, which a default that comes later leaves alone. */
	private fallbackTouched = false;
	/** The levels of Copilot Fusion as they were last drawn, which a click on one is among. */
	private drawnLevels: readonly IModelRouterFusionLevel[] = [];
	/** Whether the form has offered Copilot Fusion, which it then keeps offering, so that the choices keep their places. */
	private offeredFusion = false;
	/** The level of Copilot Fusion the router's file names, which stays offered when the agent has no such level. */
	private readonly namedFusionLevel: ModelRouterFusionFallback | undefined;
	private routeNameInputs: InputBox[] = [];
	/** What marks each route as the fallback, in the order the routes are drawn. One of them shows, unless Copilot Fusion is the fallback. */
	private routeNotes: HTMLElement[] = [];
	/** The fields of the routes that take text, in the order they are drawn. */
	private routeInputs: InputBox[] = [];
	/** Each route's "When to use it", which Copilot Fusion as the fallback makes one route need. */
	private routeWhenInputs: { readonly route: IModelRouterFormRoute; readonly input: InputBox }[] = [];
	private readonly changedContext: IContextKey<boolean>;
	/** The routes the form opened with, which can be given a model when the agent lists its models. */
	private readonly initialRoutes: readonly IModelRouterFormRoute[];
	/** What the form held when it opened, once it has been drawn. */
	private initialInput: IModelRouterFormInput | undefined;
	/** Whether the router is being written, which it can't be again until it is. */
	private saving = false;
	/** The routes whose "When to use it" has been typed in or left, which says what is wrong with it again when the routes are drawn again. */
	private readonly checkedRoutes = new WeakSet<IModelRouterFormRoute>();
	private readonly iconButton: HTMLElement;
	private readonly iconPicker: IconPicker;
	/** The name of the router's icon, as the user gave it one or as it was picked. */
	private icon: string | undefined;
	/** The icon the router had when the form opened. Saving the form changes the icon only when it is another by then. */
	private readonly openedIcon: string | undefined;

	constructor(
		parent: HTMLElement,
		private readonly viewModel: ModelRoutersViewModel,
		/** The router to change. Without one the form is for a new router. */
		private readonly existing: IOpenedModelRouter | undefined,
		@IContextViewService private readonly contextViewService: IContextViewService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@ILabelService private readonly labelService: ILabelService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IHoverService hoverService: IHoverService,
	) {
		super();
		this.models = viewModel.getRoutableModels();
		this.routes = existing
			? existing.router.routes.map((route, from) => ({ name: route.name ?? '', models: route.models, effort: route.effort, contextSize: route.contextSize, when: route.when, guidance: route.mainAgentGuidance ?? '', from }))
			: [newRoute(this.models[0]), newRoute(this.models[1] ?? this.models[0])];
		this.initialRoutes = [...this.routes];
		const fallback = existing?.router.fallback;
		this.fallbackRoute = this.routes[typeof fallback === 'number' ? fallback : 0];
		this.fusion = viewModel.getFusion();
		// A new router falls back to Copilot Fusion where the agent has it, at the lowest of its levels, which is Standard.
		this.usesFusion = existing ? typeof fallback === 'string' : !!this.fusion;
		this.namedFusionLevel = typeof fallback === 'string' ? fallback : undefined;
		this.fusionLevel = this.namedFusionLevel ?? this.fusion?.levels[0].fallback ?? MODEL_ROUTER_FUSION_FALLBACK;
		const title = existing ? localize('modelRouterForm.editTitle', "Edit Model Router") : localize('modelRouterForm.title', "New Model Router");
		this.element = DOM.append(parent, $('.mcp-config-form.model-router-form', { role: 'form', 'aria-label': title }));
		this.changedContext = ModelRouterFormChangedContext.bindTo(this._register(contextKeyService.createScoped(this.element)));
		DOM.append(this.element, $('h2.model-router-form-title', undefined, title));
		DOM.append(this.element, $('p.model-router-form-intro', undefined, existing
			? localize('modelRouterForm.editIntro', "Change the router's name, what it is for, and when to use each model.")
			: localize('modelRouterForm.intro', "Name the router and say when to use each model. Edit with AI, under the arrow of the router's Edit button, can improve the wording later.")));

		const nameField = this.appendField(this.element, localize('modelRouterForm.name', "Name"));
		this.nameInput = this.appendInput(nameField, localize('modelRouterForm.name.placeholder', "Daily Driver"), localize('modelRouterForm.name.aria', "Router name"), this._store, false, value => viewModel.getNameProblem(value, existing));
		this.nameInput.value = existing ? existing.router.displayName ?? existing.router.name : '';
		// The icon: a button at the start of the Name field, inside its border, as a session group's is.
		this.icon = this.openedIcon = existing ? viewModel.getIcon(existing.router.name) : undefined;
		this.iconPicker = this._register(instantiationService.createInstance(IconPicker));
		this.nameInput.element.classList.add('model-router-form-name-field');
		this.iconButton = $('.model-router-form-icon', { role: 'button', tabindex: '0', 'aria-haspopup': 'listbox' });
		DOM.prepend(this.nameInput.element, this.iconButton);
		this._register(hoverService.setupDelayedHover(this.iconButton, { content: localize('modelRouterForm.changeIcon', "Change Icon"), style: HoverStyle.Pointer }));
		this._register(DOM.addDisposableListener(this.iconButton, DOM.EventType.CLICK, () => this.pickIcon()));
		this._register(DOM.addDisposableListener(this.iconButton, DOM.EventType.KEY_DOWN, e => {
			const event = new StandardKeyboardEvent(e);
			if (event.equals(KeyCode.Enter) || event.equals(KeyCode.Space)) {
				DOM.EventHelper.stop(event, true);
				void this.pickIcon();
			}
		}));
		this.updateIcon();
		this.fileHint = DOM.append(nameField, $('.mcp-config-form-hint'));
		this._register(this.nameInput.onDidChange(() => this.updateFileHint()));
		this.updateFileHint();

		const descriptionField = this.appendField(this.element, localize('modelRouterForm.description', "Description"));
		this.descriptionInput = this.appendInput(descriptionField, localize('modelRouterForm.description.placeholder', "Claude for features, GPT for reviews"), localize('modelRouterForm.description.aria', "Router description"), this._store, true, value => viewModel.getDescriptionProblem(value));
		this.descriptionInput.value = existing?.router.description ?? '';
		DOM.append(descriptionField, $('.mcp-config-form-hint', undefined, localize('modelRouterForm.description.hint', "Shown with the router in the model picker.")));

		const switchingField = this.appendField(this.element, localize('modelRouterForm.switching', "Route Switching"));
		const switchingRow = DOM.append(switchingField, $('.model-router-form-switching'));
		const switchingLabel = localize('modelRouterForm.switching.label', "Let later messages change the route and model");
		// A checkbox, as the router is written when the form is saved, not when the box is ticked.
		this.switchingCheckbox = this._register(new Checkbox(switchingLabel, existing?.router.switching === 'auto', defaultCheckboxStyles));
		switchingRow.appendChild(this.switchingCheckbox.domNode);
		this.switchingLabel = DOM.append(switchingRow, $('span.model-router-form-switching-label', { 'aria-hidden': 'true' }, switchingLabel));
		this._register(DOM.addDisposableListener(this.switchingLabel, DOM.EventType.CLICK, () => {
			if (this.switchingCheckbox.enabled) {
				this.switchingCheckbox.checked = !this.switchingCheckbox.checked;
				this.updateChanged();
			}
		}));
		this._register(this.switchingCheckbox.onChange(() => this.updateChanged()));
		this.switchingHint = DOM.append(switchingField, $('.mcp-config-form-hint', { id: `model-router-form-switching-hint-${ModelRouterForm.lastId++}` }));
		this.switchingCheckbox.domNode.setAttribute('aria-describedby', this.switchingHint.id);

		const fallbackLabel = localize('modelRouterForm.fallback', "Fallback");
		this.fallbackField = this.appendField(this.element, fallbackLabel);
		const fallbackRow = DOM.append(this.fallbackField, $('.model-router-form-fallback'));
		// One of several, as the kinds of an MCP server are in its form.
		this.fallbackRadio = this._register(new Radio({ className: 'segmented', ariaLabel: fallbackLabel, items: [] }));
		fallbackRow.appendChild(this.fallbackRadio.domNode);
		// Choosing what is chosen already is a choice too.
		this._register(this.fallbackRadio.onDidActivate(() => this.fallbackTouched = true));
		this._register(this.fallbackRadio.onDidSelect(index => {
			const fusion = this.offersFusion() ? 1 : 0;
			this.usesFusion = index < fusion;
			if (!this.usesFusion) {
				this.fallbackRoute = this.routes[index - fusion];
			}
			this.fallbackTouched = true;
			// The group has drawn the choice itself.
			this.drawnRadios.set(this.fallbackRadio, JSON.stringify(this.getFallbackItems()));
			this.updateAddRoute();
			this.updateFallbackDetails();
			// Copilot Fusion is one more to route between, which a route's "When to use it" is checked by.
			this.updateSwitching();
			this.routeWhenInputs.forEach(({ route, input }) => this.checkedRoutes.has(route) && input.validate());
			this.updateChanged();
		}));
		// As the model picker offers the level where Copilot Fusion is picked.
		this.fusionLevelRadio = this._register(new Radio({ className: 'segmented', ariaLabel: localize('modelRouterForm.fallback.level', "Copilot Fusion level"), items: [] }));
		fallbackRow.appendChild(this.fusionLevelRadio.domNode);
		this._register(this.fusionLevelRadio.onDidSelect(index => {
			// The levels as they are drawn, which the agent's can differ from by now.
			const levels = this.drawnLevels;
			this.fusionLevel = levels[index].fallback;
			this.fallbackTouched = true;
			// The group has drawn the choice itself.
			this.drawnRadios.set(this.fusionLevelRadio, JSON.stringify(levels.map(level => ({ text: level.label, isActive: level.fallback === this.fusionLevel }))));
			this.updateChanged();
		}));
		const fallbackHint = DOM.append(this.fallbackField, $('.mcp-config-form-hint', { id: `model-router-form-fallback-hint-${ModelRouterForm.lastId++}` }, localize('modelRouterForm.fallback.hint', "What a chat runs on when its first message clearly fits no route.")));
		this.fallbackRadio.domNode.setAttribute('aria-describedby', fallbackHint.id);

		const routesField = this.appendField(this.element, localize('modelRouterForm.routes', "Routes"));
		DOM.append(routesField, $('.mcp-config-form-hint', undefined, localize('modelRouterForm.routes.hint', "A chat runs on the route that fits its first message. For each route, describe the work a request involves, not just its topic.")));
		this.routesElement = DOM.append(routesField, $('.model-router-form-routes'));
		this.addRouteButton = this._register(new Button(DOM.append(routesField, $('.mcp-config-form-kv-add')), { ...defaultButtonStyles, secondary: true, small: true, supportIcons: true }));
		this.addRouteButton.label = `$(add) ${localize('modelRouterForm.addRoute', "Add Route")}`;
		this._register(this.addRouteButton.onDidClick(() => {
			this.routes.push(newRoute(this.getUnusedModel()));
			this.renderRoutes();
			this.routeNameInputs.at(-1)?.focus();
		}));
		this.renderRoutes();
		// The agent can list its models after the form opens, and change them while it is open.
		this._register(viewModel.onDidChange(() => {
			// A router that is added or removed changes which names are taken. An empty name is wrong whatever routers there are.
			if (this.nameInput.value) {
				this.nameInput.validate();
			}
			this.updateChanged();
			const fusion = viewModel.getFusion();
			if (!equals(fusion, this.fusion)) {
				const isFound = !this.fusion && !!fusion;
				this.fusion = fusion;
				// A new router falls back to Copilot Fusion also when the agent lists it after the form opened, unless the fallback was chosen meanwhile.
				if (fusion && isFound && !this.existing && !this.fallbackTouched && this.routes.length < MODEL_ROUTER_MAX_ROUTES) {
					this.usesFusion = true;
					this.fusionLevel = fusion.levels[0].fallback;
					// The form is still as it opened, whatever else has changed.
					if (this.initialInput) {
						this.initialInput = { ...this.initialInput, fallback: this.fusionLevel };
					}
				}
				this.updateFallback();
				this.updateAddRoute();
				this.updateSwitching();
				this.updateChanged();
			}
			const models = viewModel.getRoutableModels();
			if (equals(models, this.models)) {
				return;
			}
			this.models = models;
			// A route drawn before there were models has none. Each starts on a different model, as it does in a form opened later.
			for (const route of this.routes) {
				const model = route.models.length ? undefined : this.getUnusedModel();
				if (model) {
					route.models = [model.reference];
					// A route the form opened with that is given its model now is still as it opened, whatever else has changed.
					const initial = this.initialInput?.routes[this.initialRoutes.indexOf(route)];
					if (initial && !initial.models.length) {
						initial.models = [model.reference];
					}
				}
			}
			this.renderRoutesKeepingFocus();
		}));

		this.errorElement = DOM.append(this.element, $('.mcp-config-form-error', { 'aria-live': 'polite' }));
		const footer = DOM.append(this.element, $('.mcp-config-form-footer'));
		const cancelButton = this._register(new Button(footer, { ...defaultButtonStyles, secondary: true }));
		cancelButton.label = localize('modelRouterForm.cancel', "Cancel");
		this._register(cancelButton.onDidClick(() => this._onDidCancel.fire()));
		this.saveButton = this._register(new Button(footer, defaultButtonStyles));
		this.saveButton.label = existing ? localize('modelRouterForm.save', "Save") : localize('modelRouterForm.create', "Create");
		this._register(this.saveButton.onDidClick(() => this.save()));

		// What is typed changes the form's fields: its selects and routes say so where they change.
		this._register(DOM.addDisposableListener(this.element, DOM.EventType.INPUT, () => this.updateChanged()));
		this.initialInput = this.getInput();
		this.updateChanged();
	}

	/** Whether the form holds something other than what it opened with, which Escape then does not discard. */
	private updateChanged(): void {
		if (this.initialInput !== undefined) {
			// An icon that was reset is no part of what the form holds as text.
			this.changedContext.set(this.icon !== this.openedIcon || JSON.stringify(this.getInput()) !== JSON.stringify(this.initialInput));
			this.saveButton.enabled = !this.saving && this.isValid();
		}
	}

	/** Whether every field passes its check, which the router can then be saved with. */
	private isValid(): boolean {
		return !this.viewModel.getNameProblem(this.nameInput.value, this.existing)
			&& !this.viewModel.getDescriptionProblem(this.descriptionInput.value)
			&& this.getRouteCount() <= MODEL_ROUTER_MAX_ROUTES
			&& this.routes.every(route => !this.viewModel.getWhenProblem(route.when, this.getRouteCount()));
	}

	focus(): void {
		this.nameInput.focus();
	}

	/** The first model no route is on yet, as routes without a name can't share one. The first model when every model has a route. */
	private getUnusedModel(): IRoutableModel | undefined {
		return this.models.find(model => !this.routes.some(route => route.models.some(reference => isSameModelReference(reference, model.reference)))) ?? this.models[0];
	}

	/** Measures the fields again, as the text of one that grows with it wraps differently at another width. */
	layout(): void {
		this.descriptionInput.layout();
		for (const input of this.routeInputs) {
			input.layout();
		}
	}

	private appendField(parent: HTMLElement, label: string): HTMLElement {
		const field = DOM.append(parent, $('.mcp-config-form-field'));
		DOM.append(field, $('.mcp-config-form-label', undefined, label));
		return field;
	}

	/**
	 * An input for text a file can write over several lines is `multiline`, and grows with what it holds.
	 * `getProblem` says what is wrong with what it holds, which the input then shows as it is typed in, and once it is left
	 * without being typed in, as an empty field is never typed in.
	 */
	private appendInput(parent: HTMLElement, placeholder: string, ariaLabel: string, store: DisposableStore = this._store, multiline = false, getProblem?: (value: string) => string | undefined): InputBox {
		const input = store.add(new InputBox(parent, this.contextViewService, {
			placeholder,
			ariaLabel,
			inputBoxStyles: formInputBoxStyles,
			...(multiline ? { flexibleHeight: true, flexibleMaxHeight: 160 } : {}),
			...(getProblem ? {
				validationOptions: {
					validation: value => {
						const content = getProblem(value);
						return content ? { content, type: MessageType.ERROR } : null;
					},
				},
			} : {}),
		}));
		if (getProblem) {
			store.add(DOM.addDisposableListener(input.inputElement, DOM.EventType.BLUR, () => input.validate()));
		}
		return input;
	}

	private updateFileHint(): void {
		// A router that is changed keeps its file, whatever it is named in the form.
		const file = this.existing?.file ?? this.viewModel.getNewRouterFile(this.nameInput.value);
		this.fileHint.textContent = file ? localize('modelRouterForm.fileHint', "Saved as {0}", this.labelService.getUriLabel(file)) : '';
		this.fileHint.style.display = file ? '' : 'none';
	}

	private appendRouteField(parent: HTMLElement, label: string, optional = false): HTMLElement {
		const field = DOM.append(parent, $('.model-router-form-route-field'));
		const labelElement = DOM.append(field, $('.model-router-form-route-label', { 'aria-hidden': 'true' }, label));
		if (optional) {
			DOM.append(labelElement, $('span.mcp-config-form-optional', undefined, localize('modelRouterForm.optional', "(optional)")));
		}
		return field;
	}

	private appendSelect(parent: HTMLElement, options: ISelectOptionItem[], selected: number, ariaLabel: string, onSelect: (index: number) => void): SelectBox {
		const select = this.routeDisposables.add(new SelectBox(options, selected, this.contextViewService, defaultSelectBoxStyles, { useCustomDrawn: !hasNativeContextMenu(this.configurationService), ariaLabel }));
		select.render(DOM.append(parent, $('.model-router-form-route-select')));
		this.setSelectOptions(select, options, selected);
		this.routeDisposables.add(select.onDidSelect(event => {
			onSelect(event.index);
			this.updateChanged();
		}));
		return select;
	}

	/** A select with a single option has nothing to choose, so it is turned off. */
	private setSelectOptions(select: SelectBox, options: ISelectOptionItem[], selected: number): void {
		select.setOptions(options, selected);
		select.setEnabled(options.length > 1);
	}

	private renderRoutes(): void {
		this.routeDisposables.clear();
		DOM.clearNode(this.routesElement);
		this.routeNameInputs = [];
		this.routeInputs = [];
		this.routeWhenInputs = [];
		this.routeNotes = [];
		this.routes.forEach((route, index) => this.renderRoute(route, index));
		this.updateFallback();
		this.updateAddRoute();
		this.updateSwitching();
		this.layout();
		this.updateChanged();
	}

	/** Whether the router can fall back to Copilot Fusion: the agent has it, or the router's file names it. */
	private offersFusion(): boolean {
		return this.offeredFusion || !!this.fusion || this.usesFusion;
	}

	/** The levels Copilot Fusion is offered at, lowest first: the agent's, and the one the router's file names and the one that is chosen when the agent has none such. */
	private getFusionLevels(): readonly IModelRouterFusionLevel[] {
		const levels = this.fusion?.levels ?? [];
		return modelRouterFusionFallbacks.flatMap(({ fallback, tier }) => {
			const level = levels.find(candidate => candidate.fallback === fallback);
			return level ? [level] : fallback === this.namedFusionLevel || fallback === this.fusionLevel ? [{ fallback, label: getFusionAutoModeTierLabel(tier) }] : [];
		});
	}

	/** How many there are to route between: the routes, and Copilot Fusion when it is the fallback. */
	private getRouteCount(): number {
		return this.routes.length + (this.usesFusion ? 1 : 0);
	}

	/**
	 * Offers Copilot Fusion and each route as the fallback, by what it is known by. A route that was removed
	 * leaves the first as the one to fall back to, and one route has no other to fall back from.
	 */
	private updateFallback(): void {
		if (!this.fallbackRoute || !this.routes.includes(this.fallbackRoute)) {
			this.fallbackRoute = this.routes[0];
		}
		this.offeredFusion = this.offersFusion();
		this.fallbackField.style.display = this.offeredFusion || this.routes.length > 1 ? '' : 'none';
		this.setRadioItems(this.fallbackRadio, this.getFallbackItems());
		this.updateFallbackDetails();
	}

	/** Draws what a group offers, unless it offers that already. Focus stays in a group that is drawn again. */
	private setRadioItems(radio: Radio, items: IRadioOptionItem[]): void {
		const drawn = JSON.stringify(items);
		if (drawn !== this.drawnRadios.get(radio)) {
			this.drawnRadios.set(radio, drawn);
			const focused = DOM.isAncestorOfActiveElement(radio.domNode);
			radio.setItems(items);
			if (focused) {
				radio.focusActiveItem();
			}
		}
	}

	/**
	 * What the Fallback group offers: Copilot Fusion, where the router can fall back to it, and each route by its
	 * name or its place, with the one that is the fallback chosen. Copilot Fusion counts as a route, so a router
	 * that has as many routes as it can have can't choose it.
	 */
	private getFallbackItems(): IRadioOptionItem[] {
		const isFull = !this.usesFusion && this.routes.length >= MODEL_ROUTER_MAX_ROUTES;
		return [
			...(this.offersFusion() ? [{
				text: this.fusion?.name ?? localize('modelRouterForm.fallback.fusion', "Copilot Fusion"),
				isActive: this.usesFusion,
				...(isFull ? { disabled: true, tooltip: localize('modelRouterForm.fallback.fusion.full', "A router that falls back to Copilot Fusion has at most {0} routes of its own", MODEL_ROUTER_MAX_ROUTES - 1) } : {}),
			}] : []),
			...this.routes.map((route, index) => ({ text: route.name.trim() || localize('modelRouterForm.route.title', "Route {0}", index + 1), isActive: !this.usesFusion && route === this.fallbackRoute })),
		];
	}

	/** Another route can be added while the router has room for it. Copilot Fusion as the fallback takes the room of one. */
	private updateAddRoute(): void {
		this.addRouteButton.enabled = this.getRouteCount() < MODEL_ROUTER_MAX_ROUTES;
	}

	/** Shows the levels of Copilot Fusion while it is the fallback, and marks the route that is otherwise. */
	private updateFallbackDetails(): void {
		const levels = this.drawnLevels = this.getFusionLevels();
		const focused = DOM.isAncestorOfActiveElement(this.fusionLevelRadio.domNode);
		this.setRadioItems(this.fusionLevelRadio, levels.map(level => ({ text: level.label, isActive: level.fallback === this.fusionLevel })));
		const shown = this.usesFusion && levels.length > 1;
		this.fusionLevelRadio.domNode.style.display = shown ? '' : 'none';
		// Focus that was on a level goes to the fallback when the levels go.
		if (focused && !shown) {
			this.fallbackRadio.focusActiveItem();
		}
		this.routeNotes.forEach((note, index) => note.style.display = !this.usesFusion && this.routes.length > 1 && this.routes[index] === this.fallbackRoute ? '' : 'none');
	}

	/** A router with one route has nothing to switch between. What its file says about it is kept. */
	private updateSwitching(): void {
		const canSwitch = this.getRouteCount() > 1;
		if (canSwitch) {
			this.switchingCheckbox.enable();
		} else {
			this.switchingCheckbox.disable();
		}
		this.switchingLabel.classList.toggle('disabled', !canSwitch);
		this.switchingHint.textContent = canSwitch
			? localize('modelRouterForm.switching.hint', "When off, a chat keeps the route and model picked for its first message. When on, a message that starts other work moves the chat to the route that fits it, so the model can change from one message to the next. A change of model resets the prompt cache, which may increase cost.")
			: localize('modelRouterForm.switching.oneRoute', "A router with one route has nothing to switch between.");
	}

	/** Draws the routes again without taking the keyboard focus, or the caret, from the field being typed in. */
	private renderRoutesKeepingFocus(): void {
		const index = this.routeInputs.findIndex(input => input.hasFocus());
		const { selectionStart, selectionEnd } = this.routeInputs[index]?.inputElement ?? {};
		this.renderRoutes();
		// The routes are the ones they were, so each has its fields where they were.
		const input = this.routeInputs[index];
		if (input) {
			input.focus();
			input.inputElement.setSelectionRange(selectionStart ?? null, selectionEnd ?? null);
		}
	}

	private renderRoute(route: IModelRouterFormRoute, index: number): void {
		const position = index + 1;
		// A model the file names that the agent does not list, such as a family, is offered as it is written, with every setting a route can have.
		const written = route.models[0];
		const models = !written || this.models.some(candidate => candidate.reference === written) ? this.models : [...this.models, { reference: written, name: written, efforts: reasoningEffortLevels }];
		const defaultOption = localize('modelRouterForm.route.default', "Default");
		const card = DOM.append(this.routesElement, $('.model-router-form-route', { role: 'group', 'aria-label': localize('modelRouterForm.route.aria', "Route {0}", position) }));

		const header = DOM.append(card, $('.model-router-form-route-header'));
		DOM.append(header, $('span.model-router-form-route-title', undefined, localize('modelRouterForm.route.title', "Route {0}", position)));
		this.routeNotes.push(DOM.append(header, $('span.model-router-form-route-note', undefined, localize('modelRouterForm.route.fallback', "Fallback"))));
		const removeAction = this.routeDisposables.add(new Action('modelRouterForm.removeRoute', localize('modelRouterForm.route.remove', "Remove Route {0}", position), ThemeIcon.asClassName(Codicon.close), this.routes.length > 1, () => {
			this.routes.splice(index, 1);
			this.renderRoutes();
			const target = this.routeNameInputs[Math.min(index, this.routeNameInputs.length - 1)] ?? this.addRouteButton;
			target.focus();
			target.element.scrollIntoView({ block: 'nearest', inline: 'nearest' });
		}));
		if (!removeAction.enabled) {
			// Said in place of the action's name, on hover and to a screen reader.
			removeAction.tooltip = localize('modelRouterForm.route.remove.onlyRoute', "Route {0} can't be removed: a router needs at least one route", position);
		}
		this.routeDisposables.add(new ActionBar(DOM.append(header, $('.model-router-form-route-actions')))).push(removeAction, { icon: true, label: false });

		const settings = DOM.append(card, $('.model-router-form-route-settings'));
		const nameInput = this.appendInput(this.appendRouteField(settings, localize('modelRouterForm.route.name', "Name")), localize('modelRouterForm.route.name.placeholder', "Short name, such as: feature"), localize('modelRouterForm.route.name.aria', "Route {0} name", position), this.routeDisposables);
		nameInput.value = route.name;
		this.routeDisposables.add(nameInput.onDidChange(value => {
			route.name = value;
			this.updateFallback();
		}));
		this.routeNameInputs.push(nameInput);
		this.routeInputs.push(nameInput);

		const modelField = this.appendRouteField(settings, localize('modelRouterForm.route.model', "Model"));
		const effortSelect = this.appendSelect(
			this.appendRouteField(settings, localize('modelRouterForm.route.effort', "Effort")),
			[{ text: defaultOption }],
			0,
			localize('modelRouterForm.route.effort.aria', "Route {0} effort", position),
			selected => route.effort = selected === 0 ? undefined : efforts[selected - 1],
		);
		const contextSelect = this.appendSelect(
			this.appendRouteField(settings, localize('modelRouterForm.route.context', "Context")),
			[{ text: defaultOption }],
			0,
			localize('modelRouterForm.route.context.aria', "Route {0} context size", position),
			selected => route.contextSize = selected === 1 ? 'long' : undefined,
		);
		let efforts: ModelRouterEffortLevel[] = [];
		// Effort and context are per model. Their selects change in place, as drawing the routes again makes the form flicker.
		const updateModelSettings = () => {
			const model = models.find(candidate => candidate.reference === route.models[0]);
			const isListed = !!model && this.models.includes(model);
			// What the file says is offered even where the model does not list it, so that saving changes nothing by itself.
			efforts = [...(model?.efforts ?? []), ...(route.effort && !model?.efforts.includes(route.effort) ? [route.effort] : [])];
			const longContext = model?.longContextTokens
				? localize('modelRouterForm.route.context.long', "Long ({0})", formatTokenCount(model.longContextTokens))
				: route.contextSize === 'long' || !isListed && route.models[0] ? localize('modelRouterForm.route.context.longUnknown', "Long") : undefined;
			this.setSelectOptions(effortSelect, [{ text: defaultOption }, ...efforts.map(level => ({ text: getReasoningEffortLabel(level) }))], route.effort ? efforts.indexOf(route.effort) + 1 : 0);
			this.setSelectOptions(contextSelect, [{ text: defaultOption }, ...(longContext ? [{ text: longContext }] : [])], route.contextSize === 'long' ? 1 : 0);
		};
		this.appendSelect(modelField, models.map(candidate => ({ text: candidate.name })), Math.max(0, models.findIndex(candidate => candidate.reference === written)), localize('modelRouterForm.route.model.aria', "Route {0} model", position), selected => {
			route.models = [models[selected].reference];
			route.effort = undefined;
			route.contextSize = undefined;
			updateModelSettings();
		});
		updateModelSettings();

		const whenInput = this.appendInput(this.appendRouteField(card, localize('modelRouterForm.route.when', "When to use it")), localize('modelRouterForm.route.when.placeholder', "Building a feature or fixing a bug"), localize('modelRouterForm.route.when.aria', "When to use route {0}", position), this.routeDisposables, true, value => this.viewModel.getWhenProblem(value, this.getRouteCount()));
		whenInput.value = route.when;
		if (this.checkedRoutes.has(route)) {
			whenInput.validate();
		}
		this.routeDisposables.add(whenInput.onDidChange(value => {
			route.when = value;
			this.checkedRoutes.add(route);
		}));
		this.routeDisposables.add(DOM.addDisposableListener(whenInput.inputElement, DOM.EventType.BLUR, () => this.checkedRoutes.add(route)));
		this.routeInputs.push(whenInput);
		this.routeWhenInputs.push({ route, input: whenInput });

		const guidanceInput = this.appendInput(this.appendRouteField(card, localize('modelRouterForm.route.guidance', "Guidance"), true), localize('modelRouterForm.route.guidance.placeholder', "How you want this work done, such as: Plan first, then run the tests"), localize('modelRouterForm.route.guidance.aria', "Guidance for route {0}", position), this.routeDisposables, true);
		guidanceInput.value = route.guidance;
		this.routeDisposables.add(guidanceInput.onDidChange(value => route.guidance = value));
		this.routeInputs.push(guidanceInput);
	}

	private setError(message: string | undefined): void {
		this.errorElement.textContent = message ?? '';
		this.errorElement.style.display = message ? '' : 'none';
	}

	/** Draws the router's icon on its button: the one routers have for a router without one, and for a name this window has no icon of. */
	private updateIcon(): void {
		const icon = getModelRouterIcon(this.icon);
		DOM.reset(this.iconButton, renderIcon(icon));
		this.iconButton.setAttribute('aria-label', icon.id === this.icon
			? localize('modelRouterForm.iconAria', "Router Icon: {0}", icon.id)
			: localize('modelRouterForm.iconAriaDefault', "Router Icon: Default"));
	}

	private async pickIcon(): Promise<void> {
		if (this.saving) {
			return;
		}
		const icon = await this.iconPicker.pickIcons(localize('modelRouterForm.pickIcon', "Change Router Icon"));
		if (icon === undefined || this._store.isDisposed) {
			return;
		}
		this.icon = icon?.id;
		this.updateIcon();
		this.updateChanged();
		this.iconButton.focus();
		status(icon ? localize('modelRouterForm.iconSet', "Router icon set to {0}", icon.id) : localize('modelRouterForm.iconReset', "Router icon reset to the default"));
	}

	private getInput(): IModelRouterFormInput {
		return {
			name: this.nameInput.value,
			...(this.icon !== this.openedIcon ? { icon: this.icon } : {}),
			description: this.descriptionInput.value,
			switching: this.switchingCheckbox.checked ? 'auto' : 'first-turn',
			routes: this.routes.map(route => ({ name: route.name, models: route.models, effort: route.effort, contextSize: route.contextSize, when: route.when, guidance: route.guidance, from: route.from })),
			fallback: this.usesFusion ? this.fusionLevel : Math.max(0, this.fallbackRoute ? this.routes.indexOf(this.fallbackRoute) : 0),
		};
	}

	private async save(): Promise<void> {
		this.setError(undefined);
		if (this.saving || !this.isValid()) {
			return;
		}
		this.saving = true;
		this.saveButton.enabled = false;
		const input = this.getInput();
		let file: URI;
		try {
			if (this.existing) {
				await this.viewModel.saveRouter(this.existing, input);
				file = this.existing.file;
			} else {
				file = await this.viewModel.createRouter(input);
			}
		} catch (error) {
			this.setError(getErrorMessage(error));
			return;
		} finally {
			this.saving = false;
			this.saveButton.enabled = this.isValid();
		}
		this._onDidSave.fire(file);
	}
}
