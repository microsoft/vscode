/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Shared agent color tokens for both workbenches and component fixtures.

import { localize } from '../../nls.js';
import { Color } from '../../base/common/color.js';
import { darken, lighten, registerColor, transparent } from '../../platform/theme/common/colorUtils.js';
import { contrastBorder, focusBorder } from '../../platform/theme/common/colorRegistry.js';
import { editorWidgetBackground, editorWidgetBorder, editorBackground, editorWarningForeground, toolbarHoverBackground } from '../../platform/theme/common/colors/editorColors.js';
import { foreground } from '../../platform/theme/common/colors/baseColors.js';
import { buttonBackground, buttonSecondaryBorder, inputBackground, inputBorder, inputForeground, inputPlaceholderForeground } from '../../platform/theme/common/colors/inputColors.js';
import { listWarningForeground } from '../../platform/theme/common/colors/listColors.js';
import { ACTIVITY_BAR_BADGE_BACKGROUND, ACTIVITY_BAR_BADGE_FOREGROUND, SIDE_BAR_BACKGROUND, SIDE_BAR_FOREGROUND } from './theme.js';
import { compatibilityColor, primitive } from '../../platform/theme/common/colors/primitiveColors.js';

export const agentSessionNeedsInputForeground = registerColor(
	'agentSessionNeedsInput.foreground',
	{ dark: listWarningForeground, light: '#B36B00', hcDark: editorWarningForeground, hcLight: compatibilityColor('806600') },
	localize('agentSessionNeedsInput.foreground', 'Foreground color of agent session indicators that need input, including row markers in high contrast themes.')
);

// ============================================================================
// Shell background (used by the gradient system)
// ============================================================================

export const agentsBackground = registerColor(
	'agents.background',
	{ dark: editorBackground, light: SIDE_BAR_BACKGROUND, hcDark: editorBackground, hcLight: editorBackground },
	localize('agents.background', 'Background color of the agent sessions window shell and gradient base.')
);

// ============================================================================
// Panels (chat panel, auxiliary bar, terminal panel)
// ============================================================================

export const agentsPanelBackground = registerColor(
	'agentsPanel.background',
	{ dark: SIDE_BAR_BACKGROUND, light: editorBackground, hcDark: SIDE_BAR_BACKGROUND, hcLight: SIDE_BAR_BACKGROUND },
	localize('agentsPanel.background', 'Background color of the card panels (chat, files, terminal) in the agent sessions window.')
);

export const agentsDetailBackground = registerColor(
	'agentsDetail.background', editorBackground,
	localize('agentsDetail.background', 'Background color of the docked details pane in the agent sessions window.')
);

export const agentsPanelForeground = registerColor(
	'agentsPanel.foreground', SIDE_BAR_FOREGROUND,
	localize('agentsPanel.foreground', 'Foreground color of the card panels (chat, files, terminal) in the agent sessions window.')
);

export const agentsPanelBorder = registerColor(
	'agentsPanel.border',
	{ dark: transparent(foreground, 0.15), light: transparent(foreground, 0.15), hcDark: contrastBorder, hcLight: contrastBorder },
	localize('agentsPanel.border', 'Border color of the card panels (chat, files, terminal) in the agent sessions window.')
);

export const agentsCardBorder = registerColor(
	'agentsCard.border', agentsPanelBorder,
	localize('agentsCard.border', 'Border color of the floating content card (sessions grid and custom view grid) in the agent sessions window.')
);

export const agentsBottomPanelBorder = registerColor(
	'agentsBottomPanel.border', agentsPanelBorder,
	localize('agentsBottomPanel.border', 'Border color of the bottom panel in the agent sessions window.')
);

export const agentsActivityBarBackground = registerColor(
	'agentsActivityBar.background', Color.transparent,
	localize('agentsActivityBar.background', 'Background color of the docked Session Activity Bar in the Agents window.')
);

export const agentsActivityBarBorder = registerColor(
	'agentsActivityBar.border', Color.transparent,
	localize('agentsActivityBar.border', 'Border color of the docked Session Activity Bar in the Agents window.')
);

// ============================================================================
// Gradient background tint
// ============================================================================

export const agentsGradientTintColor = registerColor(
	'agentsGradient.tintColor', buttonBackground,
	localize('agentsGradient.tintColor', 'Tint color used in the background gradient of the agent sessions window shell.')
);

