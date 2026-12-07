/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { ServicesAccessor } from '../../../../editor/browser/editorExtensions.js';
import { getActiveElement, isHTMLElement } from '../../../../base/browser/dom.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { localize } from '../../../../nls.js';
import { AccessibleContentProvider, AccessibleViewProviderId, AccessibleViewType } from '../../../../platform/accessibility/browser/accessibleView.js';
import { IAccessibleViewImplementation } from '../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { IViewsService } from '../../../services/views/common/viewsService.js';
import { AccessibilityVerbositySettingId } from '../../accessibility/browser/accessibilityConfiguration.js';
import { ActiveEditorContext, EditorAreaFocusContext, FocusedViewContext } from '../../../common/contextkeys.js';
import { CHANGES_VIEW_ID, CreatePullRequestFocusedContext } from '../../sessions/common/changes.js';
import { ChangesViewPane } from './changesView.js';
import { SessionChangesEditorInput } from './sessionChangesEditorInput.js';

/**
 * Accessibility help dialog for the Changes view. Documents the file tree and
 * the collapsible Checks section beneath it, and how to operate them with the
 * keyboard.
 */
export class SessionsChangesAccessibilityHelp implements IAccessibleViewImplementation {
	readonly priority = 115;
	readonly name = 'sessionsChanges';
	readonly type = AccessibleViewType.Help;
	readonly when = ContextKeyExpr.or(
		FocusedViewContext.isEqualTo(CHANGES_VIEW_ID),
		CreatePullRequestFocusedContext,
		ContextKeyExpr.and(EditorAreaFocusContext, ActiveEditorContext.isEqualTo(SessionChangesEditorInput.EDITOR_ID)),
	);

