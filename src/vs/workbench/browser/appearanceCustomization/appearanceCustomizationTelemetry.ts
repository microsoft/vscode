/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ITelemetryService } from '../../../platform/telemetry/common/telemetry.js';
import { IAppearanceCustomizationSummary } from './appearanceCustomizationModel.js';

type AppearanceCustomizationSurface = 'agentsGroup' | 'agentsSection' | 'editorGroup' | 'editorSection' | 'terminalPanel' | 'terminalEditor';
type AppearanceCustomizationEntryPoint = 'pointerContext' | 'keyboardContext' | 'command';
type AppearanceCustomizationCloseEvent = {
	surface: AppearanceCustomizationSurface;
	entryPoint: AppearanceCustomizationEntryPoint;
	layout: IAppearanceCustomizationSummary['layout'];
	durationMs: number;
};
type AppearanceCustomizationCloseClassification = {
	owner: 'chryw';
	comment: 'Measures appearance customization usage without collecting appearance values.';
	surface: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'The kind of target and window being customized.' };
	entryPoint: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether customization was opened through a pointer menu, keyboard menu, or command.' };
	layout: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Whether customization used the combined Appearance flyout or separate Change Color and Change Icon flyouts.' };
	durationMs: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Elapsed milliseconds from opening to closing customization.' };
};
type AppearanceCustomizationAppliedEvent = AppearanceCustomizationCloseEvent & {
	changedParts: string;
	iconKind: IAppearanceCustomizationSummary['iconKind'];
	colorKind: IAppearanceCustomizationSummary['colorKind'];
	interactionCount: number;
	usedIconFilter: boolean;
	usedCustomColor: boolean;
	isNewGroup: boolean;
};
type AppearanceCustomizationAppliedClassification = AppearanceCustomizationCloseClassification & {
	changedParts: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Changed controls in name, icon, color order, joined by plus signs.' };
	iconKind: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Final icon category, not the icon value.' };
	colorKind: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; comment: 'Final color category, not the color value.' };
	interactionCount: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Gesture-budget count for this customization opening.' };
	usedIconFilter: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the icon search filter was used, without its text.' };
	usedCustomColor: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the custom color control was used, without its value.' };
	isNewGroup: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether the target is known to be a just-created group.' };
};
type AppearanceCustomizationDismissedEvent = AppearanceCustomizationCloseEvent & {
	hadChanges: boolean;
};
type AppearanceCustomizationDismissedClassification = AppearanceCustomizationCloseClassification & {
	hadChanges: { classification: 'SystemMetaData'; purpose: 'FeatureInsight'; isMeasurement: true; comment: 'Whether final values differ from the values on entry.' };
};

export function logAppearanceCustomizationClosed(telemetryService: ITelemetryService, surface: AppearanceCustomizationSurface, entryPoint: AppearanceCustomizationEntryPoint, summary: IAppearanceCustomizationSummary): void {
	const common: AppearanceCustomizationCloseEvent = { surface, entryPoint, layout: summary.layout, durationMs: summary.durationMs };
	if (summary.hadChanges) {
		telemetryService.publicLog2<AppearanceCustomizationAppliedEvent, AppearanceCustomizationAppliedClassification>('appearanceCustomizationApplied', {
			...common,
			changedParts: ['name', 'icon', 'color'].filter(part => summary.changedParts.some(changed => changed === part)).join('+'),
			iconKind: summary.iconKind,
			colorKind: summary.colorKind,
			interactionCount: summary.interactionCount,
			usedIconFilter: summary.usedIconFilter,
			usedCustomColor: summary.usedCustomColor,
			isNewGroup: false,
		});
	}
	telemetryService.publicLog2<AppearanceCustomizationDismissedEvent, AppearanceCustomizationDismissedClassification>('appearanceCustomizationDismissed', {
		...common,
		hadChanges: summary.hadChanges,
	});
}
