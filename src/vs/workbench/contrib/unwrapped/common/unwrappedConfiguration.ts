/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { IConfigurationChangeEvent, IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';

export const legacyUnwrappedEnabledSetting = 'workbench.wrapped.enabled';
export const unwrappedEnabledSetting = 'workbench.unwrapped.enabled';
// Honor a preview opt-out even before configuration migration runs.
export const UnwrappedEnabled = ContextKeyExpr.and(
	ContextKeyExpr.has(`config.${unwrappedEnabledSetting}`),
	ContextKeyExpr.regex(`config.${legacyUnwrappedEnabledSetting}`, /^false$/).negate(),
);

export function affectsUnwrappedEnabled(event: IConfigurationChangeEvent): boolean {
	return event.affectsConfiguration(unwrappedEnabledSetting) || event.affectsConfiguration(legacyUnwrappedEnabledSetting);
}

export function isUnwrappedEnabled(configurationService: IConfigurationService): boolean {
	return !!configurationService.getValue<boolean>(unwrappedEnabledSetting) && configurationService.getValue<boolean>(legacyUnwrappedEnabledSetting) !== false;
}

/** Which way VS Code Unwrapped celebrates the year. Experimental: each one is an exploration. */
export const unwrappedExperienceSetting = 'workbench.unwrapped.experience';

/** The celebrations, in the order the switcher lists them. */
export const unwrappedCelebrationIds = ['fireworks', 'skyline', 'mixtape', 'arcade', 'crowd'] as const;
export type UnwrappedCelebrationId = typeof unwrappedCelebrationIds[number];
export type UnwrappedExperienceId = UnwrappedCelebrationId | 'story';
export const unwrappedExperienceIds: readonly UnwrappedExperienceId[] = [...unwrappedCelebrationIds, 'story'];
export const defaultUnwrappedExperience: UnwrappedExperienceId = 'fireworks';

export function getUnwrappedExperience(configurationService: IConfigurationService): UnwrappedExperienceId {
	const value = configurationService.getValue<string>(unwrappedExperienceSetting);
	return unwrappedExperienceIds.find(id => id === value) ?? defaultUnwrappedExperience;
}