	getProvider(accessor: ServicesAccessor) {
		const focusedElement = getActiveElement();
		if (isHTMLElement(focusedElement) && focusedElement.closest('.create-pull-request-widget')) {
			return new AccessibleContentProvider(
				AccessibleViewProviderId.SessionsChanges,
				{ type: AccessibleViewType.Help },
				() => [
					localize('sessionsChanges.createPR.overview', "You are in the Create Pull Request form. Title and description are generated in the background. Each field shows a loading indicator and reports a busy state until generation finishes. Your remembered options are shown immediately and can be changed while generation is in progress. You may start editing immediately; generated text never replaces your edits."),
					localize('sessionsChanges.createPR.branches', "The header identifies the repository, followed by the base branch on the left and source branch on the right. The arrow points toward the base branch that will receive the changes."),
					localize('sessionsChanges.createPR.navigation', "Use Tab and Shift+Tab to move between fields and buttons. Use arrow keys to choose a merge option and Space to toggle Create as Draft."),
					localize('sessionsChanges.createPR.draft', "Create as Draft keeps the pull request in draft until it is ready for review."),
					localize('sessionsChanges.createPR.merge', "Merge Manually leaves merging to you. Selecting Agent Merge reveals checkboxes for addressing reviews, fixing CI failures, and resolving conflicts or behind branches. Merge Pull Request lets you turn merging off, merge only if Agent Merge made no changes, or merge when ready. Session settings are changed only on submission, not when opening or cancelling the form. Auto-Merge asks GitHub to merge when requirements pass and lets you choose an allowed merge method. GitHub auto-merge is not available for drafts."),
					localize('sessionsChanges.createPR.preferences', "Draft, merge options, and the last-used submission action are remembered across sessions in this profile, even if you cancel. Title and description are kept in memory when you dismiss and reopen the form for the same session and branches. Cancel discards this content. Unavailable options are not applied, but your preferences are kept for repositories and hosts that support them."),
					localize('sessionsChanges.createPR.autopilot', "Where artifact integrations are enabled, Autopilot replaces Agent Merge. Selecting Autopilot reveals the pull request's Autopilot rules as checkboxes: Automatically Address Reviews, Automatically Fix CI, Automatically Update Branch, and, when Create as Draft is checked, Automatically Mark Ready. Merge Automatically When Ready lets you choose Off, When Not Changed, which merges only when Autopilot made no changes, or On, which merges even when it did. The rules are turned on for the new pull request only on submission."),
					localize('sessionsChanges.createPR.agentMergeHints', "Each Agent Merge and Autopilot checkbox has a description explaining what it does and when it acts. Focus a checkbox to hear its description, or hover over the info icon after its label to read it. Press Space to toggle it."),
					localize('sessionsChanges.createPR.submit', "Create PR is disabled while details are being generated. It closes the form immediately, then commits and pushes your changes and creates the pull request in the background. When available, Tab to Pull Request Actions and press Enter or Space to open the dropdown. Send Create PR Message is available even during generation. It asks this session's agent to create the pull request with your selected options and generate its own title and description, without using the form's text. The last-used action becomes the primary button. Control+Enter on Windows and Linux, or Command+Enter on macOS, runs that primary action. Press Escape to dismiss the dropdown, or Escape in the form to close without submitting and keep your text. Cancel closes the form and discards your text."),
				].join('\n'),
				() => focusedElement.focus(),
				AccessibilityVerbositySettingId.SessionsChanges,
			);
		}
		const viewsService = accessor.get(IViewsService);
		const inEditor = isHTMLElement(focusedElement) && !!focusedElement.closest('.session-changes-editor');
		// Where the Changes editor draws its own header, such as in an editor window, there are no Changes view, Details and
		// Run Code Review, and its header row offers its actions.
		const inEditorWindow = isHTMLElement(focusedElement) && !!focusedElement.closest('.session-changes-editor.offers-header-actions');

		const content: string[] = [];
		content.push(inEditor
			? localize('sessionsChanges.editorOverview', "You are in the Changes editor. It shows the changed files and their diffs for the current session.")
			: localize('sessionsChanges.overview', "You are in the Changes view. It shows the files changed by the current session as a tree, followed by a collapsible Checks section."));
		content.push(localize('sessionsChanges.empty', "When there are no changed files, use Tab to reach Open Files and Search in Files. Use Up Arrow and Down Arrow to move between those actions, and Enter or Space to run one."));
		if (inEditorWindow) {
			content.push(localize('sessionsChanges.editorWindowActions', "The Changes editor shows its actions on the right of its header row: the session's changeset operations, such as Commit, when available, Toggle Files, which shows or hides the list of changed files beside the diffs, and More Actions with the diff actions, such as Diff View and Word Wrap. Use the dropdown beside Toggle Files to switch between View as List and View as Tree, and to put the list on the left or right of the diffs."));
			content.push(localize('sessionsChanges.editorWindowOperations', "When available, a changed file's toolbar provides actions such as Open File, Viewed, and Discard Changes. Destructive actions ask for confirmation and are disabled while the agent is working. Use Tab and Shift+Tab to move between the diffs and toolbar actions."));
			content.push(localize('sessionsChanges.editorWindowDiffView', "The Toggle Preferred Diff View command switches the diffs between inline and automatic layout{0}.", '<keybinding:toggle.diff.renderSideBySide>'));
			return new AccessibleContentProvider(
				AccessibleViewProviderId.SessionsChanges,
				{ type: AccessibleViewType.Help },
				() => content.join('\n'),
				() => {
					if (isHTMLElement(focusedElement) && focusedElement.isConnected) {
						focusedElement.focus();
					}
				},
				AccessibilityVerbositySettingId.SessionsChanges,
			);
		}
		if (!inEditor) {
			content.push(localize('sessionsChanges.tree', "Use the up and down arrow keys to move between changed files, and the left and right arrow keys to collapse or expand folders. Press Enter to open the selected file's diff."));
			content.push(localize('sessionsChanges.checks', "The Checks section lists the continuous integration checks for the session's pull request. Its header is a button: press Enter or Space to collapse or expand it{0}.", '<keybinding:sessions.action.revealCIChecks>'));
		}
		content.push(localize('sessionsChanges.repositories', "When the chat's changes are in several repositories, the files are grouped under a row for each repository, which says why its changes could not be loaded, if they could not. The Repository picker beside the changeset picker shows the changes of all repositories, or of one. With one repository shown, the actions, base branch and pull request are that repository's own. Branch and Uncommitted changes are shown one repository at a time, starting with the repository of the chat's default folder, so All Repositories is unavailable for them. Selecting another changeset shows all repositories again, or the default repository for Branch and Uncommitted changes."));
		content.push(localize('sessionsChanges.viewMode', "The Changes view can show files as a tree or a flat list. Use the dropdown beside Toggle Details in the editor toolbar of the Changes editor, Files View in the More Actions menu of the editor title area, or the view's toolbar actions, to switch between View as List and View as Tree. These menus show both options and mark the active one as selected."));
		content.push(localize('sessionsChanges.editorActions', "Run Code Review and the diff actions of the Changes editor are on the right of its header row, above the diffs. Use its More Actions menu for diff actions. Commit, when available, is in the toolbar beside the editor tabs. In the desktop Agents window, Commit is on the right of the header row instead, in the same row as the changeset picker."));
		content.push(localize('sessionsChanges.operations', "When available, a changed file's toolbar provides actions such as Discard Changes. Destructive actions ask for confirmation and are disabled while the agent is working. The Changes toolbar or editor title bar also provides actions to commit, merge, sync, or create a pull request. When Agent Merge is the primary action, activate it to toggle Agent Merge and use its dropdown to configure it. Use Tab and Shift+Tab to move between the file list and toolbar actions."));
		content.push(localize('sessionsChanges.createPR', "For Agent Host sessions, Create PR opens a form with generated, editable title and description, a draft checkbox, and merge options. The form appears while generation is in progress and preserves anything you type. Use Tab to navigate and Escape to dismiss while keeping your text. Cancel discards your text."));
		content.push(localize('sessionsChanges.diffView', "Use Diff View in the editor title area's More Actions menu to select inline, side-by-side, or automatic layout. The Toggle Preferred Diff View command switches between inline and automatic layout{0}.", '<keybinding:toggle.diff.renderSideBySide>'));
		content.push(localize('sessionsChanges.editorWordWrap', "Use Word Wrap in the editor title area's More Actions menu to control word wrapping independently for code and multi-diff editors in the Agents window."));
		content.push(localize('sessionsChanges.floatingDetails', "The dropdown beside Toggle Details in the editor toolbar offers the details positions, including Floating, and marks only the active layout as selected. Choose a docked position to leave floating mode and place the view to the left or right of, above, or below editor content inside the side panel, without moving the panel relative to chat. Drag the divider to resize, or focus this view and run Increase Current View Size or Decrease Current View Size. Floating mode shows a compact icon-and-title widget. Hover over the title or Tab to the compact widget to preview details and focus Keep Expanded. Pointer exit starts a short, cancelable collapse delay; opening a file or diff collapses immediately without a delay or collapse animation, but expanding a folder does not. Activate Keep Expanded to pin it open across selections. Activate Unpin to return to hover-preview mode without collapsing the view or moving focus. Normal pointer-exit, focus-loss, and item-opening dismissal then resume. Press Escape to collapse it explicitly. The pin button only appears while expanded. Clicking the title or header does not change the pin state. Toggle Details in the editor toolbar, or its keyboard shortcut, shows or hides the whole widget. View-focus commands reveal and keep it open. Drag the Move grip to reposition the widget within the editor, or Tab to the grip and use Arrow keys. Shift uses larger steps; Home or double-clicking resets its position. The panel expands away from its anchored edges. The view fits its contents up to the saved height limit; larger lists scroll. Resizing sets that limit instead of adding blank space below short lists. Tab to the expanded widget's width or height resize handle and use the indicated arrow keys to resize; Shift uses larger steps and Home resets that dimension."));

		content.push(localize('sessionsChanges.floatingMarkdown', "The floating Files widget remains available alongside Markdown Editor and Markdown previews. Docked details retain their usual editor eligibility."));
		content.push(localize('sessionsChanges.floatingDetailsFocus', "A preview stays open while keyboard focus is inside it, even if the pointer leaves. Moving focus away dismisses the preview when the pointer is outside. Opening a file or diff still collapses an unpinned preview immediately."));
		content.push(localize('sessionsChanges.floatingDetailsResize', "Increase Current View Size and Decrease Current View Size resize the floating view while its tree or header has focus. Its saved docked height is unchanged."));
		content.push(localize('sessionsChanges.testFileFilter', "The dropdown beside Toggle Details in the Changes editor, Files View in the More Actions menu of the editor title area, and the Changes view title menu also contain Separate Test Files. When it is selected, files whose paths match the glob patterns of the `sessions.changes.testFilePatterns` setting appear in a collapsible Test Files section at the end of the Changes view, and their diffs follow the other diffs in the Changes editor. A Changes editor that shows its own files list beside the diffs, such as in a chat window, does not separate test files."));

		return new AccessibleContentProvider(
			AccessibleViewProviderId.SessionsChanges,
			{ type: AccessibleViewType.Help },
			() => content.join('\n'),
			() => {
				if (inEditor && isHTMLElement(focusedElement) && focusedElement.isConnected) {
					focusedElement.focus();
					return;
				}
				const view = viewsService.getViewWithId<ChangesViewPane>(CHANGES_VIEW_ID);
				view?.focus();
			},
			AccessibilityVerbositySettingId.SessionsChanges,
		);
	}
}
