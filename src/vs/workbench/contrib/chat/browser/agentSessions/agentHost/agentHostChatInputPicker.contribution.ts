/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { isAncestorOfActiveElement } from '../../../../../../base/browser/dom.js';
import { localize2 } from '../../../../../../nls.js';
import { Action2, MenuId, registerAction2 } from '../../../../../../platform/actions/common/actions.js';
import { ClaudeSessionConfigKey } from '../../../../../../platform/agentHost/common/claudeSessionConfigKeys.js';
import { CodexSessionConfigKey } from '../../../../../../platform/agentHost/common/codexSessionConfigKeys.js';
import { SessionConfigKey } from '../../../../../../platform/agentHost/common/sessionConfigKeys.js';
import { ContextKeyExpr } from '../../../../../../platform/contextkey/common/contextkey.js';
import { ServicesAccessor } from '../../../../../../platform/instantiation/common/instantiation.js';
import { IsSessionsWindowContext, WorkspaceFolderCountContext } from '../../../../../common/contextkeys.js';
import type { IChatExecuteActionContext } from '../../actions/chatExecuteActions.js';
import { IChatWidgetService } from '../../chat.js';
import { ChatContextKeys, ChatContextKeyExprs } from '../../../common/actions/chatContextKeys.js';
import { agentHostWorktreeChoicesWhen, ChatAgentHostFolderChipVisible } from './agentHostNewWorktreeToggle.js';
import { SessionType } from '../../../common/chatSessionsService.js';

const modeAndPermissionsWhen = ContextKeyExpr.and(
	ChatContextKeys.enabled,
	ContextKeyExpr.or(
		ChatContextKeyExprs.isAgentHostSession,
		ContextKeyExpr.and(IsSessionsWindowContext.negate(), ChatContextKeys.chatSessionType.isEqualTo(SessionType.CloudSandbox)),
	),
);

/**
 * Agent-host pickers live under `MenuId.ChatInputSecondary` group
 * `'navigation'` because non-navigation groups are routed to the overflow
 * menu by VS Code's menu/toolbar convention.
 *
 * Order layout in the secondary toolbar (existing items annotated):
 *   0    OpenSessionTargetPickerAction        (Copilot CLI - Agent Host)
 *   0.5  OpenDelegationPickerAction
 *   0.7  OpenAgentHostModePickerAction        (NEW — Mode)
 *   0.8  OpenAgentHostAutoApprovePickerAction (NEW — Auto-Approve)
 *   0.9  OpenAgentHostPermissionModePickerAction (NEW — Claude Approvals)
 *   0.9  OpenAgentHostCodexApprovalsPickerAction (NEW — Codex Approvals)
 *   1    OpenPermissionPickerAction           (Manual permissions)
 *   1.1  OpenAgentHostFolderPickerAction      (NEW — Folder, multi-root only;
 *                                              ordered last to match the
 *                                              extension-host Copilot CLI)
 */

export class OpenAgentHostFolderPickerAction extends Action2 {
	static readonly ID = 'workbench.action.chat.openAgentHostFolderPicker';
	constructor() {
		super({
			id: OpenAgentHostFolderPickerAction.ID,
			title: localize2('agentHost.folderPicker', "Folder"),
			f1: false,
			// The working directory is an argument to session creation and is
			// fixed once the session has started (its first request), so the
			// chip stays visible afterwards, when it offers a real choice, but
			// is disabled.
			precondition: ContextKeyExpr.and(ChatContextKeys.enabled, ChatContextKeys.chatSessionIsEmpty),
			menu: [{
				id: MenuId.ChatInputSecondary,
				group: 'navigation',
				order: 1.1,
				// Only relevant when there is more than one root folder to choose
				// from and we are in a regular editor window (the agent sessions
				// window has its own workspace picker). Ordered last in the chip
				// row to match the extension-host Copilot CLI layout.
				when: ContextKeyExpr.and(
					ChatContextKeyExprs.isAgentHostSession,
					WorkspaceFolderCountContext.greater(1),
					IsSessionsWindowContext.negate(),
					// Equal-peer providers add every workspace folder automatically, so they do not need a primary picker.
					ChatContextKeys.chatAgentHostHasImmutablePrimaryWorkingDirectory,
					// Hidden by default; the harness decision reveals the picker (e.g. when several folders carry hooks),
					// so the chip never flashes visible-then-hidden while the decision is resolving.
					ChatContextKeys.chatAgentHostFolderPickerVisible,
				),
			}, {
				id: MenuId.ChatInputSecondary,
				group: 'navigation',
				order: 1.1,
				// With worktree support, a window with a single local folder offers New Worktree, the folder and its
				// worktrees; only while that is more than the folder, and not where a New Worktree checkbox stands in for it
				when: ContextKeyExpr.and(agentHostWorktreeChoicesWhen, ChatAgentHostFolderChipVisible),
			}],
		});
	}
	override async run(): Promise<void> { /* the action view item handles interaction */ }
}

