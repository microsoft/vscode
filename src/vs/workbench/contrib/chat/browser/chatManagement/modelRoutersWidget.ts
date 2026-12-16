/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/modelRoutersWidget.css';
import * as DOM from '../../../../../base/browser/dom.js';
import { IContextMenuDelegate } from '../../../../../base/browser/contextmenu.js';
import { ActionBar } from '../../../../../base/browser/ui/actionbar/actionbar.js';
import { status } from '../../../../../base/browser/ui/aria/aria.js';
import { Button, ButtonWithDropdown } from '../../../../../base/browser/ui/button/button.js';
import { InputBox } from '../../../../../base/browser/ui/inputbox/inputBox.js';
import { IListVirtualDelegate } from '../../../../../base/browser/ui/list/list.js';
import { DomScrollableElement } from '../../../../../base/browser/ui/scrollbar/scrollableElement.js';
import { Switch } from '../../../../../base/browser/ui/toggle/switch.js';
import { RenderIndentGuides } from '../../../../../base/browser/ui/tree/abstractTree.js';
import { ITreeNode, ITreeRenderer, ObjectTreeElementCollapseState } from '../../../../../base/browser/ui/tree/tree.js';
import { Action, Separator } from '../../../../../base/common/actions.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { getErrorMessage, onUnexpectedError } from '../../../../../base/common/errors.js';
import { Disposable, DisposableStore, disposeIfDisposable, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { basename, isEqual } from '../../../../../base/common/resources.js';
import { ScrollbarVisibility } from '../../../../../base/common/scrollable.js';
import { ThemeIcon } from '../../../../../base/common/themables.js';
import { isDefined } from '../../../../../base/common/types.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { ModelRouterSkillName } from '../../../../../platform/agentHost/common/modelRouterConfig.js';
import { ModelRouterSwitching } from '../../../../../platform/agentHost/common/modelRouter.js';
import { COPILOT_CLI_AGENT_PROVIDER_ID } from '../../../../../platform/agentHost/common/agent.js';
import { ICommandService } from '../../../../../platform/commands/common/commands.js';
import { IContextMenuService, IContextViewService } from '../../../../../platform/contextview/browser/contextView.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { IHoverService } from '../../../../../platform/hover/browser/hover.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { WorkbenchObjectTree } from '../../../../../platform/list/browser/listService.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { defaultButtonStyles, getInputBoxStyle } from '../../../../../platform/theme/browser/defaultStyles.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { settingsTextInputBorder } from '../../../preferences/common/settingsEditorColorRegistry.js';
import { startCopilotChatWithPrompt } from '../agentSessions/copilotChatPrompt.js';
import { IChatWidgetService } from '../chat.js';
import { getRouteSettingsLabel } from '../widget/input/modelPicker/modelPickerRouterDetails.js';
import { ModelRouterForm } from './modelRouterForm.js';
import type { ModelRouterOpenResult } from './modelRoutersEditorInput.js';
import { IOpenedModelRouter, IModelRouterItem, ModelRoutersViewModel } from './modelRoutersViewModel.js';

const $ = DOM.$;
const ROUTER_ROW_HEIGHT = 62;
const ROUTE_ROW_HEIGHT = 44;
const ROUTER_TEMPLATE_ID = 'modelRouter';
const ROUTE_TEMPLATE_ID = 'modelRouterRoute';
/** The page is padded on its right as much as the editor pads it on its left. */
const PADDING_RIGHT = 24;
/** How many routers there are before the page offers to search them. Fewer are all in sight. */
const SEARCH_MIN_ROUTERS = 4;

interface IModelRouterEntry {
	readonly type: 'router';
	readonly item: IModelRouterItem;
}

interface IModelRouterRouteEntry {
	readonly type: 'route';
	readonly item: IModelRouterItem;
	readonly index: number;
}

type ModelRouterTreeEntry = IModelRouterEntry | IModelRouterRouteEntry;

/** A route's name, or its model when it has none. The first of several is marked as the default. */
function getRouteLabel({ item, index }: IModelRouterRouteEntry): string {
	const route = item.routes[index];
	const label = route.name ?? route.model;
	return index === 0 && item.routes.length > 1
		? localize({ key: 'modelRouters.routeDefault', comment: ['{0} is the name of a route or of a model'] }, "{0} (default)", label)
		: label;
}

/** What a route runs on and which requests it takes, such as "Claude Opus · High · Building a feature". */
function getRouteDetail({ item, index }: IModelRouterRouteEntry): string {
	const route = item.routes[index];
	return [route.name ? route.model : undefined, getRouteSettingsLabel(route), route.when].filter(isDefined).join(' \u00b7 ');
}

function getLabel(entry: ModelRouterTreeEntry): string {
	return entry.type === 'router' ? entry.item.name : getRouteLabel(entry);
}

function getDetail(entry: ModelRouterTreeEntry): string {
	return entry.type === 'router' ? entry.item.description : getRouteDetail(entry);
}

function getAriaLabel(entry: ModelRouterTreeEntry): string {
	return [getLabel(entry), getDetail(entry)].filter(Boolean).join('. ');
}

class ModelRouterTreeDelegate implements IListVirtualDelegate<ModelRouterTreeEntry> {
	getHeight(entry: ModelRouterTreeEntry): number {
		return entry.type === 'router' ? ROUTER_ROW_HEIGHT : ROUTE_ROW_HEIGHT;
	}

	getTemplateId(entry: ModelRouterTreeEntry): string {
		return entry.type === 'router' ? ROUTER_TEMPLATE_ID : ROUTE_TEMPLATE_ID;
	}
}

/** A line that is cut short says the rest when it is hovered. */
function setText(element: HTMLElement, text: string, store: DisposableStore, hoverService: IHoverService): void {
	element.textContent = text;
	if (text) {
		store.add(hoverService.setupDelayedHoverAtMouse(element, { content: text }));
	}
}

/** A route's row: its name, when it is used, and the model it runs on with its settings. */
interface IModelRouterRouteTemplate {
	readonly name: HTMLElement;
	/** Says that the route is the one used when no route clearly fits. */
	readonly note: HTMLElement;
	readonly when: HTMLElement;
	readonly model: HTMLElement;
	readonly settings: HTMLElement;
	readonly elementDisposables: DisposableStore;
}

class ModelRouterRouteRenderer implements ITreeRenderer<ModelRouterTreeEntry, void, IModelRouterRouteTemplate> {
	readonly templateId = ROUTE_TEMPLATE_ID;

	constructor(private readonly hoverService: IHoverService) { }

	renderTemplate(container: HTMLElement): IModelRouterRouteTemplate {
		container.classList.add('model-router-row', 'model-router-route-row');
		const route = DOM.append(container, $('.model-router-route-name'));
		const name = DOM.append(route, $('.model-router-row-label'));
		const note = DOM.append(route, $('.model-router-route-note'));
		const when = DOM.append(container, $('.model-router-route-when'));
		const model = DOM.append(container, $('.model-router-route-model'));
		return { name, note, when, model: DOM.append(model, $('.model-router-row-label')), settings: DOM.append(model, $('.model-router-route-settings')), elementDisposables: new DisposableStore() };
	}

	renderElement(node: ITreeNode<ModelRouterTreeEntry>, _index: number, template: IModelRouterRouteTemplate): void {
		template.elementDisposables.clear();
		if (node.element.type !== 'route') {
			return;
		}
		const { item, index } = node.element;
		const route = item.routes[index];
		const name = route.name ?? route.model;
		template.name.textContent = name;
		// A narrow page leaves out when the route is used, so the name's hover says it too.
		template.elementDisposables.add(this.hoverService.setupDelayedHoverAtMouse(template.name, { content: route.when ? localize('modelRouters.routeHover', "{0}: {1}", name, route.when) : name }));
		template.note.textContent = index === 0 && item.routes.length > 1 ? localize('modelRouters.routeDefaultNote', "Default") : '';
		setText(template.when, route.when ?? '', template.elementDisposables, this.hoverService);
		// A route without a name is named after its model, which is then not said twice.
		setText(template.model, route.name ? route.model : '', template.elementDisposables, this.hoverService);
		template.settings.textContent = getRouteSettingsLabel(route) ?? '';
	}

	disposeElement(_node: ITreeNode<ModelRouterTreeEntry>, _index: number, template: IModelRouterRouteTemplate): void {
		template.elementDisposables.clear();
	}

	disposeTemplate(template: IModelRouterRouteTemplate): void {
		template.elementDisposables.dispose();
	}
}

/** A router's row: its name and how many routes it has over what it is for, then what can be done with it. */
interface IModelRouterTemplate {
	readonly container: HTMLElement;
	readonly label: HTMLElement;
	readonly count: HTMLElement;
	readonly detail: HTMLElement;
	readonly switchingLabel: HTMLElement;
	readonly switching: Switch;
	/** Holds the button that changes the router, which a router that can't be changed has none of. */
	readonly edit: HTMLElement;
	readonly moreActions: ActionBar;
	readonly elementDisposables: DisposableStore;
	readonly templateDisposables: DisposableStore;
	routerId: string | undefined;
	/** The button that changes the router, then the arrow beside it when it has more ways to. */
	editButtons: readonly Button[];
}

/** The controls of a router's row that take the keyboard focus, in the order Tab reaches them. */
const enum ModelRouterRowControl {
	Switching,
	/** The button that changes the router. */
	Edit,
	/** The arrow beside that button. */
	EditOptions,
	Menu,
}

/** A control of a router's row that has the keyboard focus. */
interface IModelRouterFocusedControl {
	readonly routerId: string;
	readonly control: ModelRouterRowControl;
}

/** What a router's row can do. */
interface IModelRouterRowActions {
	canSetSwitching(item: IModelRouterItem): boolean;
	setSwitching(item: IModelRouterItem, switching: ModelRouterSwitching): void;
	/**
	 * The ways to change the router. Its button does the first, and the others are under the arrow beside it.
	 * Each is named for the row, and its tooltip also names the router. None for a router that can't be changed.
	 */
	getEditActions(item: IModelRouterItem): Action[];
	showMenu(item: IModelRouterItem, anchor: HTMLElement): void;
}

class ModelRouterRenderer implements ITreeRenderer<ModelRouterTreeEntry, void, IModelRouterTemplate> {
	readonly templateId = ROUTER_TEMPLATE_ID;

	private readonly templates = new Set<IModelRouterTemplate>();
	private focusedRouterId: string | undefined;

	constructor(
		private readonly actions: IModelRouterRowActions,
		private readonly hoverService: IHoverService,
		private readonly contextMenuService: IContextMenuService,
	) { }

	renderTemplate(container: HTMLElement): IModelRouterTemplate {
		const templateDisposables = new DisposableStore();
		container.classList.add('model-router-row', 'model-router-router-row');
		const text = DOM.append(container, $('.model-router-row-text'));
		const title = DOM.append(text, $('.model-router-row-title'));
		const label = DOM.append(title, $('.model-router-row-label'));
		const count = DOM.append(title, $('.model-router-row-count'));
		const detail = DOM.append(text, $('.model-router-row-detail'));
		const actions = DOM.append(container, $('.model-router-row-actions'));
		// Named, as a bare switch would read as turning the router itself on and off.
		const switchingLabel = DOM.append(actions, $('span.model-router-switching-label', { 'aria-hidden': 'true' }, localize('modelRouters.switching', "Route switching")));
		const switching = templateDisposables.add(new Switch({ ariaLabel: '' }));
		actions.appendChild(switching.domNode);
		const edit = DOM.append(actions, $('.model-router-row-edit'));
		const moreActions = templateDisposables.add(new ActionBar(actions));
		// A click or a key press on an action is not one on the row, which would open the router's file.
		templateDisposables.add(DOM.addDisposableListener(actions, DOM.EventType.MOUSE_DOWN, event => event.stopPropagation()));
		templateDisposables.add(DOM.addDisposableListener(actions, DOM.EventType.CLICK, event => event.stopPropagation()));
		templateDisposables.add(DOM.addDisposableListener(actions, DOM.EventType.DBLCLICK, event => event.stopPropagation()));
		templateDisposables.add(DOM.addDisposableListener(actions, DOM.EventType.KEY_DOWN, event => {
			if (event.key === 'Enter' || event.key === ' ') {
				event.stopPropagation();
			}
		}));
		const template: IModelRouterTemplate = { container, label, count, detail, switchingLabel, switching, edit, moreActions, elementDisposables: new DisposableStore(), templateDisposables, routerId: undefined, editButtons: [] };
		this.templates.add(template);
		return template;
	}

	renderElement(node: ITreeNode<ModelRouterTreeEntry>, _index: number, template: IModelRouterTemplate): void {
		const item = node.element.item;
		template.elementDisposables.clear();
		setText(template.label, item.name, template.elementDisposables, this.hoverService);
		template.count.textContent = item.routes.length === 1
			? localize('modelRouters.routeCountOne', "1 route")
			: item.routes.length ? localize('modelRouters.routeCount', "{0} routes", item.routes.length) : '';
		setText(template.detail, item.description, template.elementDisposables, this.hoverService);
		template.container.classList.toggle('has-warning', item.hasWarning);
		template.routerId = item.id;
		this.renderEdit(item, template);

		const canSwitch = this.actions.canSetSwitching(item);
		template.switching.checked = item.switching === 'auto';
		template.switching.disabled = !canSwitch;
		template.switchingLabel.classList.toggle('disabled', !canSwitch);
		this.describeSwitching(template.switching, item);
		template.elementDisposables.add(template.switching.onChange(checked => {
			this.describeSwitching(template.switching, item);
			this.actions.setSwitching(item, checked ? 'auto' : 'first-turn');
		}));

		template.moreActions.clear();
		template.moreActions.push(template.elementDisposables.add(new Action(
			'modelRouter.moreActions',
			localize('modelRouters.moreActions', "More Actions for {0}", item.name),
			ThemeIcon.asClassName(Codicon.ellipsis),
			true,
			async () => this.actions.showMenu(item, template.moreActions.getContainer()),
		)), { icon: true, label: false });
		this.updateTabOrder(template);
	}

	/** The button that changes the router. More ways to change it are under an arrow beside it. */
	private renderEdit(item: IModelRouterItem, template: IModelRouterTemplate): void {
		const [primary, ...others] = this.actions.getEditActions(item).map(action => template.elementDisposables.add(action));
		template.editButtons = [];
		if (!primary) {
			return;
		}
		const options = { ...defaultButtonStyles, secondary: true, small: true };
		if (others.length) {
			const button = template.elementDisposables.add(new ButtonWithDropdown(template.edit, { ...options, contextMenuProvider: this.contextMenuService, addPrimaryActionToDropdown: false, actions: others }));
			button.label = primary.label;
			// Named after the label is set, which would name the button after itself.
			button.primaryButton.setAriaLabel(primary.tooltip);
			const moreWays = localize('modelRouters.editOptions', "More Ways to Edit {0}", item.name);
			button.dropdownButton.setTitle(moreWays);
			button.dropdownButton.setAriaLabel(moreWays);
			template.elementDisposables.add(button.onDidClick(() => primary.run()));
			template.editButtons = [button.primaryButton, button.dropdownButton];
		} else {
			const button = template.elementDisposables.add(new Button(template.edit, options));
			button.label = primary.label;
			button.setAriaLabel(primary.tooltip);
			template.elementDisposables.add(button.onDidClick(() => primary.run()));
			template.elementDisposables.add(toDisposable(() => button.element.remove()));
			template.editButtons = [button];
		}
	}

	private describeSwitching(control: Switch, item: IModelRouterItem): void {
		control.setAriaLabel(
			control.checked
				? localize('modelRouters.switchingOff', "Turn Off Route Switching for {0}", item.name)
				: localize('modelRouters.switchingOn', "Turn On Route Switching for {0}", item.name),
			item.switching === undefined
				? localize('modelRouters.switchingUnavailable', "This router has no routes to switch between.")
				: localize('modelRouters.switchingHover', "When on, a chat moves to another route when a message starts other work, which resets the prompt cache when the model changes. When off, it keeps the route picked for its first message."),
		);
	}

	/** Puts only the focused router's actions in the tab order. */
	setFocusedRouter(routerId: string | undefined): void {
		this.focusedRouterId = routerId;
		for (const template of this.templates) {
			this.updateTabOrder(template);
		}
	}

	/** The router that has the keyboard focus in one of its row's controls, and which control that is. */
	getFocusedControl(): IModelRouterFocusedControl | undefined {
		const focused = DOM.getActiveElement();
		for (const template of this.templates) {
			if (template.routerId !== undefined && DOM.isAncestor(focused, template.container)) {
				const editButton = template.editButtons.findIndex(button => button.hasFocus());
				const control = DOM.isAncestor(focused, template.switching.domNode) ? ModelRouterRowControl.Switching
					: editButton === 0 ? ModelRouterRowControl.Edit
						: editButton === 1 ? ModelRouterRowControl.EditOptions
							: ModelRouterRowControl.Menu;
				return { routerId: template.routerId, control };
			}
		}
		return undefined;
	}

	/** Gives the keyboard focus to a control of a router's row. False when it did not take it: the router has no row, or no longer has that control. */
	focusControl({ routerId, control }: IModelRouterFocusedControl): boolean {
		for (const template of this.templates) {
			if (template.routerId === routerId) {
				switch (control) {
					case ModelRouterRowControl.Switching: template.switching.domNode.focus(); break;
					case ModelRouterRowControl.Edit: template.editButtons.at(0)?.focus(); break;
					case ModelRouterRowControl.EditOptions: template.editButtons.at(1)?.focus(); break;
					case ModelRouterRowControl.Menu: template.moreActions.focus(); break;
				}
				return DOM.isAncestor(DOM.getActiveElement(), template.container);
			}
		}
		return false;
	}

	private updateTabOrder(template: IModelRouterTemplate): void {
		const focused = template.routerId !== undefined && template.routerId === this.focusedRouterId;
		template.switching.domNode.tabIndex = focused ? 0 : -1;
		for (const button of template.editButtons) {
			button.element.tabIndex = focused ? 0 : -1;
		}
		template.moreActions.setFocusable(focused);
	}

	disposeElement(_node: ITreeNode<ModelRouterTreeEntry>, _index: number, template: IModelRouterTemplate): void {
		template.elementDisposables.clear();
		template.editButtons = [];
		template.routerId = undefined;
	}

	disposeTemplate(template: IModelRouterTemplate): void {
		this.templates.delete(template);
		template.elementDisposables.dispose();
		template.templateDisposables.dispose();
	}
}

/** What the routers get from the editor that shows them. */
interface IModelRoutersWidgetHost {
	/**
	 * Gets the editor out of the way of what the routers open next, such as a chat, which a modal editor
	 * would cover. Resolves to false when the editor stays where it is, and the routers then open nothing.
	 */
	beforeNavigate(): Promise<boolean>;

	/** Opens a router's file beside the editor, so that a modal editor that shows the routers lists it as a tab. */
	openFile(file: URI): Promise<void>;
}

/**
 * The model routers of this window's own Copilot agent, each with the routes it picks between, and the form
 * for a new one. The view model has what it shows and does; the editor that shows it is its host.
 */
export class ModelRoutersWidget extends Disposable {

	/** Numbers the widgets, so that each names its own heading. */
	private static ids = 0;

	readonly element = $('.model-routers-widget');

	private readonly viewModel: ModelRoutersViewModel;
	private readonly listPage: HTMLElement;
	/** The ways to start a new router, which lead the page whether or not it lists any. */
	private readonly startButtons: Button[] = [];
	private readonly startHint: HTMLElement;
	/** The routers, under their heading. Hidden while there are none to list. */
	private readonly routersSection: HTMLElement;
	private readonly searchRow: HTMLElement;
	private readonly searchInput: InputBox;
	private readonly treeContainer: HTMLElement;
	private readonly tree: WorkbenchObjectTree<ModelRouterTreeEntry>;
	private readonly emptyState: HTMLElement;
	private readonly emptyTitle: HTMLElement;
	/** Takes the place of the list while a new router is being entered. */
	private readonly formPage: HTMLElement;
	private readonly form = this._register(new MutableDisposable<DisposableStore>());
	private openForm: ModelRouterForm | undefined;
	/** The file of the router the form is changing. */
	private formFile: URI | undefined;
	private size: { readonly height: number; readonly width: number } | undefined;
	private readonly routerRenderer: ModelRouterRenderer;
	/** Counts the forms asked for, so that a router read for one that is no longer wanted is dropped. */
	private formRequest = 0;
	/** Counts router menus asked for, so that one asked for later is not covered by one that had to read its file first. */
	private menuRequest = 0;

	constructor(
		private readonly host: IModelRoutersWidgetHost,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IContextViewService contextViewService: IContextViewService,
		@IContextMenuService private readonly contextMenuService: IContextMenuService,
		@IHoverService hoverService: IHoverService,
		@ICommandService private readonly commandService: ICommandService,
		@IChatWidgetService private readonly chatWidgetService: IChatWidgetService,
		@INotificationService private readonly notificationService: INotificationService,
		@IWorkbenchEnvironmentService private readonly environmentService: IWorkbenchEnvironmentService,
		@IDialogService private readonly dialogService: IDialogService,
	) {
		super();
		this.viewModel = this._register(instantiationService.createInstance(ModelRoutersViewModel));

		this.listPage = DOM.append(this.element, $('.model-routers-list'));
		DOM.append(this.listPage, $('p.model-routers-description')).textContent = localize('modelRouters.description', "A model router picks the model for each chat from routes you write, such as Opus for building and Haiku for quick questions. A decision model reads your message and picks the route.");

		const createTitle = DOM.append(this.listPage, $('h3.model-routers-section-title', undefined, localize('modelRouters.createTitle', "Create a Router")));
		createTitle.id = `model-routers-create-${ModelRoutersWidget.ids++}`;
		const starts = DOM.append(this.listPage, $('.model-routers-starts', { role: 'group', 'aria-labelledby': createTitle.id }));
		// The first two start a chat with the model router skill, which writes the router with the user.
		this.appendStart(starts, {
			title: localize('modelRouters.startFromChats', "From Your Recent Chats"),
			description: localize('modelRouters.startFromChatsDescription', "The agent reads your recent requests and suggests routes for the work you do."),
			badge: localize('modelRouters.startRecommended', "Recommended"),
			withSkill: true,
			run: () => this.runModelRouterSkill(localize('modelRouters.createFromChatsRequest', "Create a router. Look at my recent chats to see what kinds of work I do, and suggest routes for them.")),
		});
		this.appendStart(starts, {
			title: localize('modelRouters.startDescribe', "Describe It"),
			description: localize('modelRouters.startDescribeDescription', "Say which model to use for which kind of work, in your own words."),
			withSkill: true,
			run: () => this.runModelRouterSkill(localize({ key: 'modelRouters.createRequest', comment: ['The user finishes the sentence, so it ends with a colon and a space.'] }, "Create a router: ")),
		});
		// The routers of a remote agent are files on its machine, which only a chat with the skill can write.
		if (this.viewModel.canWriteFiles) {
			this.appendStart(starts, {
				title: localize('modelRouters.startBlank', "Start Blank"),
				description: localize('modelRouters.startBlankDescription', "Write the name and routes yourself."),
				run: async () => this.showForm(undefined),
			});
		}
		this.startHint = DOM.append(this.listPage, $('p.model-routers-start-hint', undefined, this.viewModel.canWriteFiles
			? localize({ key: 'modelRouters.startHint', comment: ['{0} is the name of a skill, which follows a slash as a chat command does'] }, "The first two open a new chat with /{0} filled in. Nothing is sent until you press Enter.", ModelRouterSkillName)
			: localize({ key: 'modelRouters.startHintRemote', comment: ['{0} is the name of a skill, which follows a slash as a chat command does'] }, "Both open a new chat with /{0} filled in. Nothing is sent until you press Enter.", ModelRouterSkillName)));

		this.routersSection = DOM.append(this.listPage, $('.model-routers-section'));
		DOM.append(this.routersSection, $('h3.model-routers-section-title', undefined, localize('modelRouters.routersTitle', "Your Routers")));
		this.searchRow = DOM.append(this.routersSection, $('.model-routers-search-container'));
		this.searchInput = this._register(new InputBox(this.searchRow, contextViewService, {
			placeholder: localize('modelRouters.search', "Type to search..."),
			ariaLabel: localize('modelRouters.searchAriaLabel', "Search Model Routers"),
			inputBoxStyles: getInputBoxStyle({ inputBorder: settingsTextInputBorder }),
		}));
		this._register(this.searchInput.onDidChange(() => this.render()));

		this.treeContainer = DOM.append(this.routersSection, $('.model-routers-tree'));
		const routerRenderer = this.routerRenderer = new ModelRouterRenderer({
			canSetSwitching: item => this.viewModel.canSetSwitching(item),
			setSwitching: (item, switching) => this.setSwitching(item, switching),
			getEditActions: item => this.getEditActions(item),
			showMenu: (item, anchor) => this.showRouterMenu(item, anchor).catch(onUnexpectedError),
		}, hoverService, contextMenuService);
		this.tree = this._register(instantiationService.createInstance(
			WorkbenchObjectTree<ModelRouterTreeEntry>,
			'ModelRoutersTree',
			this.treeContainer,
			new ModelRouterTreeDelegate(),
			[routerRenderer, new ModelRouterRouteRenderer(hoverService)],
			{
				indent: 8,
				renderIndentGuides: RenderIndentGuides.None,
				multipleSelectionSupport: false,
				setRowLineHeight: false,
				horizontalScrolling: false,
				openOnSingleClick: false,
				identityProvider: { getId: entry => entry.type === 'router' ? entry.item.id : `${entry.item.id}/${entry.index}` },
				accessibilityProvider: {
					getWidgetAriaLabel: () => localize('modelRouters.listLabel', "Model Routers"),
					getAriaLabel: getAriaLabel,
				},
				keyboardNavigationLabelProvider: { getKeyboardNavigationLabel: getLabel },
			},
		));
		this._register(this.tree.onDidOpen(event => {
			if (event.element) {
				this.openRouter(event.element.item).catch(onUnexpectedError);
			}
		}));
		this._register(this.tree.onContextMenu(event => {
			if (event.element) {
				this.showRouterMenu(event.element.item, event.anchor).catch(onUnexpectedError);
			}
		}));
		this._register(this.tree.onDidChangeFocus(event => {
			this.tree.setSelection([...event.elements]);
			const entry = event.elements[0];
			routerRenderer.setFocusedRouter(entry?.type === 'router' ? entry.item.id : undefined);
		}));

		this.emptyState = DOM.append(this.routersSection, $('.model-routers-empty'));
		this.emptyTitle = DOM.append(this.emptyState, $('.model-routers-empty-title', undefined, localize('modelRouters.noMatches', "No Matching Model Routers")));
		DOM.append(this.emptyState, $('.model-routers-empty-detail', undefined, localize('modelRouters.noMatchesDetail', "Try a different search.")));
		this.formPage = DOM.append(this.element, $('.model-routers-form-page'));
		this.formPage.style.display = 'none';

		this._register(this.viewModel.onDidChange(() => this.render()));
		this.render();
	}

	layout(height: number, width: number): void {
		this.size = { height, width };
		this.formPage.style.height = `${height}px`;
		if (this.openForm) {
			this.openForm.layout();
			return;
		}
		if (this.treeContainer.style.display === 'none') {
			return;
		}
		if (this.searchRow.style.display !== 'none') {
			this.searchInput.layout();
		}
		const treeHeight = Math.max(0, height - (this.treeContainer.getBoundingClientRect().top - this.element.getBoundingClientRect().top));
		this.treeContainer.style.height = `${treeHeight}px`;
		this.tree.layout(treeHeight, width - PADDING_RIGHT);
	}

	focus(): void {
		if (this.openForm) {
			this.openForm.focus();
		} else if (this.searchRow.style.display !== 'none') {
			this.searchInput.focus();
		} else if (this.treeContainer.style.display !== 'none') {
			this.tree.domFocus();
		} else {
			this.startButtons[0].focus();
		}
	}

	/** A way to start a new router: a button with what it does under its name. */
	private appendStart(parent: HTMLElement, start: { readonly title: string; readonly description: string; readonly badge?: string; readonly withSkill?: boolean; run(): Promise<void> }): void {
		const button = this._register(new Button(parent, {
			...defaultButtonStyles,
			secondary: true,
			supportIcons: true,
			ariaLabel: localize({ key: 'modelRouters.startAriaLabel', comment: ['{0} is what a button is named, and {1} says what it does'] }, "{0}. {1}", start.title, start.description),
		}));
		// The sparkle marks what starts a chat, as it does where customizations are generated.
		button.label = start.withSkill ? `$(${Codicon.sparkle.id}) ${start.title}` : start.title;
		button.element.classList.add('model-routers-start');
		if (start.badge) {
			DOM.append(button.element, $('span.model-routers-start-badge', undefined, start.badge));
		}
		DOM.append(button.element, $('span.model-routers-start-description', undefined, start.description));
		this._register(button.onDidClick(() => start.run().catch(onUnexpectedError)));
		this.startButtons.push(button);
	}

	/** Whether the form for a router is showing in place of the routers. */
	get isShowingForm(): boolean {
		return !!this.openForm;
	}

	/** The routers that are listed, which a search narrows down, as text. */
	getAccessibilityContent(): string {
		const query = this.searchInput.value.trim();
		const routers = this.viewModel.search(query);
		return [
			localize('modelRouters.title', "Model Routers"),
			...(routers.length ? [] : [query ? this.emptyTitle.textContent ?? '' : localize('modelRouters.none', "No Model Routers")]),
			...routers.flatMap(item => [
				getAriaLabel({ type: 'router', item }),
				...(item.switching ? [item.switching === 'auto'
					? localize('modelRouters.accessibleSwitchingOn', "Route switching is on.")
					: localize('modelRouters.accessibleSwitchingOff', "Route switching is off.")] : []),
				...item.routes.map((_route, index) => getAriaLabel({ type: 'route', item, index })),
			]),
		].join('\n\n');
	}

	private render(): void {
		if (this.form.value) {
			return;
		}
		const query = this.searchInput.value.trim();
		const routers = this.viewModel.search(query);
		const isEmpty = routers.length === 0;
		// With no routers at all, the ways to start one are the whole page. A search that finds none says so.
		const hasRouters = this.viewModel.routers.length > 0 || !!query;
		// A search that is typed in stays, so that what it hides can be shown again.
		const showSearch = this.viewModel.routers.length >= SEARCH_MIN_ROUTERS || !!query;
		// What is hidden can't keep the keyboard focus, as when the last router the tree lists is deleted.
		const hidesFocus = isEmpty && DOM.isAncestorOfActiveElement(this.treeContainer) || !showSearch && this.searchInput.hasFocus();
		this.routersSection.style.display = hasRouters ? '' : 'none';
		this.startHint.style.display = hasRouters ? 'none' : '';
		this.searchRow.style.display = showSearch ? '' : 'none';
		this.emptyState.style.display = isEmpty ? '' : 'none';
		this.treeContainer.style.display = isEmpty ? 'none' : '';
		// Rows are reused as the tree is rebuilt, so a focused switch or menu could end up being another router's.
		const focusedControl = this.routerRenderer.getFocusedControl();
		this.tree.setChildren(null, routers.map(item => ({
			element: { type: 'router', item },
			collapsible: item.routes.length > 0,
			// A search shows the routes it may have matched.
			collapsed: query ? ObjectTreeElementCollapseState.Expanded : ObjectTreeElementCollapseState.PreserveOrExpanded,
			children: item.routes.map((_route, index) => ({ element: { type: 'route', item, index } })),
		})));
		if (hidesFocus) {
			this.focus();
		} else if (focusedControl && !this.routerRenderer.focusControl(focusedControl)) {
			this.tree.domFocus();
		}
		if (this.size) {
			this.layout(this.size.height, this.size.width);
		}
	}

	/** Shows the form in place of the list, for the router read from its file or for a new one. */
	private showForm(existing: IOpenedModelRouter | undefined): void {
		this.formRequest++;
		const store = this.form.value = new DisposableStore();
		DOM.clearNode(this.formPage);
		// The form scrolls with the workbench's scrollbar, which sits in the page's right padding rather than over the fields.
		const viewport = $('.model-routers-form-viewport');
		const scrollable = store.add(new DomScrollableElement(viewport, { horizontal: ScrollbarVisibility.Hidden, vertical: ScrollbarVisibility.Auto, useShadows: false, className: 'model-routers-form-scrollable' }));
		this.formPage.appendChild(scrollable.getDomNode());
		// The viewport still scrolls natively, by touch, by the paging keys and to reveal the focus; the stylesheet hides its native scrollbar.
		viewport.style.overflowY = 'auto';
		const form = this.openForm = store.add(this.instantiationService.createInstance(ModelRouterForm, viewport, this.viewModel, existing));
		this.formFile = existing?.file;
		// The scrollbar follows where the browser scrolled to. Measuring the form first would put back an offset that a shorter form no longer has.
		const sync = () => {
			const scrollTop = viewport.scrollTop;
			scrollable.scanDomNode();
			scrollable.setScrollPosition({ scrollTop });
		};
		// The form grows as routes are added and as its fields wrap, and shrinks with the page.
		const resizeObserver = store.add(new DOM.DisposableResizeObserver('ModelRoutersWidget.form', sync, DOM.getWindow(this.formPage)));
		store.add(resizeObserver.observe(viewport));
		store.add(resizeObserver.observe(form.element));
		store.add(DOM.addDisposableListener(viewport, DOM.EventType.SCROLL, sync));
		store.add(form.onDidCancel(() => this.hideForm()));
		store.add(form.onDidSave(file => {
			this.hideForm();
			status(existing ? localize('modelRouters.saved', "Saved {0}", basename(file)) : localize('modelRouters.created', "Created {0}", basename(file)));
		}));
		this.listPage.style.display = 'none';
		this.formPage.style.display = '';
		form.focus();
	}

	private hideForm(): void {
		this.formRequest++;
		this.openForm = undefined;
		this.formFile = undefined;
		this.form.clear();
		DOM.clearNode(this.formPage);
		this.formPage.style.display = 'none';
		this.listPage.style.display = '';
		this.render();
		this.focus();
	}

	/** A router's menu: changing it here or in its file, what the model router skill can do with it, then deleting it. A router without a file has none. */
	private async showRouterMenu(item: IModelRouterItem, anchor: ReturnType<IContextMenuDelegate['getAnchor']>): Promise<void> {
		if (!item.file) {
			return;
		}
		const menuRequest = ++this.menuRequest;
		const formRequest = this.formRequest;
		// A router the agent warns about can have a file with errors, which the form can't show. Open File and Fix with AI put it right.
		const canEdit = this.viewModel.canEdit(item) && (!item.hasWarning || await this.viewModel.readsAsRouter(item));
		// Another menu, or the form, was asked for while the file was read.
		if (menuRequest !== this.menuRequest || formRequest !== this.formRequest || this._store.isDisposed) {
			return;
		}
		const action = (id: string, label: string, run: () => Promise<void>): Action => new Action(id, label, undefined, true, run);
		const withSkill = this.getSkillActions(item);
		const open = [action('modelRouter.openFile', localize('modelRouters.openFile', "Open File"), () => this.openRouterFile(item))];
		if (canEdit) {
			open.unshift(action('modelRouter.edit', localize('modelRouters.edit', "Edit..."), () => this.editRouter(item)));
		}
		// A router whose file has errors can be deleted too.
		const remove = this.viewModel.canEdit(item) ? [action('modelRouter.delete', localize('modelRouters.delete', "Delete"), () => this.deleteRouter(item))] : [];
		const actions = Separator.join(open, withSkill, remove);
		this.contextMenuService.showContextMenu({
			getAnchor: () => anchor,
			getActions: () => actions,
			onHide: () => disposeIfDisposable(actions),
		});
	}

	/** What the model router skill can do with a router: change it in a chat, and put it right when the agent warns about it. None for a router without a file. */
	private getSkillActions(item: IModelRouterItem): Action[] {
		if (!item.file) {
			return [];
		}
		const fileName = basename(item.file);
		const editWithAI = new Action('modelRouter.editWithAI', localize('modelRouters.editWithAI', "Edit with AI..."), undefined, true, () => this.runModelRouterSkill(localize({ key: 'modelRouters.editRequest', comment: ['{0} is a file name. The user finishes the sentence, so it ends with a comma and a space.'] }, "In {0}, ", fileName), item));
		editWithAI.tooltip = localize('modelRouters.editWithAITooltip', "Edit {0} with AI...", item.name);
		if (!item.hasWarning) {
			return [editWithAI];
		}
		const fix = new Action('modelRouter.fix', localize('modelRouters.fix', "Fix with AI"), undefined, true, () => this.runModelRouterSkill(localize({ key: 'modelRouters.fixRequest', comment: ['{0} is a file name'] }, "Fix {0}", fileName), item));
		fix.tooltip = localize('modelRouters.fixTooltip', "Fix {0} with AI", item.name);
		return [editWithAI, fix];
	}

	/**
	 * The ways to change a router from its row. One this window can change opens as Enter on its row opens it: in the
	 * form, or as its file when the form can't show it. The skill's ways follow, and are all a router has when its file is not on this machine.
	 */
	private getEditActions(item: IModelRouterItem): Action[] {
		const withSkill = this.getSkillActions(item);
		if (!this.viewModel.canEdit(item)) {
			return withSkill;
		}
		const edit = new Action('modelRouter.edit', localize('modelRouters.edit', "Edit..."), undefined, true, async () => { await this.openRouter(item); });
		edit.tooltip = localize('modelRouters.editTooltip', "Edit {0}...", item.name);
		return [edit, ...withSkill];
	}

	/** Deletes a router's file once the user agrees. The row goes once the agent has read its folder again. */
	private async deleteRouter(item: IModelRouterItem): Promise<void> {
		if (!item.file) {
			return;
		}
		const { confirmed } = await this.dialogService.confirm({
			message: localize('modelRouters.deleteConfirm', "Are you sure you want to delete '{0}'?", item.name),
			detail: localize('modelRouters.deleteDetail', "This action cannot be undone."),
			primaryButton: localize('modelRouters.deleteButton', "Delete"),
			type: 'warning',
		});
		if (!confirmed) {
			return;
		}
		try {
			await this.viewModel.deleteRouter(item);
			// The row goes only once the agent has read its folder again.
			status(localize('modelRouters.deleted', "Deleted {0}", item.name));
		} catch (error) {
			this.notificationService.error(localize('modelRouters.deleteFailed', "{0} could not be deleted. {1}", item.name, getErrorMessage(error)));
		}
	}

	/** The row follows once the agent has read the file again. When the file cannot be written, the row goes back to what the file says. */
	private async setSwitching(item: IModelRouterItem, switching: ModelRouterSwitching): Promise<void> {
		try {
			await this.viewModel.setSwitching(item, switching);
		} catch (error) {
			this.notificationService.error(localize('modelRouters.switchingFailed', "Route switching could not be changed for {0}. {1}", item.name, getErrorMessage(error)));
			this.render();
		}
	}

	/**
	 * Starts a chat with the model router skill, followed by `request` when there is one. A chat about a router
	 * starts on the model that router falls back to, not on the router it is about.
	 */
	private async runModelRouterSkill(request: string, item?: IModelRouterItem): Promise<void> {
		if (await this.host.beforeNavigate()) {
			// The routers are this window's own Copilot agent's, whichever agent the session that is showing has.
			await startCopilotChatWithPrompt(`/${ModelRouterSkillName} ${request}`, !!this.environmentService.isSessionsWindow, this.commandService, this.chatWidgetService, COPILOT_CLI_AGENT_PROVIDER_ID, item && this.viewModel.getTuningModel(item));
		}
	}

	/**
	 * Opens the router that `file` defines, as Enter on its row does, and says what came of it. A form that is
	 * showing stays, as it can hold what the user typed, and so do the routers when none of them is that file's.
	 */
	async openRouterOfFile(file: URI): Promise<ModelRouterOpenResult> {
		if (this.form.value) {
			return isEqual(this.formFile, file) ? { kind: 'form' } : this.blockedByForm();
		}
		const item = this.viewModel.routers.find(router => isEqual(router.file, file));
		return item ? this.openRouter(item) : this.blocked(localize('modelRouters.notListed', "{0} is not one of the model routers listed here.", basename(file)));
	}

	private blockedByForm(): ModelRouterOpenResult {
		return this.blocked(localize('modelRouters.formOpen', "Save or cancel the model router that is open first."));
	}

	private blocked(reason: string): ModelRouterOpenResult {
		this.notificationService.info(reason);
		return { kind: 'blocked', reason };
	}

	/** What Enter and a double click do: the router opens in the form, or as its file when the form cannot change it. */
	private async openRouter(item: IModelRouterItem): Promise<ModelRouterOpenResult> {
		if (!this.viewModel.canEdit(item)) {
			await this.openRouterFile(item);
			return { kind: 'file' };
		}
		const error = await this.readForForm(item);
		// A router the agent warns about can have a file that does not read as one, which is opened to be put right.
		if (error !== undefined && item.hasWarning) {
			await this.openRouterFile(item);
			return { kind: 'file' };
		}
		this.showEditError(item, error);
		return error === undefined ? { kind: 'form' } : { kind: 'blocked', reason: error };
	}

	private async editRouter(item: IModelRouterItem): Promise<void> {
		this.showEditError(item, await this.readForForm(item));
	}

	private showEditError(item: IModelRouterItem, error: string | undefined): void {
		if (error !== undefined) {
			this.notificationService.error(localize('modelRouters.editFailed', "{0} could not be opened to edit. {1}", item.name, error));
		}
	}

	/** Reads a router's file and shows it in the form. Resolves to what is wrong when the file cannot be read as a router. */
	private async readForForm(item: IModelRouterItem): Promise<string | undefined> {
		const request = ++this.formRequest;
		let read: IOpenedModelRouter | undefined;
		let problem: string | undefined;
		try {
			read = await this.viewModel.readRouter(item);
		} catch (error) {
			problem = getErrorMessage(error);
		}
		// Another form was asked for, or the routers were closed, while the file was read: what was read is dropped, and so is what went wrong with it.
		if (request !== this.formRequest || this._store.isDisposed) {
			return undefined;
		}
		if (read) {
			this.showForm(read);
		}
		return problem;
	}

	private async openRouterFile(item: IModelRouterItem): Promise<void> {
		if (item.file) {
			await this.host.openFile(item.file);
		}
	}
}
