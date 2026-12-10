/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ITelemetryService } from '../../../../../platform/telemetry/common/telemetry.js';
import { CopilotEntryPoint } from './chatStatus.js';

/**
 * What opened Copilot's plan and usage: a click or a tap, Enter or Space on the item, or a command, such as from the Command
 * Palette. In the status bar, the pointer resting on Copilot's item also opens them, which counts as the mouse.
 */
export type CopilotEntryPointTrigger = 'mouse' | 'keyboard' | 'command';

/** An action that someone used from Copilot's plan and usage. */
export type CopilotEntryPointAction =
	| 'openChat'
	| 'openAgentsWindow'
	| 'manageSubscription'
	| 'manageSettings'
	| 'inlineSuggestions'
	| 'upgrade'
	| 'manageBudget'
	| 'signIn'
	| 'setUp'
	| 'enable';

type CopilotEntryPointOpenedEvent = {
	entryPoint: CopilotEntryPoint;
	trigger: CopilotEntryPointTrigger;
	showsCopilot: boolean;
};

type CopilotEntryPointOpenedClassification = {
	entryPoint: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Where Copilot\'s plan and usage opened from: the Copilot item in the status bar (today), the Accounts panel or the Copilot item in the activity bar.' };
	trigger: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether the mouse, the keyboard or a command opened it. In the status bar, the mouse includes the pointer resting on the item.' };
	showsCopilot: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether what opened shows Copilot\'s plan or sign in. The Accounts panel shows only the accounts while AI features are off.' };
	owner: 'eli-w-king';
	comment: 'Tracks how often Copilot\'s plan and usage open from each entry point of the chat.experimental.copilotEntryPoint experiment.';
};

type CopilotEntryPointActionEvent = {
	entryPoint: CopilotEntryPoint;
	action: CopilotEntryPointAction;
};

type CopilotEntryPointActionClassification = {
	entryPoint: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Where Copilot\'s plan and usage were open: the Copilot item in the status bar (today), the Accounts panel or the Copilot item in the activity bar.' };
	action: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The action used, such as openChat, openAgentsWindow, manageSubscription, manageSettings, inlineSuggestions, upgrade, manageBudget or signIn.' };
	owner: 'eli-w-king';
	comment: 'Tracks which actions people use from Copilot\'s plan and usage at each entry point of the chat.experimental.copilotEntryPoint experiment.';
};

export function logCopilotEntryPointOpened(telemetryService: ITelemetryService, entryPoint: CopilotEntryPoint, trigger: CopilotEntryPointTrigger, showsCopilot: boolean): void {
	telemetryService.publicLog2<CopilotEntryPointOpenedEvent, CopilotEntryPointOpenedClassification>('copilotEntryPoint.opened', { entryPoint, trigger, showsCopilot });
}

export function logCopilotEntryPointAction(telemetryService: ITelemetryService, entryPoint: CopilotEntryPoint, action: CopilotEntryPointAction): void {
	telemetryService.publicLog2<CopilotEntryPointActionEvent, CopilotEntryPointActionClassification>('copilotEntryPoint.action', { entryPoint, action });
}
