/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Action, IAction } from '../../../../base/common/actions.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Event } from '../../../../base/common/event.js';
import { DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { IToolBarResponsiveBehaviorOptions } from '../../../../base/browser/ui/toolbar/toolbar.js';
import { IActionViewItem } from '../../../../base/browser/ui/actionbar/actionbar.js';
import { IBaseActionViewItemOptions } from '../../../../base/browser/ui/actionbar/actionViewItems.js';
import { IMenuCreateOptions, IMenuService, MenuId, MenuItemAction, MenuRegistry, SubmenuItemAction } from '../../../../platform/actions/common/actions.js';
import { MenuService } from '../../../../platform/actions/common/menuService.js';
import { ContextKeyService } from '../../../../platform/contextkey/browser/contextKeyService.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { MockKeybindingService } from '../../../../platform/keybinding/test/common/mockKeybindingService.js';
import { AuxiliaryBarPart } from '../../../browser/parts/auxiliarybar/auxiliaryBarPart.js';
import { IComposite } from '../../../common/composite.js';
import { Extensions as ViewExtensions, IViewContainersRegistry, IViewDescriptor, IViewDescriptorService, IViewsRegistry, ViewContainerLocation } from '../../../common/views.js';
import { ViewDescriptorService } from '../../../services/views/browser/viewDescriptorService.js';
import { workbenchInstantiationService } from '../workbenchTestServices.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { ViewPaneContainer } from '../../../browser/parts/views/viewPaneContainer.js';

const newChatMenu = MenuId.for('test.auxiliaryBar.newChat');
/** The menu of the part's own title actions, after those of its view, such as Maximize and Hide. */
export const testAuxiliaryBarGlobalActionsMenu = MenuId.for('test.auxiliaryBar.title');

class TestAuxiliaryBarMenuService extends MenuService {
	override createMenu(id: MenuId, contextKeyService: IContextKeyService, options?: IMenuCreateOptions) {
		return super.createMenu(id === MenuId.AuxiliaryBarTitle ? testAuxiliaryBarGlobalActionsMenu : id, contextKeyService, options);
	}
}

/**
 * Registers a view container with one view in the secondary side bar until `store` is disposed, for its view container bar
 * to show a tab for.
 */
export function registerTestAuxiliaryBarViewContainer(store: Pick<DisposableStore, 'add'>, title = 'test'): void {
	const viewContainersRegistry = Registry.as<IViewContainersRegistry>(ViewExtensions.ViewContainersRegistry);
	const viewsRegistry = Registry.as<IViewsRegistry>(ViewExtensions.ViewsRegistry);
	const id = `test.auxiliaryBar.${generateUuid()}`;
	const container = viewContainersRegistry.registerViewContainer({ id, title: { value: title, original: title }, ctorDescriptor: new SyncDescriptor(ViewPaneContainer) }, ViewContainerLocation.AuxiliaryBar);
	// The view is never opened
	const views: IViewDescriptor[] = [{ id: `${id}.view`, name: { value: 'view', original: 'view' }, ctorDescriptor: null! }];
	viewsRegistry.registerViews(views, container);
	store.add(toDisposable(() => {
		viewsRegistry.deregisterViews(views, container);
		viewContainersRegistry.deregisterViewContainer(container);
	}));
}

/**
 * Creates a secondary side bar part with the Chat view's title actions.
 * Parts that coexist in one test must share a `viewDescriptorService`: each instance registers
 * a reset-location command for every registered view container, and command ids are global.
 */
export function createTestAuxiliaryBarPart(container: HTMLElement, store: Pick<DisposableStore, 'add'>, options?: { readonly globalActions?: boolean; readonly onDidUpdateKeybindings?: Event<void>; readonly viewDescriptorService?: IViewDescriptorService; readonly compositeBar?: boolean }): TestAuxiliaryBarPart {
	const instantiationService = workbenchInstantiationService({}, store);
	const onDidUpdateKeybindings = options?.onDidUpdateKeybindings;
	if (onDidUpdateKeybindings) {
		instantiationService.stub(IKeybindingService, new class extends MockKeybindingService {
			override get onDidUpdateKeybindings() { return onDidUpdateKeybindings; }
		}());
	}
	instantiationService.stub(IContextKeyService, store.add(instantiationService.createInstance(ContextKeyService)));
	instantiationService.stub(IViewDescriptorService, options?.viewDescriptorService ?? store.add(instantiationService.createInstance(ViewDescriptorService)));
	instantiationService.stub(IMenuService, store.add(instantiationService.createInstance(TestAuxiliaryBarMenuService)));
	for (const [order, [id, title, icon]] of (options?.globalActions === false ? [] : [
		['test.maximize', 'Maximize Secondary Side Bar', Codicon.screenFull],
		['test.close', 'Hide Secondary Side Bar', Codicon.close],
	] as const).entries()) {
		store.add(MenuRegistry.appendMenuItem(testAuxiliaryBarGlobalActionsMenu, { command: { id, title, icon }, group: 'navigation', order }));
	}
	const part = store.add(options?.compositeBar ? instantiationService.createInstance(TestAuxiliaryBarPartWithCompositeBar) : instantiationService.createInstance(TestAuxiliaryBarPart));
	part.create(container);
	const newChat = instantiationService.createInstance(MenuItemAction, { id: 'new', title: 'New Chat', icon: Codicon.plus }, undefined, undefined, undefined, undefined);
	const newWindow = instantiationService.createInstance(MenuItemAction, { id: 'window', title: 'New Chat in New Window' }, undefined, undefined, undefined, undefined);
	part.setTitleActions('Chat', [
		new SubmenuItemAction({ submenu: newChatMenu, title: 'New Chat', icon: Codicon.plus, isSplitButton: true }, undefined, [newChat, newWindow]),
		instantiationService.createInstance(MenuItemAction, { id: 'settings', title: 'Open Customizations', icon: Codicon.gear }, undefined, undefined, undefined, undefined),
	], [store.add(new Action('history', 'History'))]);
	return part;
}

export class TestAuxiliaryBarPart extends AuxiliaryBarPart {

	private toolbarAvailableWidth: number | undefined;

	/** Renders title actions as the active view would, such as the Chat view's New button. */
	viewActionViewItemProvider: ((action: IAction, options: IBaseActionViewItemOptions) => IActionViewItem | undefined) | undefined;

	protected override actionViewItemProvider(action: IAction, options: IBaseActionViewItemOptions): IActionViewItem | undefined {
		return this.viewActionViewItemProvider?.(action, options) ?? super.actionViewItemProvider(action, options);
	}

	protected override getActiveComposite(): IComposite {
		return {
			onDidFocus: Event.None,
			onDidBlur: Event.None,
			hasFocus: () => false,
			getId: () => 'test.chat',
			getTitle: () => 'Chat',
			getControl: () => undefined,
			focus: () => { },
		};
	}

	protected override getToolbarResponsiveBehavior(): IToolBarResponsiveBehaviorOptions {
		return {
			...super.getToolbarResponsiveBehavior(),
			getAvailableWidth: () => this.toolbarAvailableWidth ?? this.toolBar?.getElement().getBoundingClientRect().width ?? 0,
		};
	}

	protected override shouldShowCompositeBar(): boolean {
		return false;
	}

	setToolbarAvailableWidth(width: number): void {
		this.toolbarAvailableWidth = width;
	}

	setTitleActions(title: string, primary: IAction[], secondary: IAction[]): void {
		this.titleLabel?.updateTitle('test.chat', title, '');
		this.toolBar?.setAriaLabel(`${title} actions`);
		this.toolBar?.setActions(primary, secondary);
	}

	/** The minimum width the title toolbar fits the given action with. */
	getActionMinWidth(action: IAction): number | undefined {
		return this.getToolbarResponsiveBehavior().getActionMinWidth?.(action);
	}

	get toolbar() {
		return this.toolBar!;
	}
}

/** A secondary side bar part that shows its view container bar, in its title as by default. */
class TestAuxiliaryBarPartWithCompositeBar extends TestAuxiliaryBarPart {
	protected override shouldShowCompositeBar(): boolean {
		return true;
	}
}
