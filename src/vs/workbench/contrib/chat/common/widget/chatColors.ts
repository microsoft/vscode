/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Color, RGBA } from '../../../../../base/common/color.js';
import { localize } from '../../../../../nls.js';
import { activeContrastBorder, badgeBackground, badgeForeground, chartsGreen, chartsYellow, contrastBorder, editorBackground, editorSelectionBackground, editorWidgetBackground, errorForeground, focusBorder, foreground, registerColor, transparent } from '../../../../../platform/theme/common/colorRegistry.js';
import { editorFindMatchHighlight } from '../../../../../platform/theme/common/colors/editorColors.js';
import { buttonBackground } from '../../../../../platform/theme/common/colors/inputColors.js';
import { darken, lighten } from '../../../../../platform/theme/common/colorUtils.js';
import { COMMAND_CENTER_BACKGROUND } from '../../../../common/theme.js';
import { compatibilityColor, primitive } from '../../../../../platform/theme/common/colors/primitiveColors.js';

// This color inherits its default value from commandCenter.background but is registered
// separately so that it doesn't get overridden when debugging (the debug toolbar overrides
// commandCenter.background). This allows themes to customize it while maintaining
// independence from debug mode changes.
export const agentStatusIndicatorBackground = registerColor(
	'agentStatusIndicator.background',
	COMMAND_CENTER_BACKGROUND,
	localize('agentStatusIndicator.background', 'Background color of the agent status indicator in the titlebar.')
);

export const chatRequestBorder = registerColor(
	'chat.requestBorder',
	{ dark: new Color(new RGBA(255, 255, 255, 0.10)), light: new Color(new RGBA(0, 0, 0, 0.10)), hcDark: contrastBorder, hcLight: contrastBorder, },
	localize('chat.requestBorder', 'The border color of a chat request.')
);

export const chatRequestBackground = registerColor(
	'chat.requestBackground',
	{ dark: transparent(editorBackground, 0.62), light: transparent(editorBackground, 0.62), hcDark: editorWidgetBackground, hcLight: null },
	localize('chat.requestBackground', 'The background color of a chat request.')
);

export const chatStatusBackground = registerColor(
	'chat.statusBackground',
	{ dark: transparent(foreground, 0.08), light: transparent(foreground, 0.08), hcDark: primitive('base.black', 'hcDark'), hcLight: primitive('base.white', 'hcLight') },
	localize('chat.statusBackground', 'The background color of status elements in chat.')
);

export const chatSessionInProgressBorder = registerColor(
	'chat.sessionStateIndicator.inProgressBorder',
	{ dark: chartsYellow, light: chartsYellow, hcDark: activeContrastBorder, hcLight: activeContrastBorder },
	localize('chat.sessionStateIndicator.inProgressBorder', "Border color of a Chat Editor with a request in progress.")
);

export const chatSessionUnvisitedBorder = registerColor(
	'chat.sessionStateIndicator.unvisitedBorder',
	{ dark: chartsGreen, light: chartsGreen, hcDark: activeContrastBorder, hcLight: activeContrastBorder },
	localize('chat.sessionStateIndicator.unvisitedBorder', "Border color of a Chat Editor with an unvisited completion.")
);

export const chatSessionNeedsInputBorder = registerColor(
	'chat.sessionStateIndicator.needsInputBorder',
	{ dark: errorForeground, light: errorForeground, hcDark: activeContrastBorder, hcLight: activeContrastBorder },
	localize('chat.sessionStateIndicator.needsInputBorder', "Border color of a Chat Editor that needs attention.")
);

export const chatSlashCommandBackground = registerColor(
	'chat.slashCommandBackground',
	{ dark: compatibilityColor('264778', '66'), light: '#adceff7a', hcDark: primitive('base.white', 'hcDark'), hcLight: badgeBackground },
	localize('chat.slashCommandBackground', 'The background color of a chat slash command.')
);

export const chatSlashCommandForeground = registerColor(
	'chat.slashCommandForeground',
	{ dark: '#85b6ff', light: compatibilityColor('26569E'), hcDark: primitive('base.black', 'hcDark'), hcLight: badgeForeground },
	localize('chat.slashCommandForeground', 'The foreground color of a chat slash command.')
);