export class OpenAgentHostModePickerAction extends Action2 {
	static readonly ID = 'workbench.action.chat.openAgentHostModePicker';
	constructor() {
		super({
			id: OpenAgentHostModePickerAction.ID,
			title: localize2('agentHost.modePicker', "Agent Mode"),
			f1: false,
			precondition: ChatContextKeys.enabled,
			menu: [{
				id: MenuId.ChatInputSecondary,
				group: 'navigation',
				order: 0.7,
				when: modeAndPermissionsWhen,
			}],
		});
	}
	override async run(): Promise<void> { /* the action view item handles interaction */ }
}

export class OpenAgentHostAutoApprovePickerAction extends Action2 {
	static readonly ID = 'workbench.action.chat.openAgentHostAutoApprovePicker';
	constructor() {
		super({
			id: OpenAgentHostAutoApprovePickerAction.ID,
			title: localize2('agentHost.autoApprovePicker', "Auto-Approve"),
			f1: false,
			precondition: ChatContextKeys.enabled,
			menu: [{
				id: MenuId.ChatInputSecondary,
				group: 'navigation',
				order: 0.8,
				when: modeAndPermissionsWhen,
			}],
		});
	}

	override async run(accessor: ServicesAccessor, context?: IChatExecuteActionContext): Promise<void> {
		// Toolbar focus does not necessarily update lastFocusedWidget.
		const widget = accessor.get(IChatWidgetService).getAllWidgets().find(candidate => isAncestorOfActiveElement(candidate.domNode));
		const input = widget?.input;
		if (!input || (context?.widget && context.widget !== widget)) {
			return;
		}
		const mode = input.getAgentHostPicker(SessionConfigKey.Mode);
		const picker = mode?.combinesPermissions ? mode : input.getAgentHostPicker(SessionConfigKey.AutoApprove);
		await picker?.showPermissions();
	}
}

export class OpenAgentHostPermissionModePickerAction extends Action2 {
	static readonly ID = 'workbench.action.chat.openAgentHostPermissionModePicker';
	constructor() {
		super({
			id: OpenAgentHostPermissionModePickerAction.ID,
			title: localize2('agentHost.permissionModePicker', "Approvals"),
			f1: false,
			precondition: ChatContextKeys.enabled,
			menu: [{
				id: MenuId.ChatInputSecondary,
				group: 'navigation',
				order: 0.9,
				when: ChatContextKeyExprs.isAgentHostSession,
			}],
		});
	}
	override async run(): Promise<void> { /* the action view item handles interaction */ }
}

export class OpenAgentHostCodexApprovalsPickerAction extends Action2 {
	static readonly ID = 'workbench.action.chat.openAgentHostCodexApprovalsPicker';
	constructor() {
		super({
			id: OpenAgentHostCodexApprovalsPickerAction.ID,
			title: localize2('agentHost.codexApprovalsPicker', "Approvals"),
			f1: false,
			precondition: ChatContextKeys.enabled,
			menu: [{
				id: MenuId.ChatInputSecondary,
				group: 'navigation',
				order: 0.9,
				when: ChatContextKeyExprs.isAgentHostSession,
			}],
		});
	}
	override async run(): Promise<void> { /* the action view item handles interaction */ }
}

export function getAgentHostPickerProperty(actionId: string): string | undefined {
	switch (actionId) {
		case OpenAgentHostModePickerAction.ID:
			return SessionConfigKey.Mode;
		case OpenAgentHostAutoApprovePickerAction.ID:
			return SessionConfigKey.AutoApprove;
		case OpenAgentHostPermissionModePickerAction.ID:
			return ClaudeSessionConfigKey.PermissionMode;
		case OpenAgentHostCodexApprovalsPickerAction.ID:
			return CodexSessionConfigKey.PermissionsPreset;
		default:
			return undefined;
	}
}

registerAction2(OpenAgentHostModePickerAction);
registerAction2(OpenAgentHostAutoApprovePickerAction);
registerAction2(OpenAgentHostPermissionModePickerAction);
registerAction2(OpenAgentHostCodexApprovalsPickerAction);
registerAction2(OpenAgentHostFolderPickerAction);
