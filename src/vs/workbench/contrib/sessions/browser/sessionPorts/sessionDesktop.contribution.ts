/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../../base/common/lifecycle.js';
import { isEqual } from '../../../../../base/common/resources.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { AccessibleViewRegistry } from '../../../../../platform/accessibility/browser/accessibleViewRegistry.js';
import { CommandsRegistry } from '../../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../../platform/configuration/common/configurationRegistry.js';
import { SyncDescriptor } from '../../../../../platform/instantiation/common/descriptors.js';
import { Registry } from '../../../../../platform/registry/common/platform.js';
import { EditorPaneDescriptor, IEditorPaneRegistry } from '../../../../browser/editor.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../common/contributions.js';
import { EditorExtensions, EditorsOrder, IEditorFactoryRegistry } from '../../../../common/editor.js';
import { IChatEntitlementService } from '../../../../services/chat/common/chatEntitlementService.js';
import { IEditorResolverService, RegisteredEditorPriority } from '../../../../services/editor/common/editorResolverService.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { AgentWorkbenchLayout, ISessionsHostLayoutService } from '../../../../services/sessions/browser/sessionsHostLayoutService.js';
import { ISessionPortsService, OPEN_SANDBOX_DESKTOP_COMMAND_ID, SESSION_DESKTOP_ENABLED_SETTING, supportsSessionDesktopPreview } from '../../../../services/sessions/common/sessionPorts.js';
import { SessionDesktopEditor, SessionDesktopEditorInput, SessionDesktopEditorSerializer } from './sessionDesktopEditor.js';
import { SessionDesktopEditorAccessibilityHelp, SessionDesktopEditorAccessibleView } from './sessionDesktopEditorAccessibility.js';

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	properties: {
		[SESSION_DESKTOP_ENABLED_SETTING]: {
			type: 'boolean',
			default: false,
			scope: ConfigurationScope.APPLICATION,
			tags: ['experimental', 'advanced'],
			experiment: { mode: 'auto' },
			markdownDescription: localize('sessions.sessionDesktop.enabled', "Show Desktop for sessions that support desktop preview. You can also interact with the desktop if the session supports it. Cloud sandboxes require {0}.", '`#chat.agentHost.cloudSandbox.portForwarding.enabled#`'),
		},
	},
});

class SessionDesktopEditorContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.sessionDesktopEditor';

	constructor(
		@ISessionsHostLayoutService layoutService: ISessionsHostLayoutService,
		@IWorkbenchEnvironmentService environmentService: IWorkbenchEnvironmentService,
		@IEditorResolverService editorResolverService: IEditorResolverService,
	) {
		super();
		if (layoutService.agentWorkbenchLayout !== AgentWorkbenchLayout.Desktop) {
			return;
		}
		this._register(Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(
			EditorPaneDescriptor.create(SessionDesktopEditor, SessionDesktopEditor.ID, localize('sessionDesktopEditor.label', "Desktop")),
			[new SyncDescriptor(SessionDesktopEditorInput)]
		));
		this._register(Registry.as<IEditorFactoryRegistry>(EditorExtensions.EditorFactory).registerEditorSerializer(SessionDesktopEditorInput.ID, SessionDesktopEditorSerializer));
		const resource = SessionDesktopEditorInput.RESOURCE;
		this._register(editorResolverService.registerEditor(`${resource.scheme}:${resource.path}`, {
			id: SessionDesktopEditorInput.EDITOR_ID,
			label: localize('sessionDesktopEditor.label', "Desktop"),
			priority: RegisteredEditorPriority.exclusive,
		}, { singlePerResource: true }, {
			createEditorInput: ({ resource, options }) => {
				const editor = SessionDesktopEditorInput.fromResource(resource, environmentService.isSessionsWindow);
				if (!editor) {
					throw new Error(localize('sessionDesktopEditor.invalidResource', "This Desktop tab cannot be opened in this window."));
				}
				return { editor, options };
			},
		}));
		if (!environmentService.isSessionsWindow) {
			this._register(CommandsRegistry.registerCommand(OPEN_SANDBOX_DESKTOP_COMMAND_ID, async (accessor, session: URI, portsId: string) => {
				if (!URI.isUri(session) || typeof portsId !== 'string' || accessor.get(IChatEntitlementService).sentiment.hidden || !accessor.get(IConfigurationService).getValue<boolean>(SESSION_DESKTOP_ENABLED_SETTING)) {
					return;
				}
				const ports = accessor.get(ISessionPortsService).getPorts(session, undefined);
				if (ports?.id !== portsId || !supportsSessionDesktopPreview(ports, undefined)) {
					return;
				}
				const editors = accessor.get(IEditorService);
				const existing = editors.getEditors(EditorsOrder.MOST_RECENTLY_ACTIVE).find(({ editor }) => editor instanceof SessionDesktopEditorInput && editor.target?.portsId === portsId && isEqual(editor.target.session, session));
				const input = existing?.editor ?? new SessionDesktopEditorInput({ session, portsId });
				const pane = await editors.openEditor(input, { pinned: true }, existing?.groupId);
				if (pane instanceof SessionDesktopEditor && pane.input === input) {
					pane.connectFromChat();
				}
			}));
		}
	}
}

registerWorkbenchContribution2(SessionDesktopEditorContribution.ID, SessionDesktopEditorContribution, WorkbenchPhase.BlockStartup);
AccessibleViewRegistry.register(new SessionDesktopEditorAccessibilityHelp());
AccessibleViewRegistry.register(new SessionDesktopEditorAccessibleView());