export const chatAvatarBackground = registerColor(
	'chat.avatarBackground',
	{ dark: compatibilityColor('1F1F1F'), light: compatibilityColor('F2F2F2'), hcDark: primitive('base.black', 'hcDark'), hcLight: primitive('base.white', 'hcLight'), },
	localize('chat.avatarBackground', 'The background color of a chat avatar.')
);

export const chatAvatarForeground = registerColor(
	'chat.avatarForeground',
	foreground,
	localize('chat.avatarForeground', 'The foreground color of a chat avatar.')
);

export const chatEditedFileForeground = registerColor(
	'chat.editedFileForeground',
	{
		light: compatibilityColor('895503'),
		dark: '#E2C08D',
		hcDark: compatibilityColor('E2C08D'),
		hcLight: compatibilityColor('895503')
	},
	localize('chat.editedFileForeground', 'The foreground color of a chat edited file in the edited file list.')
);

export const chatRequestCodeBorder = registerColor('chat.requestCodeBorder', { dark: '#004972B8', light: '#0e639c40', hcDark: null, hcLight: null }, localize('chat.requestCodeBorder', 'Border color of code blocks within the chat request bubble.'), true);

export const chatRequestBubbleBackground = registerColor('chat.requestBubbleBackground', { light: transparent(editorSelectionBackground, 0.3), dark: transparent(editorSelectionBackground, 0.3), hcDark: null, hcLight: null }, localize('chat.requestBubbleBackground', "Background color of the chat request bubble."), true);

export const chatRequestBubbleHoverBackground = registerColor('chat.requestBubbleHoverBackground', { dark: transparent(editorSelectionBackground, 0.6), light: transparent(editorSelectionBackground, 0.6), hcDark: null, hcLight: null }, localize('chat.requestBubbleHoverBackground', 'Background color of the chat request bubble on hover.'), true);

export const chatCheckpointSeparator = registerColor('chat.checkpointSeparator',
	{ dark: compatibilityColor('585858'), light: '#a9a9a9', hcDark: primitive('base.neutral.600', 'hcDark'), hcLight: primitive('base.neutral.200', 'hcLight') },
	localize('chatCheckpointSeparator', "Chat checkpoint separator color."));

export const chatLinesAddedForeground = registerColor(
	'chat.linesAddedForeground',
	{ dark: compatibilityColor('54B054'), light: '#107C10', hcDark: compatibilityColor('54B054'), hcLight: compatibilityColor('107C10') },
	localize('chat.linesAddedForeground', 'Foreground color of lines added in chat code block pill.'), true);

export const chatLinesRemovedForeground = registerColor(
	'chat.linesRemovedForeground',
	{ dark: compatibilityColor('FC6A6A'), light: '#BC2F32', hcDark: compatibilityColor('F48771'), hcLight: compatibilityColor('B5200D') },
	localize('chat.linesRemovedForeground', 'Foreground color of lines removed in chat code block pill.'), true);

export const chatFindMatchHighlightBackground = registerColor(
	'chat.findMatchHighlightBackground',
	{ dark: editorFindMatchHighlight, light: editorFindMatchHighlight, hcDark: compatibilityColor('EA5C00', '55'), hcLight: compatibilityColor('EA5C00', '55') },
	localize('chat.findMatchHighlightBackground', 'Background color of the other search matches in a chat transcript. The color must not be opaque so as not to hide underlying content.'), true);

export const chatFindMatchBackground = registerColor(
	'chat.findMatchBackground',
	{ dark: transparent(chatFindMatchHighlightBackground, 2), light: transparent(chatFindMatchHighlightBackground, 2), hcDark: compatibilityColor('EA5C00', 'AA'), hcLight: compatibilityColor('EA5C00', 'AA') },
	localize('chat.findMatchBackground', 'Background color of the current search match in a chat transcript.'), true);

