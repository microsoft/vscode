/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IConfigurationChangeEvent, IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';

export const unwrappedEnabledSetting = 'workbench.reflections.enabled';
/** Earlier names of {@link unwrappedEnabledSetting}, newest first. */
export const legacyUnwrappedEnabledSettings = ['workbench.unwrapped.enabled', 'workbench.wrapped.enabled'] as const;
// Honor a preview opt-out even before configuration migration runs.
export const UnwrappedEnabled = ContextKeyExpr.and(
	ContextKeyExpr.has(`config.${unwrappedEnabledSetting}`),
	...legacyUnwrappedEnabledSettings.map(setting => ContextKeyExpr.regex(`config.${setting}`, /^false$/).negate()),
);

export function affectsUnwrappedEnabled(event: IConfigurationChangeEvent): boolean {
	return event.affectsConfiguration(unwrappedEnabledSetting) || legacyUnwrappedEnabledSettings.some(setting => event.affectsConfiguration(setting));
}

/** An experiment: Reflections as an immersive experience that fills the editor, with a mirage that opens it from Chat. */
export const unwrappedImmersiveSetting = 'workbench.reflections.immersive';

export function isUnwrappedImmersive(configurationService: IConfigurationService): boolean {
	return !!configurationService.getValue<boolean>(unwrappedImmersiveSetting);
}

/** Prototype layouts for the immersive story: where each page's words sit in its picture. */
export const unwrappedLayoutSetting = 'workbench.reflections.layout';
export type UnwrappedLayout = 'today' | 'waterline' | 'postcard' | 'composed';
export const unwrappedLayouts: readonly UnwrappedLayout[] = ['today', 'waterline', 'postcard', 'composed'];

export function unwrappedLayout(configurationService: IConfigurationService): UnwrappedLayout {
	const value = configurationService.getValue<string>(unwrappedLayoutSetting);
	return unwrappedLayouts.find(layout => layout === value) ?? 'composed';
}

export function isUnwrappedEnabled(configurationService: IConfigurationService): boolean {
	return !!configurationService.getValue<boolean>(unwrappedEnabledSetting) && legacyUnwrappedEnabledSettings.every(setting => configurationService.getValue<boolean>(setting) !== false);
}
