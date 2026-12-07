/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ContextKeyExpr, RawContextKey } from '../../../../../platform/contextkey/common/contextkey.js';
import { ChatConfiguration } from '../../common/constants.js';

/** Whether the window is in Agents mode, which the `workbench.agentFirst.enabled` setting decides. */
export const AgentsModeActive = new RawContextKey<boolean>('chatAgentsModeActive', false, true);

/** Matches while worktree support of editor windows is on: by its setting, and always in Agents mode. */
export const EditorWindowWorktreeSupportEnabled = ContextKeyExpr.or(ContextKeyExpr.equals(`config.${ChatConfiguration.EditorWindowEnableWorktree}`, true), AgentsModeActive)!;
