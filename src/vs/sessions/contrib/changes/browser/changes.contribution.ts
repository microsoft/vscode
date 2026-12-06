/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../base/common/codicons.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize, localize2 } from '../../../../nls.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { registerIcon } from '../../../../platform/theme/common/iconRegistry.js';
import { IViewContainersRegistry, ViewContainerLocation, IViewsRegistry, Extensions as ViewContainerExtensions, WindowEnablement } from '../../../../workbench/common/views.js';
import { EditorPaneDescriptor, IEditorPaneRegistry } from '../../../../workbench/browser/editor.js';
import { EditorExtensions, IEditorFactoryRegistry } from '../../../../workbench/common/editor.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../workbench/common/contributions.js';
import { CHANGES_VIEW_CONTAINER_ID, CHANGES_VIEW_ID, DEFAULT_SESSIONS_CHANGES_TEST_FILE_PATTERNS, SESSIONS_CHANGES_OPEN_SINGLE_FILE_DIFF_SETTING, SESSIONS_CHANGES_TEST_FILE_PATTERNS_SETTING } from '../../../../workbench/contrib/sessions/common/changes.js';
import { ChangesViewPane, DesktopChangesViewPane, ChangesViewPaneContainer } from '../../../../workbench/contrib/sessionChanges/browser/changesView.js';
import './changesView.contribution.js';
import { SessionChangesEditor } from '../../../../workbench/contrib/sessionChanges/browser/sessionChangesEditor.js';
import { SessionChangesEditorInput, SessionChangesEditorSerializer } from '../../../../workbench/contrib/sessionChanges/browser/sessionChangesEditorInput.js';
import { IsPhoneLayoutContext, SessionHasWorkspaceContext } from '../../../../workbench/contrib/sessions/common/contextkeys.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { ISessionChangesService, SessionChangesService } from '../../../../workbench/contrib/sessionChanges/browser/sessionChangesService.js';
import './changesActions.js';
import './changesViewActions.js';
import '../../../../workbench/contrib/sessionChanges/browser/changesEditorActions.js';
import './checksActions.js';
import './sessionActionContextKeys.contribution.js';
import './sessionSyncChanges.js';
import { KeyCode, KeyMod } from '../../../../base/common/keyCodes.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { ChangesViewService } from '../../../../workbench/contrib/sessionChanges/browser/changesViewService.js';
import { IChangesEditorScope, IChangesViewService, NoChangesEditorScope } from '../../../../workbench/contrib/sessions/common/changesViewService.js';
import { AccessibleViewRegistry } from '../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { SessionsChangesAccessibilityHelp } from '../../../../workbench/contrib/sessionChanges/browser/sessionsChangesAccessibilityHelp.js';
import { AgentWorkbenchLayout, ISessionsHostLayoutService } from '../../../../workbench/services/sessions/browser/sessionsHostLayoutService.js';
import { ChangesActivityContribution } from './changesActivity.js';

/**
 * Registers the custom desktop Changes editor (multi-diff pane with the header
 * toolbar) and its serializer for the desktop workbench. In the mobile
 * workbench, changes open as a plain multi-diff editor instead. Registered at
 * startup (before editor restore) so persisted Changes tabs can be deserialized.
 */
class DesktopChangesEditorContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.sessions.desktopChangesEditor';

	constructor(
		@ISessionsHostLayoutService layoutService: ISessionsHostLayoutService,
	) {
		super();

		if (layoutService.agentWorkbenchLayout !== AgentWorkbenchLayout.Desktop) {
			return;
		}

		this._register(Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(
			EditorPaneDescriptor.create(SessionChangesEditor, SessionChangesEditor.ID, localize('sessionChangesEditor.label', "Changes")),
			[new SyncDescriptor(SessionChangesEditorInput)]
		));

		this._register(Registry.as<IEditorFactoryRegistry>(EditorExtensions.EditorFactory).registerEditorSerializer(
			SessionChangesEditorInput.ID,
			SessionChangesEditorSerializer
		));
	}
}

registerWorkbenchContribution2(DesktopChangesEditorContribution.ID, DesktopChangesEditorContribution, WorkbenchPhase.BlockStartup);
registerWorkbenchContribution2(ChangesActivityContribution.ID, ChangesActivityContribution, WorkbenchPhase.AfterRestored);

