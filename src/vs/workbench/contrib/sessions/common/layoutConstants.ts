/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { CHAT_DEFAULT_MAX_CONTENT_WIDTH } from '../../chat/common/widget/chatLayoutService.js';

export { AGENTS_FLOATING_PANEL_GAP } from '../../../common/agentsSizes.js';
/** Default width cap of the Agents window's centered content. Session views follow `chat.maxContentWidth` instead. */
export const AGENTS_CENTERED_CONTENT_MAX_WIDTH = CHAT_DEFAULT_MAX_CONTENT_WIDTH;
/** Horizontal padding of the session view's centered content; `--session-view-content-horizontal-padding` in `sessionView.css`. */
export const AGENTS_CONTENT_HORIZONTAL_PADDING = 24;
