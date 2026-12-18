/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import './media/scm.css';
import { Dimension } from '../../../../base/browser/dom.js';
import { Event } from '../../../../base/common/event.js';
import { MutableDisposable } from '../../../../base/common/lifecycle.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { HISTORY_VIEW_PANE_ID, REPOSITORIES_VIEW_PANE_ID, VIEWLET_ID } from '../common/scm.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IWorkbenchLayoutService } from '../../../services/layout/browser/layoutService.js';
import { IExtensionService } from '../../../services/extensions/common/extensions.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IAddedViewDescriptorRef, IViewDescriptorService } from '../../../common/views.js';
import { ViewPane } from '../../../browser/parts/views/viewPane.js';
import { ViewPaneContainer } from '../../../browser/parts/views/viewPaneContainer.js';
import { ILogService } from '../../../../platform/log/common/log.js';

export class SCMViewPaneContainer extends ViewPaneContainer {

	private readonly repositoriesListener = this._register(new MutableDisposable());
	private constrainedGraphSize: { requested: number; actual: number } | undefined;

	constructor(
		@IWorkbenchLayoutService layoutService: IWorkbenchLayoutService,
		@ITelemetryService telemetryService: ITelemetryService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IContextMenuService contextMenuService: IContextMenuService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
		@IConfigurationService configurationService: IConfigurationService,
		@IExtensionService extensionService: IExtensionService,
		@IWorkspaceContextService contextService: IWorkspaceContextService,
		@IViewDescriptorService viewDescriptorService: IViewDescriptorService,
		@ILogService logService: ILogService,
	) {
		super(VIEWLET_ID, { mergeViewWithContainerWhenSingleView: true }, instantiationService, configurationService, layoutService, contextMenuService, telemetryService, extensionService, themeService, storageService, contextService, viewDescriptorService, logService);
	}

	override create(parent: HTMLElement): void {
		super.create(parent);
		parent.classList.add('scm-viewlet');
		this._register(this.onDidSashChange(() => this.clearGraphSize()));
	}

	override layout(dimension: Dimension): void {
		const graph = this.repositoriesListener.value && this.getView(HISTORY_VIEW_PANE_ID);
		const previousSize = graph && this.getPaneSize(graph);
		super.layout(dimension);
		if (graph && this.getPaneSize(graph) !== previousSize) {
			this.clearGraphSize();
		}
	}

	protected override onDidAddViewDescriptors(added: IAddedViewDescriptorRef[]): ViewPane[] {
		const graph = this.getView(HISTORY_VIEW_PANE_ID);
		const requested = graph?.isExpanded() ? this.getPaneSize(graph) : undefined;
		const panes = super.onDidAddViewDescriptors(added);
		const repositories = panes.find(pane => pane.id === REPOSITORIES_VIEW_PANE_ID);
		if (repositories && graph && requested !== undefined) {
			// Repositories adjusts its size again once the tree has measured its rows.
			this.repositoriesListener.value = Event.runAndSubscribe(repositories.onDidChange, () => {
				if (graph.isExpanded() && this.getPaneSize(graph) !== requested) {
					super.resizePane(graph, requested);
					const actual = this.getPaneSize(graph);
					this.constrainedGraphSize = actual < requested ? { requested, actual } : undefined;
				}
			});
		}
		return panes;
	}

	override resizePane(pane: ViewPane, size: number): void {
		if (pane.id === HISTORY_VIEW_PANE_ID) {
			this.clearGraphSize();
		}
		super.resizePane(pane, size);
	}

	override removePanes(panes: ViewPane[]): void {
		const removingRepositories = panes.some(pane => pane.id === REPOSITORIES_VIEW_PANE_ID);
		if (!removingRepositories && !panes.some(pane => pane.id === HISTORY_VIEW_PANE_ID)) {
			return super.removePanes(panes);
		}

		const graph = this.getView(HISTORY_VIEW_PANE_ID);
		const size = graph?.isExpanded() && !panes.includes(graph) ? this.getPaneSize(graph) : undefined;
		const constrained = this.constrainedGraphSize;
		this.clearGraphSize();
		super.removePanes(panes);
		if (graph && size !== undefined) {
			super.resizePane(graph, constrained?.actual === size ? constrained.requested : size);
		}
	}

	private clearGraphSize(): void {
		this.repositoriesListener.clear();
		this.constrainedGraphSize = undefined;
	}

	override getOptimalWidth(): number {
		return 400;
	}
}
