/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $, append } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { localize, localize2 } from '../../../../nls.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { createDecorator, IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { registerIcon } from '../../../../platform/theme/common/iconRegistry.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { IViewPaneOptions, ViewPane } from '../../../browser/parts/views/viewPane.js';
import { ViewPaneContainer } from '../../../browser/parts/views/viewPaneContainer.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { Extensions as ViewExtensions, IViewContainersRegistry, IViewDescriptorService, IViewsRegistry, ViewContainerLocation } from '../../../common/views.js';
import { IViewsService } from '../../../services/views/common/viewsService.js';

export const ACTION_PLATFORM_TASK_DETAIL_CONTAINER_ID = 'workbench.view.actionPlatformTaskDetail';
export const ACTION_PLATFORM_TASK_DETAIL_VIEW_ID = 'actionPlatform.taskDetail';

const detailIcon = registerIcon('action-platform-task-detail-view-icon', Codicon.output, localize('actionPlatform.taskDetailViewIcon', "View icon of the task output view."));

export interface IActionPlatformTaskDetailHost {
	readonly _serviceBrand: undefined;
	readonly onDidChange: Event<void>;
	readonly element: HTMLElement | undefined;

	/**
	 * Shows the element in the task output view and opens that view. Dispose the result to take it away again.
	 */
	attach(element: HTMLElement): IDisposable;
}

export const IActionPlatformTaskDetailHost = createDecorator<IActionPlatformTaskDetailHost>('actionPlatformTaskDetailHost');

class ActionPlatformTaskDetailHost extends Disposable implements IActionPlatformTaskDetailHost {

	declare readonly _serviceBrand: undefined;

	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;

	private current: HTMLElement | undefined;

	constructor(@IViewsService private readonly viewsService: IViewsService) {
		super();
	}

	get element(): HTMLElement | undefined {
		return this.current;
	}

	attach(element: HTMLElement): IDisposable {
		const changed = this.current !== element;

		this.current = element;

		if (changed) {
			this._onDidChange.fire();
		}

		this.viewsService.openView(ACTION_PLATFORM_TASK_DETAIL_VIEW_ID, false);

		return toDisposable(() => {
			if (this.current === element) {
				this.current = undefined;
				this._onDidChange.fire();
			}
		});
	}
}

registerSingleton(IActionPlatformTaskDetailHost, ActionPlatformTaskDetailHost, InstantiationType.Delayed);

class TaskDetailPane extends ViewPane {

	private host: HTMLElement | undefined;
	private empty: HTMLElement | undefined;

	constructor(
		options: IViewPaneOptions,
		@IKeybindingService keybindingService: IKeybindingService,
		@IContextMenuService contextMenuService: IContextMenuService,
		@IConfigurationService configurationService: IConfigurationService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IViewDescriptorService viewDescriptorService: IViewDescriptorService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IOpenerService openerService: IOpenerService,
		@IThemeService themeService: IThemeService,
		@IHoverService hoverService: IHoverService,
		@IActionPlatformTaskDetailHost private readonly detailHost: IActionPlatformTaskDetailHost,
	) {
		super(options, keybindingService, contextMenuService, configurationService, contextKeyService, viewDescriptorService, instantiationService, openerService, themeService, hoverService);

		this._register(this.detailHost.onDidChange(() => this.sync()));
	}

	protected override renderBody(container: HTMLElement): void {
		super.renderBody(container);

		this.host = append(container, $('.action-platform-tasks.ap-td.ap-td-docked'));
		this.empty = append(this.host, $('.ap-td-docked-empty'));
		this.empty.textContent = localize('actionPlatform.taskDetailEmpty', "Open a task to follow its live output, input, changes, tests, git state and context here.");
		this.sync();
	}

	private sync(): void {
		const host = this.host;
		const element = this.detailHost.element;

		if (!host) {
			return;
		}

		for (const child of Array.from(host.children)) {
			if (child !== this.empty && child !== element) {
				child.remove();
			}
		}

		if (element && element.parentElement !== host) {
			host.appendChild(element);
		}

		this.empty?.classList.toggle('hidden', !!element);
	}
}

class ActionPlatformTaskDetailContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.actionPlatformTaskDetail';

	constructor() {
		super();

		const container = Registry.as<IViewContainersRegistry>(ViewExtensions.ViewContainersRegistry).registerViewContainer({
			id: ACTION_PLATFORM_TASK_DETAIL_CONTAINER_ID,
			title: localize2('actionPlatform.taskDetailContainer', "Task Output"),
			ctorDescriptor: new SyncDescriptor(ViewPaneContainer, [ACTION_PLATFORM_TASK_DETAIL_CONTAINER_ID, { mergeViewWithContainerWhenSingleView: true }]),
			icon: detailIcon,
			order: 3,
			hideIfEmpty: false
		}, ViewContainerLocation.AuxiliaryBar);

		Registry.as<IViewsRegistry>(ViewExtensions.ViewsRegistry).registerViews([{
			id: ACTION_PLATFORM_TASK_DETAIL_VIEW_ID,
			name: localize2('actionPlatform.taskDetailView', "Task Output"),
			ctorDescriptor: new SyncDescriptor(TaskDetailPane),
			containerIcon: detailIcon,
			canToggleVisibility: false,
			canMoveView: true,
			order: 0
		}], container);
	}
}

registerWorkbenchContribution2(ActionPlatformTaskDetailContribution.ID, ActionPlatformTaskDetailContribution, WorkbenchPhase.BlockStartup);