// ============================================================================
// Agent feedback editor widgets
// ============================================================================

export const agentFeedbackEditorWidgetBackground = registerColor(
	'agentFeedbackEditorWidget.background',
	{ dark: lighten(editorWidgetBackground, 0.08), light: darken(editorWidgetBackground, 0.04), hcDark: primitive('base.black', 'hcDark'), hcLight: primitive('base.white', 'hcLight') },
	localize('agentFeedbackEditorWidget.background', 'Background color of the agent feedback widget shown in the editor.')
);

export const agentFeedbackEditorWidgetBorder = registerColor(
	'agentFeedbackEditorWidget.border',
	{ dark: transparent(foreground, 0.35), light: transparent(foreground, 0.35), hcDark: contrastBorder, hcLight: contrastBorder },
	localize('agentFeedbackEditorWidget.border', 'Border color of the agent feedback widget shown in the editor.')
);

export const agentFeedbackInputWidgetBorder = registerColor(
	'agentFeedbackInputWidget.border',
	{ dark: editorWidgetBorder, light: editorWidgetBorder, hcDark: contrastBorder, hcLight: contrastBorder },
	localize('agentFeedbackInputWidget.border', 'Border color of the agent feedback input widget shown in the editor.')
);

// ============================================================================
// Update button
// ============================================================================

export const agentsUpdateButtonDownloadingBackground = registerColor(
	'agentsUpdateButton.downloadingBackground', transparent(buttonBackground, 0.4),
	localize('agentsUpdateButton.downloadingBackground', 'Background color of the update button to show download progress in the agent sessions window.')
);

export const agentsUpdateButtonDownloadedBackground = registerColor(
	'agentsUpdateButton.downloadedBackground', transparent(buttonBackground, 0.7),
	localize('agentsUpdateButton.downloadedBackground', 'Background color of the update button when download is complete in the agent sessions window.')
);

// ============================================================================
// Chat input
// ============================================================================

export const agentsChatInputBackground = registerColor(
	'agentsChatInput.background', inputBackground,
	localize('agentsChatInput.background', 'Background color of the chat input field in the agent sessions window.')
);

export const agentsChatInputForeground = registerColor(
	'agentsChatInput.foreground', inputForeground,
	localize('agentsChatInput.foreground', 'Foreground color of the chat input field in the agent sessions window.')
);

export const agentsChatInputBorder = registerColor(
	'agentsChatInput.border', inputBorder,
	localize('agentsChatInput.border', 'Border color of the chat input field in the agent sessions window.')
);

export const agentsChatInputFocusBorder = registerColor(
	'agentsChatInput.focusBorder', focusBorder,
	localize('agentsChatInput.focusBorder', 'Border color of the chat input field when focused in the agent sessions window.')
);

export const agentsChatInputPlaceholderForeground = registerColor(
	'agentsChatInput.placeholderForeground', inputPlaceholderForeground,
	localize('agentsChatInput.placeholderForeground', 'Placeholder text color in the chat input field in the agent sessions window.')
);

// ============================================================================
// New session button
// ============================================================================

export const agentsNewSessionButtonBackground = registerColor(
	'agentsNewSessionButton.background', '#00000000',
	localize('agentsNewSessionButton.background', 'Background color of the New Session button in the agent sessions sidebar.')
);

export const agentsNewSessionButtonForeground = registerColor(
	'agentsNewSessionButton.foreground', SIDE_BAR_FOREGROUND,
	localize('agentsNewSessionButton.foreground', 'Foreground color of the New Session button in the agent sessions sidebar.')
);

export const agentsNewSessionButtonBorder = registerColor(
	'agentsNewSessionButton.border', buttonSecondaryBorder,
	localize('agentsNewSessionButton.border', 'Border color of the New Session button in the agent sessions sidebar.')
);

export const agentsNewSessionButtonHoverBackground = registerColor(
	'agentsNewSessionButton.hoverBackground', toolbarHoverBackground,
	localize('agentsNewSessionButton.hoverBackground', 'Background color of the New Session button when hovered in the agent sessions sidebar.')
);

// ============================================================================
// Badge
// ============================================================================

export const agentsBadgeBackground = registerColor(
	'agentsBadge.background', ACTIVITY_BAR_BADGE_BACKGROUND,
	localize('agentsBadge.background', 'Background color of badges in the agent sessions window.')
);

