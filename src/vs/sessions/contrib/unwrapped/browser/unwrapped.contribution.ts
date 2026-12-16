/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import '../../../../workbench/contrib/unwrapped/browser/unwrappedShared.contribution.js';
import './media/unwrappedEntry.css';
import * as DOM from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Event } from '../../../../base/common/event.js';
import { Disposable, DisposableMap, IDisposable, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { autorun, observableFromEvent } from '../../../../base/common/observable.js';
import { localize, localize2 } from '../../../../nls.js';
import { Action2, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ContextKeyExpr, IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { IInstantiationService, ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { WorkbenchPhase, registerWorkbenchContribution2 } from '../../../../workbench/common/contributions.js';
import { IChatWidget, IChatWidgetService } from '../../../../workbench/contrib/chat/browser/chat.js';
import { ChatContextKeys } from '../../../../workbench/contrib/chat/common/actions/chatContextKeys.js';
import { ICustomViewService } from '../../../../workbench/contrib/sessions/browser/customView.js';
import { registerSessionsListNavigationItem } from '../../../../workbench/contrib/sessions/browser/views/sessionsListNavigation.js';
import { SessionsCategories } from '../../../../workbench/contrib/sessions/common/categories.js';
import { UnwrappedBanner } from '../../../../workbench/contrib/unwrapped/browser/unwrappedCard.js';
import { UNWRAPPED_VIEW_ID, UnwrappedView } from '../../../../workbench/contrib/unwrapped/browser/unwrappedView.js';
import { isUnwrappedImmersive, UnwrappedEnabled, unwrappedImmersiveSetting } from '../../../../workbench/contrib/unwrapped/common/unwrappedConfiguration.js';
import { IWorkbenchLayoutService, Parts } from '../../../../workbench/services/layout/browser/layoutService.js';

const sessionsUnwrappedEnabled = ContextKeyExpr.and(ChatContextKeys.enabled, UnwrappedEnabled)!;
const openCommand = 'sessions.reflections.open';

class UnwrappedContribution extends Disposable {
	static readonly ID = 'sessions.contrib.unwrapped';

	constructor(
		@ICustomViewService customViewService: ICustomViewService,
		@IContextKeyService contextKeyService: IContextKeyService,
	) {
		super();
		const viewRegistration = this._register(new MutableDisposable<IDisposable>());
		const updateRegistration = () => {
			if (contextKeyService.contextMatchesRules(sessionsUnwrappedEnabled)) {
				viewRegistration.value ??= customViewService.registerCustomView({ id: UNWRAPPED_VIEW_ID, ctor: new SyncDescriptor(UnwrappedView) });
			} else {
				if (customViewService.activeCustomView.get()?.id === UNWRAPPED_VIEW_ID) {
					customViewService.hideCustomView();
				}
				viewRegistration.clear();
			}
		};
		this._register(registerSessionsListNavigationItem({
			id: 'unwrapped', viewId: UNWRAPPED_VIEW_ID,
			label: localize('unwrapped.sidebar', "VS Code Reflections"),
			icon: Codicon.gift,
			when: ContextKeyExpr.and(sessionsUnwrappedEnabled, ContextKeyExpr.not(`config.${unwrappedImmersiveSetting}`))!,
		}));
		const contextKeys = new Set(sessionsUnwrappedEnabled.keys());
		this._register(contextKeyService.onDidChangeContext(event => {
			if (event.affectsSome(contextKeys)) {
				updateRegistration();
			}
		}));
		updateRegistration();
	}
}

registerWorkbenchContribution2(UnwrappedContribution.ID, UnwrappedContribution, WorkbenchPhase.BlockRestore);

class ImmersiveUnwrappedContribution extends Disposable {
	static readonly ID = 'sessions.contrib.immersiveUnwrapped';

	constructor(
		@IChatWidgetService widgets: IChatWidgetService,
		@IConfigurationService configurationService: IConfigurationService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@ICustomViewService customViews: ICustomViewService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IWorkbenchLayoutService layout: IWorkbenchLayoutService,
	) {
		super();
		const keys = new Set([...sessionsUnwrappedEnabled.keys(), `config.${unwrappedImmersiveSetting}`]);
		const enabled = observableFromEvent(this, Event.filter(contextKeyService.onDidChangeContext, event => event.affectsSome(keys)),
			() => isUnwrappedImmersive(configurationService) && contextKeyService.contextMatchesRules(sessionsUnwrappedEnabled));
		this._register(autorun(reader => {
			if (!enabled.read(reader)) {
				return;
			}
			const banners = reader.store.add(new DisposableMap<IChatWidget, UnwrappedBanner>());
			const attach = (widget: IChatWidget) => {
				// Agents uses the input-only Chat widget. Its welcome surface is the surrounding new-session column.
				const column = widget.rendersInputOnTop && widget.domNode.closest<HTMLElement>('.chat-view-new .default-new-session > .new-chat-widget-content');
				if (column) {
					const banner = instantiationService.createInstance(UnwrappedBanner, column, openCommand);
					banners.set(widget, banner);
					banner.element.classList.add('agents-unwrapped-card');
				}
			};
			widgets.getAllWidgets().forEach(attach);
			reader.store.add(widgets.onDidAddWidget(attach));
			reader.store.add(widgets.onDidRemoveWidget(widget => banners.deleteAndDispose(widget)));
		}));

		this._register(autorun(reader => {
			if (!enabled.read(reader) || customViews.activeCustomView.read(reader)?.id !== UNWRAPPED_VIEW_ID) {
				return;
			}
			const host = layout.getContainer(mainWindow, Parts.CUSTOM_VIEW_GRID_PART);
			if (host) {
				host.classList.add('unwrapped-immersive-host');
				reader.store.add(toDisposable(() => host.classList.remove('unwrapped-immersive-host')));
				reader.store.add(DOM.addDisposableListener(host, DOM.EventType.KEY_DOWN, event => {
					if (event.key === 'Escape' && !event.defaultPrevented) {
						DOM.EventHelper.stop(event, true);
						customViews.hideCustomView();
					}
				}));
			}
			// The custom-view host already covers the editor, session grid, secondary side bar and panel.
			if (layout.isVisible(Parts.SIDEBAR_PART)) {
				layout.setPartHidden(true, Parts.SIDEBAR_PART);
				reader.store.add(toDisposable(() => layout.setPartHidden(false, Parts.SIDEBAR_PART)));
			}
		}));
	}
}

registerWorkbenchContribution2(ImmersiveUnwrappedContribution.ID, ImmersiveUnwrappedContribution, WorkbenchPhase.AfterRestored);

registerAction2(class ShowUnwrappedAction extends Action2 {
	constructor() {
		super({
			id: openCommand,
			title: localize2('unwrapped.open', "Open VS Code Reflections"),
			category: SessionsCategories.Sessions,
			precondition: sessionsUnwrappedEnabled,
			f1: true,
		});
	}

	run(accessor: ServicesAccessor): void {
		if (accessor.get(IContextKeyService).contextMatchesRules(sessionsUnwrappedEnabled)) {
			accessor.get(ICustomViewService).showCustomView(UNWRAPPED_VIEW_ID);
		}
	}
});
