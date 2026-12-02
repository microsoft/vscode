/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { $ } from '../../../base/browser/dom.js';
import { ISerializableView } from '../../../base/browser/ui/grid/grid.js';
import { Event } from '../../../base/common/event.js';
import { Disposable } from '../../../base/common/lifecycle.js';
import { IInstantiationService } from '../../../platform/instantiation/common/instantiation.js';
import { WORKSPACE_RAIL_WIDTH, WorkspaceRail } from '../../../workbench/contrib/sessions/browser/workspaceRail/workspaceRail.js';

/**
 * The column of the workspace rail: the first column of the content row of the main Agents window, at the left of the
 * sidebar. A fixed-width grid view, not a part. It creates the rail once it first shows, so a window that never shows the
 * rail loads none of what the rail reads.
 */
export class WorkspaceRailColumn extends Disposable implements ISerializableView {

	static readonly ID = 'workbench.parts.workspaceRailColumn';

	readonly element = $('.workspace-rail-column');

	readonly minimumWidth = WORKSPACE_RAIL_WIDTH;
	readonly maximumWidth = WORKSPACE_RAIL_WIDTH;
	readonly minimumHeight = 0;
	readonly maximumHeight = Number.POSITIVE_INFINITY;

	readonly onDidChange = Event.None;

	private rail: WorkspaceRail | undefined;

	constructor(
		@IInstantiationService private readonly instantiationService: IInstantiationService,
	) {
		super();
	}

	/** Creates the rail, unless it was created before. */
	show(): void {
		this.rail ??= this._register(this.instantiationService.createInstance(WorkspaceRail, this.element));
	}

	layout(): void { }

	toJSON(): object {
		return { type: WorkspaceRailColumn.ID };
	}
}
