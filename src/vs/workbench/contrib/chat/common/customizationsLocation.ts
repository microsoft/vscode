/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { ChatConfiguration } from './constants.js';

export type ChatCustomizationsLocation = 'sidebar' | 'sessionsHeader' | 'chatToolbar' | 'chatInput';

export const ChatCustomizationsInChatInputContext = ContextKeyExpr.equals(`config.${ChatConfiguration.ChatCustomizationsShowInChatInput}`, true);
