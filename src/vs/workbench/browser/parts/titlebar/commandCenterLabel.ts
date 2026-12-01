/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IHoverDelegate } from '../../../../base/browser/ui/hover/hoverDelegate.js';
import { renderIcon } from '../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize } from '../../../../nls.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { IFolderLocation } from '../../../../platform/workspace/common/folderLocations.js';

/**
 * The Agents window's icon, which the command center of an empty window in Agents mode shows before its label: a
 * codicon, or `'logo'` for the Agents window's logo.
 */
export type CommandCenterAgentsWindowIcon = ThemeIcon | 'logo';

/**
 * Renders the label of the command center into an element. While the folder is at an alternate location this is
 * the name and a group with the location's icon and label, as the Explorer and the status bar show it. In an empty
 * window in Agents mode, which shows the folders of a session like a folder or workspace window does, the Agents
 * window's icon comes first.
 */
export class CommandCenterLabel extends Disposable {

	private readonly hovers = this._register(new DisposableStore());

	constructor(
		private readonly labelElement: HTMLElement,
		private readonly hoverDelegate: IHoverDelegate,
		@IHoverService private readonly hoverService: IHoverService
	) {
		super();
	}

	update(text: string, location: IFolderLocation | undefined, agentsWindowIcon?: CommandCenterAgentsWindowIcon): void {
		this.hovers.clear();
		const labelElement = this.labelElement;
		labelElement.classList.toggle('has-folder-location', !!location);
		labelElement.classList.toggle('has-agents-window-icon', !!agentsWindowIcon);
		labelElement.removeAttribute('aria-label');
		if (!location && !agentsWindowIcon) {
			labelElement.textContent = text;
			return;
		}

		const children: HTMLElement[] = [];
		let windowKind: string | undefined;
		if (agentsWindowIcon) {
			windowKind = localize('label.emptyWindowInAgentsMode', "Empty Window");
			const icon = agentsWindowIcon === 'logo' ? document.createElement('span') : renderIcon(agentsWindowIcon);
			icon.classList.add('agents-window-icon');
			icon.classList.toggle('agents-window-logo', agentsWindowIcon === 'logo');
			icon.ariaHidden = 'true';
			this.hovers.add(this.hoverService.setupManagedHover(this.hoverDelegate, icon, windowKind));
			children.push(icon);
		}

		const name = document.createElement('span');
		name.classList.add('command-center-label-name');
		name.textContent = text;
		children.push(name);

		let ariaLabel = text;
		if (location) {
			name.classList.add('folder-location-name');
			const separator = document.createElement('span');
			separator.classList.add('folder-location-separator');
			separator.ariaHidden = 'true';
			separator.textContent = '·';
			const locationGroup = document.createElement('span');
			locationGroup.classList.add('folder-location-group');
			const tooltip = location.description
				? localize('label.folderLocationTooltipWithDescription', "{0} (alternate location of '{1}')\n{2}", location.label, text, location.description)
				: localize('label.folderLocationTooltip', "{0} (alternate location of '{1}')", location.label, text);
			this.hovers.add(this.hoverService.setupManagedHover(this.hoverDelegate, locationGroup, tooltip));
			const icon = renderIcon(location.icon);
			icon.classList.add('folder-location-icon');
			icon.ariaHidden = 'true';
			const locationLabel = document.createElement('span');
			locationLabel.classList.add('folder-location-label');
			locationLabel.textContent = location.label;
			locationGroup.append(icon, locationLabel);
			children.push(separator, locationGroup);
			ariaLabel = localize('label.withFolderLocation', "{0}, Folder Location, {1}", text, location.label);
		}

		labelElement.setAttribute('aria-label', windowKind ? localize('label.withWindowKind', "{0}, {1}", windowKind, ariaLabel) : ariaLabel);
		labelElement.replaceChildren(...children);
	}
}