AccessibleViewRegistry.register(new SessionsChangesAccessibilityHelp());


const changesViewIcon = registerIcon('changes-view-icon', Codicon.gitCompare, localize2('changesViewIcon', 'View icon for the Changes view.').value);

const viewContainersRegistry = Registry.as<IViewContainersRegistry>(ViewContainerExtensions.ViewContainersRegistry);

const changesViewContainer = viewContainersRegistry.registerViewContainer({
	id: CHANGES_VIEW_CONTAINER_ID,
	title: localize2('changes', 'Changes'),
	icon: changesViewIcon,
	order: 10,
	ctorDescriptor: new SyncDescriptor(ChangesViewPaneContainer),
	storageId: CHANGES_VIEW_CONTAINER_ID,
	hideIfEmpty: true,
	openCommandActionDescriptor: {
		id: CHANGES_VIEW_CONTAINER_ID,
		mnemonicTitle: localize({ key: 'miChanges', comment: ['&& denotes a mnemonic'] }, "Chan&&ges"),
		keybindings: {
			primary: 0,
			win: { primary: KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.KeyG },
			linux: { primary: KeyMod.CtrlCmd | KeyMod.Shift | KeyCode.KeyG },
			mac: { primary: KeyMod.WinCtrl | KeyMod.Shift | KeyCode.KeyG },
		},
		order: 1,
	},
	windowEnablement: WindowEnablement.Sessions
}, ViewContainerLocation.AuxiliaryBar);

const viewsRegistry = Registry.as<IViewsRegistry>(ViewContainerExtensions.ViewsRegistry);

export const changesViewWhen = ContextKeyExpr.and(IsPhoneLayoutContext.negate(), SessionHasWorkspaceContext);

/**
 * Registers the Changes view with the presentation-appropriate pane class:
 * {@link DesktopChangesViewPane} in the desktop workbench and
 * {@link ChangesViewPane} in the mobile workbench.
 */
class ChangesViewContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.sessions.changesView';

	constructor(
		@ISessionsHostLayoutService layoutService: ISessionsHostLayoutService,
	) {
		super();

		const ctor = layoutService.agentWorkbenchLayout === AgentWorkbenchLayout.Desktop ? DesktopChangesViewPane : ChangesViewPane;
		viewsRegistry.registerViews([{
			id: CHANGES_VIEW_ID,
			name: localize2('changes', 'Changes'),
			containerIcon: changesViewIcon,
			ctorDescriptor: new SyncDescriptor(ctor),
			canToggleVisibility: false,
			canMoveView: false,
			weight: 100,
			order: 1,
			when: changesViewWhen,
			windowEnablement: WindowEnablement.Sessions,
		}], changesViewContainer);
	}
}

registerWorkbenchContribution2(ChangesViewContribution.ID, ChangesViewContribution, WorkbenchPhase.BlockStartup);

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	id: 'sessions',
	properties: {
		[SESSIONS_CHANGES_OPEN_SINGLE_FILE_DIFF_SETTING]: {
			type: 'boolean',
			tags: ['preview'],
			description: localize('sessions.changes.openSingleFileDiff', "Controls whether clicking a file in the Changes view opens a single file diff editor instead of the multi file diff editor."),
			default: false,
		},
		[SESSIONS_CHANGES_TEST_FILE_PATTERNS_SETTING]: {
			type: 'object',
			markdownDescription: localize('sessions.changes.testFilePatterns', "Configure [glob patterns](https://aka.ms/vscode-glob-patterns) that identify test files for Separate Test Files in the Agents window Changes view. Patterns are matched against the path of each changed file relative to its session folder. Set a pattern to `false` to disable it, including a default pattern."),
			default: DEFAULT_SESSIONS_CHANGES_TEST_FILE_PATTERNS,
			additionalProperties: {
				type: 'boolean',
				description: localize('sessions.changes.testFilePatterns.boolean', "The glob pattern to match test files against. Set to true or false to enable or disable the pattern."),
			},
			scope: ConfigurationScope.RESOURCE,
		},
	},
});

registerSingleton(IChangesViewService, ChangesViewService, InstantiationType.Delayed);
registerSingleton(ISessionChangesService, SessionChangesService, InstantiationType.Delayed);
registerSingleton(IChangesEditorScope, NoChangesEditorScope, InstantiationType.Delayed);