export const chatThinkingShimmer = registerColor(
	'chat.thinkingShimmer',
	{ dark: primitive('base.white', 'dark'), light: primitive('base.black', 'light'), hcDark: primitive('base.white', 'hcDark'), hcLight: primitive('base.black', 'hcLight') },
	localize('chat.thinkingShimmer', 'Shimmer highlight for thinking/working labels.'));

export const chatWorkingProgressStableIconForeground = registerColor(
	'chat.workingProgressStableIconForeground',
	{ dark: '#007ACC', light: '#007ACC', hcDark: activeContrastBorder, hcLight: activeContrastBorder },
	localize('chat.workingProgressStableIconForeground', 'Foreground color of the Stable VS Code icon in the chat working progress indicator.'));

export const chatWorkingProgressInsidersIconForeground = registerColor(
	'chat.workingProgressInsidersIconForeground',
	{ dark: '#24BFA5', light: '#24BFA5', hcDark: activeContrastBorder, hcLight: activeContrastBorder },
	localize('chat.workingProgressInsidersIconForeground', 'Foreground color of the Insiders VS Code icon in the chat working progress indicator.'));

export const chatInputWorkingBorderColor1 = registerColor(
	'chat.inputWorkingBorderColor1',
	{ dark: buttonBackground, light: buttonBackground, hcDark: primitive('base.white', 'hcDark'), hcLight: primitive('base.black', 'hcLight') },
	localize('chat.inputWorkingBorderColor1', 'Accent color of the animated chat input border shown while a request is in flight.'));

export const chatInputWorkingBorderColor2 = registerColor(
	'chat.inputWorkingBorderColor2',
	{ dark: darken(buttonBackground, 0.5), light: darken(buttonBackground, 0.3), hcDark: primitive('base.neutral.550', 'hcDark'), hcLight: primitive('base.neutral.550', 'hcLight') },
	localize('chat.inputWorkingBorderColor2', 'Unused secondary chat input accent color.'), false,
	localize('chat.inputWorkingBorderColor2.deprecated', "This color is no longer used. Use 'chat.inputWorkingBorderColor1' to customize the animated chat input border."));

export const chatInputWorkingBorderColor3 = registerColor(
	'chat.inputWorkingBorderColor3',
	{ dark: lighten(buttonBackground, 0.5), light: lighten(buttonBackground, 0.3), hcDark: primitive('base.black', 'hcDark'), hcLight: primitive('base.black', 'hcLight') },
	localize('chat.inputWorkingBorderColor3', 'Unused tertiary chat input accent color.'), false,
	localize('chat.inputWorkingBorderColor3.deprecated', "This color is no longer used. Use 'chat.inputWorkingBorderColor1' to customize the animated chat input border."));

// --- Voice Mode ambient glow -------------------------------------------------
// All connected voice states share the listening accent.

export const chatVoiceGlowBaseColor = registerColor(
	'chat.voiceGlowBaseColor',
	focusBorder,
	localize('chat.voiceGlowBaseColor', 'Base accent for the connected Voice Mode ambient glow.'), true);

export const chatVoiceListeningGlow = registerColor(
	'chat.voiceListeningGlow',
	{ dark: null, light: null, hcDark: null, hcLight: null },
	localize('chat.voiceListeningGlow', 'Accent color of the Voice Mode glow while connected, including listening and speaking. Derived from {0} when unset.', 'chat.voiceGlowBaseColor'), true);

export const chatVoiceSpeakingGlow = registerColor(
	'chat.voiceSpeakingGlow',
	{ dark: null, light: null, hcDark: null, hcLight: null },
	localize('chat.voiceSpeakingGlow.unused', 'Unused speaking accent color.'), true,
	localize('chat.voiceSpeakingGlow.deprecated', "This color is no longer used. Use 'chat.voiceListeningGlow' to customize the connected Voice Mode glow."));

// Dictation shares Voice Mode's listening accent, so an open microphone reads the
// same whichever feature opened it.
export const chatDictationActiveMicGlow = registerColor(
	'chat.dictationActiveMicGlow',
	chatVoiceGlowBaseColor,
	localize('chat.dictationActiveMicGlow', 'Accent color of the glow shown on the microphone while dictation is listening.'));
