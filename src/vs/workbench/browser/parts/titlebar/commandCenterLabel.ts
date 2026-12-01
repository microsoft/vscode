/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IHoverDelegate } from '../../../../base/browser/ui/hover/hoverDelegate.js';
import { renderIcon } from '../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { agentsWindowTitleBarIcon, observeAgentsWindowTitleBarIconExposure } from '../../../../platform/chat/browser/agentsWindowTitleBarIcons.js';
import { AGENTS_WINDOW_TITLE_BAR_ICONS_SETTING } from '../../../../platform/chat/common/chatSettings.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { IFolderLocation } from '../../../../platform/workspace/common/folderLocations.js';

/**
 * Renders the label of the command center into an element. While the folder is at an alternate location this is
 * the name and a group with the location's icon and label, as the Explorer and the status bar show it. In an empty
 * window in Agents mode, which shows the folders of a session like a folder or workspace window does, the Agents
 * window's icon comes first.
 */
export class CommandCenterLabel extends Disposable {

	private readonly hovers = this._register(new DisposableStore());
	private lastUpdate: Parameters<CommandCenterLabel['update']> | undefined;

	constructor(
		private readonly labelElement: HTMLElement,
		private readonly hoverDelegate: IHoverDelegate,
		@IHoverService private readonly hoverService: IHoverService,
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@ITelemetryService private readonly telemetryService: ITelemetryService,
	) {
		super();

		// The Agents window's icon follows the title bar's
		this._register(configurationService.onDidChangeConfiguration(e => {
			if (this.lastUpdate?.[2] && e.affectsConfiguration(AGENTS_WINDOW_TITLE_BAR_ICONS_SETTING)) {
				this.update(...this.lastUpdate);
			}
		}));
	}

	/**
	 * @param isEmptyWindowInAgentsMode whether the window is an empty window in Agents mode, which shows the Agents
	 * window's icon as the title bar shows it, such as on its Open in Agents Window button.
	 */
	update(text: string, location: IFolderLocation | undefined, isEmptyWindowInAgentsMode = false): void {
		this.lastUpdate = [text, location, isEmptyWindowInAgentsMode];
		const agentsWindowIcon = isEmptyWindowInAgentsMode
			? this.configurationService.getValue<boolean>(AGENTS_WINDOW_TITLE_BAR_ICONS_SETTING) === true ? agentsWindowTitleBarIcon : 'logo'
			: undefined;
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
		let windowLabel: string | undefined;
		if (agentsWindowIcon) {
			windowLabel = localize('label.emptyWindowInAgentsMode', "Empty Window, {0}", text);
			const icon = agentsWindowIcon === 'logo' ? document.createElement('span') : renderIcon(agentsWindowIcon);
			icon.classList.add('agents-window-icon');
			icon.classList.toggle('agents-window-logo', agentsWindowIcon === 'logo');
			icon.ariaHidden = 'true';
			this.hovers.add(this.hoverService.setupManagedHover(this.hoverDelegate, icon, windowLabel));
			// The icon shows the experiment's treatment, as the Open in Agents Window button does, which may be hidden
			this.hovers.add(observeAgentsWindowTitleBarIconExposure(icon, this.configurationService, this.telemetryService));
			children.push(icon);
		}

		const name = document.createElement('span');
		name.classList.add('command-center-label-name');
		name.textContent = text;
		children.push(name);

		let ariaLabel = windowLabel ?? text;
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
			ariaLabel = localize('label.withFolderLocation', "{0}, Folder Location, {1}", ariaLabel, location.label);
		}

		labelElement.setAttribute('aria-label', ariaLabel);
		labelElement.replaceChildren(...children);
	}
}
