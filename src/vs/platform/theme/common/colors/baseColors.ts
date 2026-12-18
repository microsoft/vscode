/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as nls from '../../../../nls.js';

// Import the effects we need
import { registerColor, transparent } from '../colorUtils.js';
import { compatibilityColor, primitive } from './primitiveColors.js';


export const foreground = registerColor('foreground',
	{ dark: primitive('base.neutral.850', 'dark'), light: compatibilityColor('616161'), hcDark: primitive('base.white', 'hcDark'), hcLight: primitive('base.neutral.700', 'hcLight') },
	nls.localize('foreground', "Overall foreground color. This color is only used if not overridden by a component."));

export const strongForeground = registerColor('strongForeground',
	{ dark: primitive('base.white', 'dark'), light: primitive('base.black', 'light'), hcDark: primitive('base.white', 'hcDark'), hcLight: primitive('base.black', 'hcLight') },
	nls.localize('strongForeground', "Highest-contrast foreground color, intended for text or icons that need maximum legibility across various backgrounds. This color is only used if not overridden by a component."));

export const disabledForeground = registerColor('disabledForeground',
	{ dark: primitive('base.neutral.850', 'dark', '80'), light: compatibilityColor('616161', '80'), hcDark: compatibilityColor('A5A5A5'), hcLight: primitive('base.neutral.350', 'hcLight') },
	nls.localize('disabledForeground', "Overall foreground for disabled elements. This color is only used if not overridden by a component."));

export const errorForeground = registerColor('errorForeground',
	{ dark: '#F48771', light: '#A1260D', hcDark: compatibilityColor('F48771'), hcLight: compatibilityColor('B5200D') },
	nls.localize('errorForeground', "Overall foreground color for error messages. This color is only used if not overridden by a component."));

export const descriptionForeground = registerColor('descriptionForeground',
	{ light: compatibilityColor('717171'), dark: transparent(foreground, 0.7), hcDark: transparent(foreground, 0.7), hcLight: transparent(foreground, 0.7) },
	nls.localize('descriptionForeground', "Foreground color for description text providing additional information, for example for a label."));

export const iconForeground = registerColor('icon.foreground',
	{ dark: compatibilityColor('C5C5C5'), light: compatibilityColor('424242'), hcDark: primitive('base.white', 'hcDark'), hcLight: primitive('base.neutral.700', 'hcLight') },
	nls.localize('iconForeground', "The default color for icons in the workbench."));

export const focusBorder = registerColor('focusBorder',
	{ dark: '#007FD4', light: '#0090F1', hcDark: compatibilityColor('F38518'), hcLight: compatibilityColor('006BBD') },
	nls.localize('focusBorder', "Overall border color for focused elements. This color is only used if not overridden by a component."));

export const contrastBorder = registerColor('contrastBorder',
	{ light: null, dark: null, hcDark: compatibilityColor('6FC3DF'), hcLight: compatibilityColor('0F4A85') },
	nls.localize('contrastBorder', "An extra border around elements to separate them from others for greater contrast."));

export const activeContrastBorder = registerColor('contrastActiveBorder',
	{ light: null, dark: null, hcDark: focusBorder, hcLight: focusBorder },
	nls.localize('activeContrastBorder', "An extra border around active elements to separate them from others for greater contrast."));

export const selectionBackground = registerColor('selection.background',
	null,
	nls.localize('selectionBackground', "The background color of text selections in the workbench (e.g. for input fields or text areas). Note that this does not apply to selections within the editor."));


// ------ text link

export const textLinkForeground = registerColor('textLink.foreground',
	{ light: '#006AB1', dark: compatibilityColor('3794FF'), hcDark: compatibilityColor('21A6FF'), hcLight: compatibilityColor('0F4A85') },
	nls.localize('textLinkForeground', "Foreground color for links in text."));

export const textLinkActiveForeground = registerColor('textLink.activeForeground',
	{ light: '#006AB1', dark: compatibilityColor('3794FF'), hcDark: compatibilityColor('21A6FF'), hcLight: compatibilityColor('0F4A85') },
	nls.localize('textLinkActiveForeground', "Foreground color for links in text when clicked on and on mouse hover."));

export const textSeparatorForeground = registerColor('textSeparator.foreground',
	{ light: primitive('base.black', 'light', '2E'), dark: primitive('base.white', 'dark', '2E'), hcDark: primitive('base.black', 'hcDark'), hcLight: primitive('base.neutral.700', 'hcLight') },
	nls.localize('textSeparatorForeground', "Color for text separators."));


// ------ text preformat

export const textPreformatForeground = registerColor('textPreformat.foreground',
	{ light: '#A31515', dark: '#D7BA7D', hcDark: primitive('base.white', 'hcDark'), hcLight: primitive('base.white', 'hcLight') },
	nls.localize('textPreformatForeground', "Foreground color for preformatted text segments."));

export const textPreformatBackground = registerColor('textPreformat.background',
	{ light: primitive('base.black', 'light', '1A'), dark: primitive('base.white', 'dark', '1A'), hcDark: null, hcLight: compatibilityColor('09345F') },
	nls.localize('textPreformatBackground', "Background color for preformatted text segments."));
export const textPreformatBorder = registerColor('textPreformat.border',
	{ light: null, dark: null, hcDark: contrastBorder, hcLight: null },
	nls.localize('textPreformatBorder', "Border color for preformatted text segments."));

// ------ text block quote

export const textBlockQuoteBackground = registerColor('textBlockQuote.background',
	{ light: compatibilityColor('F2F2F2'), dark: compatibilityColor('222222'), hcDark: null, hcLight: primitive('base.neutral.30', 'hcLight') },
	nls.localize('textBlockQuoteBackground', "Background color for block quotes in text."));

export const textBlockQuoteBorder = registerColor('textBlockQuote.border',
	{ light: compatibilityColor('007ACC', '80'), dark: '#007acc80', hcDark: primitive('base.white', 'hcDark'), hcLight: primitive('base.neutral.700', 'hcLight') },
	nls.localize('textBlockQuoteBorder', "Border color for block quotes in text."));


// ------ text code block

export const textCodeBlockBackground = registerColor('textCodeBlock.background',
	{ light: compatibilityColor('DCDCDC', '66'), dark: '#0a0a0a66', hcDark: primitive('base.black', 'hcDark'), hcLight: primitive('base.neutral.30', 'hcLight') },
	nls.localize('textCodeBlockBackground', "Background color for code blocks in text."));
