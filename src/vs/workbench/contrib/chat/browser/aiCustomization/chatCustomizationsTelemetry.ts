/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IDisposable } from '../../../../../base/common/lifecycle.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { IAICustomizationWorkspaceService } from '../../common/aiCustomizationWorkspaceService.js';
import { ChatConfiguration } from '../../common/constants.js';
import { ChatCustomizationsLocation } from '../../common/customizationsLocation.js';

type CustomizationsInputVisibility = 'shown' | 'hidden' | 'unknown';
type CustomizationsInteraction = 'buttonClicked' | 'hoverShown' | 'hoverInteracted';
export type CustomizationsHoverTarget = 'plugins' | 'mcpServers' | 'skills' | 'instructions' | 'hooks' | 'migrations' | 'mcpAuthentication' | 'browseAdditional' | 'locationSetting';

type CustomizationsInteractionEvent = {
	action: CustomizationsInteraction;
	location: ChatCustomizationsLocation;
	configuredInputVisibility: CustomizationsInputVisibility;
	windowKind: 'agents' | 'editor';
	target: CustomizationsHoverTarget | 'none';
};

type CustomizationsInteractionClassification = {
	owner: 'aeschli';
	comment: 'Tracks Customizations entry-point activations, visible hovers, and hover link activations without collecting link arguments or customization content.';
	action: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the entry point was activated, its hover shown, or a hover link activated.' };
	location: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The code-defined placement of the invoking entry point.' };
	configuredInputVisibility: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the Customizations button is configured to be shown or hidden in the chat input, or unknown for an invalid setting.' };
	windowKind: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the entry point belongs to the Agents window or editor window.' };
	target: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The code-defined hover action category, or none for button activation and hover display.' };
};

type CustomizationsInputVisibilityChangedEvent = {
	previousInputVisibility: CustomizationsInputVisibility;
	inputVisibility: CustomizationsInputVisibility;
	windowKind: 'agents' | 'editor';
};

type CustomizationsInputVisibilityChangedClassification = {
	owner: 'aeschli';
	comment: 'Tracks changes to Customizations chat input visibility in user or application configuration, excluding default changes.';
	previousInputVisibility: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The previous bounded value of the Customizations chat input visibility setting.' };
	inputVisibility: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The new bounded value of the Customizations chat input visibility setting.' };
	windowKind: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the change was observed in the Agents window or editor window.' };
};

export class ChatCustomizationsTelemetry {
	constructor(
		@IConfigurationService private readonly configurationService: IConfigurationService,
		@ITelemetryService private readonly telemetryService: ITelemetryService,
		@IAICustomizationWorkspaceService private readonly workspaceService: IAICustomizationWorkspaceService,
	) { }

	logInteraction(action: CustomizationsInteraction, location: ChatCustomizationsLocation, target: CustomizationsHoverTarget | 'none' = 'none'): void {
		this.telemetryService.publicLog2<CustomizationsInteractionEvent, CustomizationsInteractionClassification>('chatCustomizationEntryPoint.interaction', {
			action,
			location,
			configuredInputVisibility: this.getConfiguredInputVisibility(),
			windowKind: this.workspaceService.isSessionsWindow ? 'agents' : 'editor',
			target,
		});
	}

	observeInputVisibilityChanges(): IDisposable {
		let previousInputVisibility = this.getConfiguredInputVisibility();
		return this.configurationService.onDidChangeConfiguration(event => {
			if (!event.affectsConfiguration(ChatConfiguration.ChatCustomizationsShowInChatInput)) {
				return;
			}
			const inputVisibility = this.getConfiguredInputVisibility();
			const previous = previousInputVisibility;
			previousInputVisibility = inputVisibility;
			if (previous === inputVisibility || ![
				ConfigurationTarget.APPLICATION, ConfigurationTarget.USER, ConfigurationTarget.USER_LOCAL, ConfigurationTarget.USER_REMOTE,
			].includes(event.source)) {
				return;
			}
			this.telemetryService.publicLog2<CustomizationsInputVisibilityChangedEvent, CustomizationsInputVisibilityChangedClassification>('chatCustomizationEntryPoint.inputVisibilityChanged', {
				previousInputVisibility: previous,
				inputVisibility,
				windowKind: this.workspaceService.isSessionsWindow ? 'agents' : 'editor',
			});
		});
	}

	private getConfiguredInputVisibility(): CustomizationsInputVisibility {
		switch (this.configurationService.getValue<boolean>(ChatConfiguration.ChatCustomizationsShowInChatInput)) {
			case true:
				return 'shown';
			case false:
				return 'hidden';
			default:
				return 'unknown';
		}
	}
}
