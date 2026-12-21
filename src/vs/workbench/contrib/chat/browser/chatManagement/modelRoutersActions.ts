/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { BaseActionViewItem, IActionViewItemOptions } from '../../../../../base/browser/ui/actionbar/actionViewItems.js';
import { Button } from '../../../../../base/browser/ui/button/button.js';
import { IAction } from '../../../../../base/common/actions.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { localize, localize2 } from '../../../../../nls.js';
import { SubmenuEntryActionViewItem } from '../../../../../platform/actions/browser/menuEntryActionViewItem.js';
import { Action2, MenuId, MenuItemAction, MenuRegistry, registerAction2, SubmenuItemAction } from '../../../../../platform/actions/common/actions.js';
import { RawContextKey } from '../../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../../platform/contextview/browser/contextView.js';
import { IInstantiationService, ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../../../platform/keybinding/common/keybinding.js';
import { defaultButtonStyles } from '../../../../../platform/theme/browser/defaultStyles.js';
import { IThemeService } from '../../../../../platform/theme/common/themeService.js';

/** The actions beside the title of the page that lists model routers. */
export const ModelRoutersToolbarMenu = new MenuId('ModelRoutersToolbar');
/** The actions under More Actions, beside those. */
export const ModelRoutersMoreActionsMenu = new MenuId('ModelRoutersMoreActions');

/** Whether the page can write router files, which it can't when they are on a remote agent's machine. */
export const ModelRoutersCanWriteFilesContext = new RawContextKey<boolean>('modelRoutersCanWriteFiles', false, localize('modelRoutersCanWriteFiles', "Whether the model routers that are listed can be created and changed in a form"));

/** What the page's actions do, given to them as the page that shows them. */
export interface IModelRoutersToolbarContext {
	/** Starts a chat in which the user says which model is for which kind of work. */
	createWithAgent(): Promise<void>;
	/** Starts a chat that suggests routes from the user's recent chats. */
	createFromRecentChats(): Promise<void>;
	/** Opens the form for a new router. */
	createManually(): void;
}

const CREATE_WITH_AGENT_ID = 'workbench.action.chat.modelRouters.createWithAgent';

function isToolbarContext(context: unknown): context is IModelRoutersToolbarContext {
	return typeof (context as Partial<IModelRoutersToolbarContext> | undefined)?.createWithAgent === 'function';
}

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: CREATE_WITH_AGENT_ID,
			title: localize2('modelRouters.createWithAgent', "Create with Agent"),
			menu: { id: ModelRoutersToolbarMenu, group: 'navigation', order: 1 },
		});
	}
	async run(_accessor: ServicesAccessor, context?: unknown): Promise<void> {
		if (isToolbarContext(context)) {
			await context.createWithAgent();
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'workbench.action.chat.modelRouters.createManually',
			title: localize2('modelRouters.createManually', "Create Manually"),
			menu: { id: ModelRoutersToolbarMenu, group: 'navigation', order: 2, when: ModelRoutersCanWriteFilesContext },
		});
	}
	run(_accessor: ServicesAccessor, context?: unknown): void {
		if (isToolbarContext(context)) {
			context.createManually();
		}
	}
});

registerAction2(class extends Action2 {
	constructor() {
		super({
			id: 'workbench.action.chat.modelRouters.createFromRecentChats',
			title: localize2('modelRouters.createFromRecentChats', "Create from Your Recent Chats"),
			menu: { id: ModelRoutersMoreActionsMenu, group: 'navigation', order: 1 },
		});
	}
	async run(_accessor: ServicesAccessor, context?: unknown): Promise<void> {
		if (isToolbarContext(context)) {
			await context.createFromRecentChats();
		}
	}
});

MenuRegistry.appendMenuItem(ModelRoutersToolbarMenu, {
	submenu: ModelRoutersMoreActionsMenu,
	title: localize2('modelRouters.moreActions', "More Actions"),
	icon: Codicon.ellipsis,
	group: 'navigation',
	order: 3,
});

/** A page action as a button. The first of them is the page's main action. */
class ModelRoutersButtonActionViewItem extends BaseActionViewItem {

	private button: Button | undefined;

	constructor(action: IAction, options: IActionViewItemOptions, private readonly secondary: boolean) {
		super(undefined, action, options);
	}

	override render(container: HTMLElement): void {
		this.element = container;
		const button = this.button = this._register(new Button(container, { ...defaultButtonStyles, secondary: this.secondary }));
		button.label = this._action.label;
		this._register(button.onDidClick(() => this.actionRunner.run(this._action, this._context)));
		this.updateEnabled();
	}

	// The toolbar keeps one of its items in the tab order, and moves between them with the arrow keys.
	override focus(): void {
		this.setFocusable(true);
		this.button?.focus();
	}

	override blur(): void {
		this.setFocusable(false);
		this.button?.element.blur();
	}

	override setFocusable(focusable: boolean): void {
		if (this.button) {
			this.button.element.tabIndex = focusable ? 0 : -1;
		}
	}

	protected override updateEnabled(): void {
		if (this.button) {
			// Enabling a button puts it in the tab order, which is the toolbar's to decide.
			const tabIndex = this.button.element.tabIndex;
			this.button.enabled = this._action.enabled;
			this.button.element.tabIndex = tabIndex;
		}
	}
}

/** What is under More Actions, as a menu that says when it opens. */
class ModelRoutersMoreActionsViewItem extends SubmenuEntryActionViewItem {

	constructor(
		action: SubmenuItemAction,
		options: IActionViewItemOptions,
		onWillShowMenu: () => void,
		@IKeybindingService keybindingService: IKeybindingService,
		@IContextMenuService contextMenuService: IContextMenuService,
		@IThemeService themeService: IThemeService,
	) {
		super(action, { ...options, classNames: ['codicon', 'codicon-more', 'management-modal-more-actions'] }, keybindingService, contextMenuService, themeService);
		this._register(this.onDidChangeVisibility(visible => {
			if (visible) {
				onWillShowMenu();
			}
		}));
	}
}

/**
 * Shows the page's actions as buttons, and what is under More Actions as a menu beside them. `onWillShowMenu` runs as
 * that menu opens, so that the page can drop a menu it was still about to show.
 */
export function createModelRoutersActionViewItem(action: IAction, options: IActionViewItemOptions, instantiationService: IInstantiationService, onWillShowMenu: () => void): BaseActionViewItem | undefined {
	if (action instanceof MenuItemAction) {
		return new ModelRoutersButtonActionViewItem(action, options, action.id !== CREATE_WITH_AGENT_ID);
	}
	if (action instanceof SubmenuItemAction) {
		return instantiationService.createInstance(ModelRoutersMoreActionsViewItem, action, options, onWillShowMenu);
	}
	return undefined;
}