export const agentsBadgeForeground = registerColor(
	'agentsBadge.foreground', ACTIVITY_BAR_BADGE_FOREGROUND,
	localize('agentsBadge.foreground', 'Foreground color of badges in the agent sessions window.')
);

// ============================================================================
// Unread session indicator
// ============================================================================

export const agentsUnreadBadgeBackground = registerColor(
	'agentsUnreadBadge.background', ACTIVITY_BAR_BADGE_BACKGROUND,
	localize('agentsUnreadBadge.background', 'Background color of the unread sessions count badge on the sidebar toggle.')
);

export const agentsUnreadBadgeForeground = registerColor(
	'agentsUnreadBadge.foreground', ACTIVITY_BAR_BADGE_FOREGROUND,
	localize('agentsUnreadBadge.foreground', 'Foreground color of the unread sessions count badge on the sidebar toggle.')
);

export const activeSessionViewBackground = registerColor(
	'activeSessionView.background', agentsPanelBackground,
	localize('activeSessionView.background', 'Background color of an active session view in the agent sessions window.')
);

export const inactiveSessionViewBackground = registerColor(
	'inactiveSessionView.background', agentsBackground,
	localize('inactiveSessionView.background', 'Background color of an inactive session view in the agent sessions window.')
);

export const activeSessionViewForeground = registerColor(
	'activeSessionView.foreground', agentsPanelForeground,
	localize('activeSessionView.foreground', 'Foreground color of an active session view in the agent sessions window.')
);

export const inactiveSessionViewForeground = registerColor(
	'inactiveSessionView.foreground', agentsPanelForeground,
	localize('inactiveSessionView.foreground', 'Foreground color of an inactive session view in the agent sessions window.')
);

// ============================================================================
// CI failures banner
// ============================================================================

export const agentsCIBannerBorder = registerColor(
	'agentsCIBanner.border',
	{ dark: '#D18616', light: compatibilityColor('B35900'), hcDark: compatibilityColor('FFB86C'), hcLight: compatibilityColor('8F3F00') },
	localize('agentsCIBanner.border', 'Border color of the banner shown above the chat input when a pull request has failing checks. Its background is a tint of this color.')
);

export const agentsCIBannerIconForeground = registerColor(
	'agentsCIBanner.iconForeground', agentsCIBannerBorder,
	localize('agentsCIBanner.iconForeground', 'Icon color of the banner shown above the chat input when a pull request has failing checks.')
);

export const agentsCIBannerButtonBackground = registerColor(
	'agentsCIBanner.buttonBackground',
	{ dark: '#B35900', light: compatibilityColor('B35900'), hcDark: compatibilityColor('FFB86C'), hcLight: compatibilityColor('8F3F00') },
	localize('agentsCIBanner.buttonBackground', 'Background color of the primary action, such as Fix Checks, in the banner shown when a pull request has failing checks.')
);

export const agentsCIBannerButtonForeground = registerColor(
	'agentsCIBanner.buttonForeground',
	{ dark: primitive('base.white', 'dark'), light: primitive('base.white', 'light'), hcDark: primitive('base.black', 'hcDark'), hcLight: primitive('base.white', 'hcLight') },
	localize('agentsCIBanner.buttonForeground', 'Foreground color of the primary action, such as Fix Checks, in the banner shown when a pull request has failing checks.')
);

export const agentsCIBannerButtonHoverBackground = registerColor(
	'agentsCIBanner.buttonHoverBackground',
	{ dark: '#9E4A00', light: compatibilityColor('9E4A00'), hcDark: compatibilityColor('F0A050'), hcLight: compatibilityColor('A04A00') },
	localize('agentsCIBanner.buttonHoverBackground', 'Background color of the primary action, such as Fix Checks, when hovered in the banner shown when a pull request has failing checks.')
);

// ============================================================================
// Agents window graphic (Welcome page)
// ============================================================================

// `charts.orange` falls back to the translucent find match highlight, which disappears in high contrast.
export const agentsWindowGraphicOrange = registerColor(
	'agentsWindowGraphic.orange',
	{ dark: '#D18616', light: '#C26E00', hcDark: compatibilityColor('FFB04D'), hcLight: compatibilityColor('A34D00') },
	localize('agentsWindowGraphic.orange', 'Orange used for a project and for code in the graphic that explains the Agents window on the Welcome page.')
);
