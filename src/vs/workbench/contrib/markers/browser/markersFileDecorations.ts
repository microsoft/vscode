/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IMarkerService, MarkerSeverity } from '../../../../platform/markers/common/markers.js';
import { IDecorationsService, IDecorationsProvider, IDecorationData } from '../../../services/decorations/common/decorations.js';
import { Disposable, IDisposable, MutableDisposable } from '../../../../base/common/lifecycle.js';
import { ResourceSet } from '../../../../base/common/map.js';
import { URI } from '../../../../base/common/uri.js';
import { Event } from '../../../../base/common/event.js';
import { localize } from '../../../../nls.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { listErrorForeground, listWarningForeground } from '../../../../platform/theme/common/colorRegistry.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IConfigurationRegistry, Extensions as ConfigurationExtensions } from '../../../../platform/configuration/common/configurationRegistry.js';

class MarkersDecorationsProvider implements IDecorationsProvider {

	private static readonly severities = MarkerSeverity.Error | MarkerSeverity.Warning;
	readonly label: string = localize('label', "Problems");
	readonly onDidChange: Event<readonly URI[]>;

	constructor(
		private readonly _markerService: IMarkerService
	) {
		this.onDidChange = _markerService.onMarkerChanged;
	}

	get initialResources(): readonly URI[] {
		const resources = new ResourceSet();
		for (const marker of this._markerService.read({ severities: MarkersDecorationsProvider.severities })) {
			resources.add(marker.resource);
		}
		return [...resources];
	}

	provideDecorations(resource: URI): IDecorationData | undefined {
		const markers = this._markerService.read({ resource, severities: MarkersDecorationsProvider.severities });
		let errors = 0;
		let warnings = 0;
		for (const marker of markers) {
			if (marker.severity === MarkerSeverity.Error) {
				errors++;
			} else if (marker.severity === MarkerSeverity.Warning) {
				warnings++;
			}
		}

		if (!errors && !warnings) {
			return undefined;
		}

		const labels: string[] = [];
		if (errors) {
			labels.push(errors === 1 ? localize('error', "1 error") : localize('errors', "{0} errors", errors));
		}
		if (warnings) {
			labels.push(warnings === 1 ? localize('warning', "1 warning") : localize('warnings', "{0} warnings", warnings));
		}

		return {
			weight: 100 * (errors ? MarkerSeverity.Error : MarkerSeverity.Warning),
			bubble: true,
			ariaLabel: labels.join(', '),
			bubbleAriaLabel: errors ? localize('containsErrors', "contains errors") : localize('containsWarnings', "contains warnings"),
			tooltip: markers.length === 1 ? localize('tooltip.1', "1 problem in this file") : localize('tooltip.N', "{0} problems in this file", markers.length),
			letter: markers.length < 10 ? markers.length.toString() : '9+',
			color: errors ? listErrorForeground : listWarningForeground,
		};
	}
}

export class MarkersFileDecorations extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.markersFileDecorations';

	private readonly _provider = this._register(new MutableDisposable<IDisposable>());

	constructor(
		@IMarkerService private readonly _markerService: IMarkerService,
		@IDecorationsService private readonly _decorationsService: IDecorationsService,
		@IConfigurationService private readonly _configurationService: IConfigurationService
	) {
		super();
		this._register(this._configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration('problems.visibility') || e.affectsConfiguration('problems.decorations.enabled')) {
				this._updateEnablement();
			}
		}));
		this._updateEnablement();
	}

	private _updateEnablement(): void {
		if (!this._configurationService.getValue<boolean>('problems.visibility') || !this._configurationService.getValue<boolean>('problems.decorations.enabled')) {
			this._provider.clear();
		} else if (!this._provider.value) {
			this._provider.value = this._decorationsService.registerDecorationsProvider(new MarkersDecorationsProvider(this._markerService));
		}
	}
}

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	'id': 'problems',
	'order': 101,
	'type': 'object',
	'properties': {
		'problems.decorations.enabled': {
			'markdownDescription': localize('markers.showOnFile', "Show errors and warnings on files and folders and include them in screen reader labels in the Explorer. This setting has no effect when {0} is off.", '`#problems.visibility#`'),
			'type': 'boolean',
			'default': true
		}
	}
});

// register file decorations
registerWorkbenchContribution2(MarkersFileDecorations.ID, MarkersFileDecorations, WorkbenchPhase.AfterRestored);
