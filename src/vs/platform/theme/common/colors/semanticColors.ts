/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { compatibilityColor, primitive, type primitiveColors, type PrimitiveColor } from './primitiveColors.js';

type Mode = keyof typeof primitiveColors[PrimitiveColor];
type StatusRole = 'info' | 'warning' | 'error' | 'success';
type StatusTreatment = 'surface' | 'indicator' | 'text';

// Select for the meaning and the paint role. ANSI slots and code categories select hues instead.
export const statusPalette = {
	'status.info.surface': { light: 'decorative.blue.50', dark: 'decorative.blue.100', hcLight: 'base.white', hcDark: 'base.black' },
	'status.info.indicator': { light: 'decorative.blue.550', dark: 'decorative.blue.600', hcLight: 'decorative.blue.700', hcDark: 'decorative.blue.850' },
	'status.info.text': { light: 'decorative.blue.700', dark: 'decorative.blue.850', hcLight: 'decorative.blue.800', hcDark: 'decorative.blue.900' },
	'status.warning.surface': { light: 'decorative.yellow.50', dark: 'decorative.yellow.100', hcLight: 'base.white', hcDark: 'base.black' },
	'status.warning.indicator': { light: 'decorative.yellow.550', dark: 'decorative.yellow.800', hcLight: 'decorative.yellow.700', hcDark: 'decorative.yellow.850' },
	'status.warning.text': { light: 'decorative.yellow.700', dark: 'decorative.yellow.900', hcLight: 'decorative.yellow.800', hcDark: 'decorative.yellow.900' },
	'status.error.surface': { light: 'decorative.red.50', dark: 'decorative.red.50', hcLight: 'base.white', hcDark: 'base.black' },
	'status.error.indicator': { light: 'decorative.red.550', dark: 'decorative.red.600', hcLight: 'decorative.red.700', hcDark: 'decorative.red.750' },
	'status.error.text': { light: 'decorative.red.800', dark: 'decorative.red.800', hcLight: 'decorative.red.800', hcDark: 'decorative.red.850' },
	'status.success.surface': { light: 'decorative.green.50', dark: 'decorative.green.100', hcLight: 'base.white', hcDark: 'base.black' },
	'status.success.indicator': { light: 'decorative.green.550', dark: 'decorative.green.700', hcLight: 'decorative.green.700', hcDark: 'decorative.green.800' },
	'status.success.text': { light: 'decorative.green.700', dark: 'decorative.green.800', hcLight: 'decorative.green.800', hcDark: 'decorative.green.850' },
} as const satisfies Record<`status.${StatusRole}.${StatusTreatment}`, Record<Mode, PrimitiveColor>>;

// Keep existing registered validation colors exact. The registry still owns the
// HC border reference, so a customization of contrastBorder continues to apply.
const validationSurface = {
	hcLight: primitive('base.white', 'hcLight'),
	hcDark: primitive('base.black', 'hcDark'),
};

export const validationStatusDefaults = {
	info: {
		surface: { ...validationSurface, light: compatibilityColor('D6ECF2'), dark: compatibilityColor('063B49') },
		indicator: compatibilityColor('007ACC'),
	},
	warning: {
		surface: { ...validationSurface, light: compatibilityColor('F6F5D2'), dark: primitive('decorative.yellow.100', 'dark') },
		indicator: compatibilityColor('B89500'),
	},
	error: {
		surface: { ...validationSurface, light: compatibilityColor('F2DEDE'), dark: compatibilityColor('5A1D1D') },
		indicator: compatibilityColor('BE1100'),
	},
} as const;
