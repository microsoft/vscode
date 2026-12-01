/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { RawContextKey } from '../../../../../platform/contextkey/common/contextkey.js';

/** Whether the window is in Agents mode, which the `workbench.agentFirst.enabled` setting decides. */
export const AgentsModeActive = new RawContextKey<boolean>('chatAgentsModeActive', false, true);
