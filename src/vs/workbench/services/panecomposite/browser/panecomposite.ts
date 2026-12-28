/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { Event } from '../../../../base/common/event.js';
import { PaneCompositeDescriptor } from '../../../browser/panecomposite.js';
import { IProgressIndicator } from '../../../../platform/progress/common/progress.js';
import { IPaneComposite } from '../../../common/panecomposite.js';
import { ViewContainerLocation } from '../../../common/views.js';
import { SINGLE_WINDOW_PARTS } from '../../layout/browser/layoutService.js';

export const IPaneCompositePartService = createDecorator<IPaneCompositePartService>('paneCompositePartService');

/**
 * A view container of the bar of a part, in the order of the bar, and whether it is pinned to the bar.
 */
export interface IPinnedViewContainerState {
	readonly id: string;
	readonly pinned: boolean;
	readonly order?: number;
}

export interface IPaneCompositePartService {

	readonly _serviceBrand: undefined;

	readonly onDidPaneCompositeOpen: Event<{ composite: IPaneComposite; viewContainerLocation: ViewContainerLocation }>;
	readonly onDidPaneCompositeClose: Event<{ composite: IPaneComposite; viewContainerLocation: ViewContainerLocation }>;

	/**
	 * Fires when the pinned view containers of the bar of a part change (see {@link getPinnedViewContainers}), in this or in another window.
	 */
	readonly onDidChangePinnedViewContainers: Event<ViewContainerLocation>;

	getRegistryId(viewContainerLocation: ViewContainerLocation): string;

	getPartId(viewContainerLocation: ViewContainerLocation): SINGLE_WINDOW_PARTS;

	/**
	 * Opens a viewlet with the given identifier and pass keyboard focus to it if specified.
	 */
	openPaneComposite(id: string | undefined, viewContainerLocation: ViewContainerLocation, focus?: boolean): Promise<IPaneComposite | undefined>;

	/**
	 * Returns the current active viewlet if any.
	 */
	getActivePaneComposite(viewContainerLocation: ViewContainerLocation): IPaneComposite | undefined;

	/**
	 * Returns the viewlet by id.
	 */
	getPaneComposite(id: string, viewContainerLocation: ViewContainerLocation): PaneCompositeDescriptor | undefined;

	/**
	 * Returns all enabled viewlets
	 */
	getPaneComposites(viewContainerLocation: ViewContainerLocation): PaneCompositeDescriptor[];

	/**
	 * Returns id of pinned view containers following the visual order.
	 */
	getPinnedPaneCompositeIds(viewContainerLocation: ViewContainerLocation): string[];

	/**
	 * Returns id of visible view containers following the visual order.
	 */
	getVisiblePaneCompositeIds(viewContainerLocation: ViewContainerLocation): string[];

	/**
	 * Returns id of all view containers following visual order.
	 */
	getPaneCompositeIds(viewContainerLocation: ViewContainerLocation): string[];

	/**
	 * Returns the view containers of the bar of a part in their order, with whether they are pinned, also those that are not
	 * registered in this window, such as those of extensions that are not installed.
	 */
	getPinnedViewContainers(viewContainerLocation: ViewContainerLocation): IPinnedViewContainerState[];

	/**
	 * Gives this window its own pinned view containers for the bar of a part, which it keeps for its workspace: the bar then neither
	 * follows nor changes the pinned view containers of the profile, which the windows of the profile share. The bar adds the view
	 * containers registered in the part that they do not have, and stores them, so that they are stored as the bar shows them.
	 * With `undefined`, the bar shares those of the profile again.
	 */
	setWindowPinnedViewContainers(viewContainerLocation: ViewContainerLocation, pinnedViewContainers: readonly IPinnedViewContainerState[] | undefined): void;

	/**
	 * Returns the progress indicator for the side bar.
	 */
	getProgressIndicator(id: string, viewContainerLocation: ViewContainerLocation): IProgressIndicator | undefined;

	/**
	 * Hide the active viewlet.
	 */
	hideActivePaneComposite(viewContainerLocation: ViewContainerLocation): void;

	/**
	 * Return the last active viewlet id.
	 */
	getLastActivePaneCompositeId(viewContainerLocation: ViewContainerLocation): string;
}
