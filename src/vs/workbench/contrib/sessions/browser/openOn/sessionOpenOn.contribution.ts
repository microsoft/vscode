/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../../base/common/codicons.js';
import { createCommandUri, IMarkdownString, MarkdownString } from '../../../../../base/common/htmlContent.js';
import { Disposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { isWeb } from '../../../../../base/common/platform.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize, localize2 } from '../../../../../nls.js';
import { AgentHostOpenOnWebAndMobileSettingId } from '../../../../../platform/agentHost/common/agentService.js';
import { CLOUD_SANDBOX_TASK_SCHEME, cloudSandboxTaskMobileUrl, cloudSandboxTaskResource, cloudSandboxTaskWebUrl, getCloudSandboxTaskId } from '../../../../../platform/agentHost/common/cloudSandboxAgentHost.js';
import { Action2, ISubmenuItem, MenuId, MenuRegistry, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { ContextKeyExpr } from '../../../../../platform/contextkey/common/contextkey.js';
import { IsWebContext } from '../../../../../platform/contextkey/common/contextkeys.js';
import { IInstantiationService, ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { IOpenerService } from '../../../../../platform/opener/common/opener.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../common/contributions.js';
import { ActiveEditorContext, IsPhoneLayoutContext, ResourceContextKey } from '../../../../common/contextkeys.js';
import { ISession } from '../../../../services/sessions/common/session.js';
import { isMarshalledAgentSessionContext } from '../../../chat/browser/agentSessions/agentSessionsModel.js';
import { ContinueOnPhoneDialog } from '../../../chat/browser/continueOnPhone/continueOnPhoneDialog.js';
import { ChatInputNotificationSeverity, IChatInputNotification, IChatInputNotificationService } from '../../../chat/browser/widget/input/chatInputNotificationService.js';
import { ChatEditorInput } from '../../../chat/browser/widgetHosts/editor/chatEditorInput.js';
import { ChatContextKeys } from '../../../chat/common/actions/chatContextKeys.js';
import { IChatService } from '../../../chat/common/chatService/chatService.js';
import { getAgentsWebSessionLink } from '../../common/agentsWebLink.js';
import { SessionHasWebUrlContext, SessionIsCreatedContext, SessionItemIsMultiSelectionContext } from '../../common/contextkeys.js';
import { ISessionsManagementService } from '../../common/sessionsManagement.js';
import { Menus, SessionHeaderMenus } from '../menus.js';
import { ISessionsService } from '../sessionsService.js';

export const OPEN_SESSION_ON_WEB_COMMAND_ID = 'sessions.openOnWeb';
export const OPEN_SESSION_ON_MOBILE_COMMAND_ID = 'sessions.openOnMobile';
const CLOUD_SESSION_READY_NOTIFICATION_ID = 'cloudSession.openOnWebAndMobile';

const OpenOnEnabledContext = ContextKeyExpr.and(ChatContextKeys.enabled, ContextKeyExpr.has(`config.${AgentHostOpenOnWebAndMobileSettingId}`));

/** A session that can be continued on the web and in GitHub Mobile. */
export interface IOpenOnTarget {
	/** The resource that identifies the session on every machine, such as `cloud-sandbox-task:/<taskId>`. */
	readonly sessionResource: URI;
	/** The session's GitHub task page, which GitHub Mobile opens in the app. */
	readonly webUrl: URI;
	readonly title?: string;
}

function fromCloudTask(resource: URI, title?: string): IOpenOnTarget | undefined {
	const taskId = getCloudSandboxTaskId(resource);
	return taskId !== undefined ? { sessionResource: cloudSandboxTaskResource(taskId), webUrl: cloudSandboxTaskWebUrl(taskId), title } : undefined;
}

function isSession(thing: unknown): thing is ISession {
	return typeof thing === 'object' && thing !== null && URI.isUri((thing as ISession).resource) && typeof (thing as ISession).sessionId === 'string';
}

/**
 * The session an Open on action targets, from what its menu passes: the sessions of a sessions list row or a session
 * header, the item of the Agent Sessions list, the resource of a chat editor, or the resource a chat link names.
 * A bare resource carries no title, so `getTitle` looks it up.
 */
export function resolveOpenOnTarget(arg: unknown, getTitle?: (sessionResource: URI) => string | undefined): IOpenOnTarget | undefined {
	if (Array.isArray(arg)) {
		return arg.length === 1 ? resolveOpenOnTarget(arg[0], getTitle) : undefined;
	}
	if (isMarshalledAgentSessionContext(arg)) {
		return arg.sessions.length <= 1 ? fromCloudTask(arg.session.resource, arg.session.label) : undefined;
	}
	if (isSession(arg)) {
		const webUrl = arg.webUrl?.get();
		return webUrl ? { sessionResource: arg.resource, webUrl, title: arg.title.get() } : undefined;
	}
	let resource: URI | undefined;
	if (URI.isUri(arg)) {
		resource = arg;
	} else if (typeof arg === 'string') {
		try {
			resource = URI.parse(arg, true);
		} catch {
			return undefined;
		}
	}
	const target = resource && fromCloudTask(resource);
	return target && { ...target, title: getTitle?.(target.sessionResource) };
}

function resolveTarget(accessor: ServicesAccessor, arg: unknown): IOpenOnTarget | undefined {
	const sessionsManagementService = accessor.get(ISessionsManagementService);
	const chatService = accessor.get(IChatService);
	// A session header's toolbar passes its session; without one, the active pane's session is the target.
	return resolveOpenOnTarget(arg ?? accessor.get(ISessionsService).activePane.get()?.session.get(),
		resource => sessionsManagementService.getSession(resource)?.title.get() ?? chatService.getSessionTitle(resource));
}

const singleTargetPrecondition = ContextKeyExpr.and(SessionItemIsMultiSelectionContext.negate(), ChatContextKeys.hasMultipleAgentSessionsSelected.negate());

registerAction2(class OpenSessionOnWebAction extends Action2 {
	constructor() {
		super({
			id: OPEN_SESSION_ON_WEB_COMMAND_ID,
			title: localize2('openSessionOnWeb', "Web"),
			precondition: singleTargetPrecondition,
			menu: {
				id: Menus.SessionOpenOn,
				group: 'navigation',
				order: 1,
				// The web app already shows the session.
				when: IsWebContext.negate(),
			},
		});
	}

	override async run(accessor: ServicesAccessor, arg?: unknown): Promise<void> {
		const target = resolveTarget(accessor, arg);
		if (target) {
			await accessor.get(IOpenerService).open(getAgentsWebSessionLink(target.sessionResource, accessor.get(IProductService).quality), { openExternal: true });
		}
	}
});

registerAction2(class OpenSessionOnMobileAction extends Action2 {
	constructor() {
		super({
			id: OPEN_SESSION_ON_MOBILE_COMMAND_ID,
			title: localize2('openSessionOnMobile', "Mobile"),
			precondition: singleTargetPrecondition,
			menu: {
				id: Menus.SessionOpenOn,
				group: 'navigation',
				order: 2,
				// A phone continues the session where it is.
				when: IsPhoneLayoutContext.negate(),
			},
		});
	}

	override async run(accessor: ServicesAccessor, arg?: unknown): Promise<void> {
		const target = resolveTarget(accessor, arg);
		if (!target) {
			return;
		}
		const dialog = accessor.get(IInstantiationService).createInstance(ContinueOnPhoneDialog, { url: cloudSandboxTaskMobileUrl(target.webUrl), title: target.title });
		try {
			await dialog.show();
		} finally {
			dialog.dispose();
		}
	}
});

const openOnTitle = localize2('openOn', "Open on");
MenuRegistry.appendMenuItems([
	{
		id: Menus.SessionItemContextMenu,
		item: { submenu: Menus.SessionOpenOn, title: openOnTitle, group: 'navigation', order: 2, when: ContextKeyExpr.and(OpenOnEnabledContext, SessionHasWebUrlContext) },
	},
	...SessionHeaderMenus.map((id): { id: MenuId; item: ISubmenuItem } => ({
		id,
		// Next to Open in Window.
		item: { submenu: Menus.SessionOpenOn, title: openOnTitle, group: 'secondary/4_pin', order: 15, when: ContextKeyExpr.and(OpenOnEnabledContext, SessionHasWebUrlContext, SessionIsCreatedContext) },
	})),
	{
		id: MenuId.AgentSessionsContext,
		item: { submenu: Menus.SessionOpenOn, title: openOnTitle, group: 'navigation', order: 4, when: ContextKeyExpr.and(OpenOnEnabledContext, ChatContextKeys.agentSessionType.isEqualTo(CLOUD_SANDBOX_TASK_SCHEME)) },
	},
	{
		id: MenuId.EditorTitle,
		item: { submenu: Menus.SessionOpenOn, title: openOnTitle, group: '3_open', order: 5, when: ContextKeyExpr.and(OpenOnEnabledContext, ActiveEditorContext.isEqualTo(ChatEditorInput.EditorID), ResourceContextKey.Scheme.isEqualTo(CLOUD_SANDBOX_TASK_SCHEME)) },
	},
]);

/**
 * The note in the transcript of a cloud session, under its first request, with links that continue the session on the
 * web and in GitHub Mobile.
 */
export function createCloudSessionReadyNotification(isEnabled: () => boolean, offerWeb = !isWeb): IChatInputNotification {
	return {
		id: CLOUD_SESSION_READY_NOTIFICATION_ID,
		placement: 'transcript',
		telemetryId: CLOUD_SESSION_READY_NOTIFICATION_ID,
		severity: ChatInputNotificationSeverity.Info,
		icon: Codicon.pass,
		message: localize('cloudSessionReady', "Cloud session is ready."),
		description: undefined,
		actions: [],
		when: context => isEnabled() && getCloudSandboxTaskId(context.sessionResource) !== undefined,
		resolveBody: context => ({ description: getCloudSessionReadyDescription(context.sessionResource!, offerWeb), actions: [] }),
		dismissible: false,
		autoDismissOnMessage: false,
	};
}

function getCloudSessionReadyDescription(sessionResource: URI, offerWeb: boolean): IMarkdownString {
	const mobile = createCommandUri(OPEN_SESSION_ON_MOBILE_COMMAND_ID, sessionResource.toString()).toString();
	const value = offerWeb
		? localize({ key: 'cloudSessionReady.webAndMobile', comment: ['{Locked="]({0})"}', '{Locked="]({1})"}'] }, "Also available on [web]({0}) and [mobile]({1}).", createCommandUri(OPEN_SESSION_ON_WEB_COMMAND_ID, sessionResource.toString()).toString(), mobile)
		: localize({ key: 'cloudSessionReady.mobile', comment: ['{Locked="]({0})"}'] }, "Also available on [mobile]({0}).", mobile);
	return new MarkdownString(value, { isTrusted: { enabledCommands: [OPEN_SESSION_ON_WEB_COMMAND_ID, OPEN_SESSION_ON_MOBILE_COMMAND_ID] } });
}

class CloudSessionReadyNotificationContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.cloudSessionReadyNotification';

	constructor(
		@IChatInputNotificationService notificationService: IChatInputNotificationService,
		@IConfigurationService configurationService: IConfigurationService,
	) {
		super();
		notificationService.setNotification(createCloudSessionReadyNotification(() => configurationService.getValue<boolean>(AgentHostOpenOnWebAndMobileSettingId) === true));
		this._register(toDisposable(() => notificationService.deleteNotification(CLOUD_SESSION_READY_NOTIFICATION_ID)));
		this._register(configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(AgentHostOpenOnWebAndMobileSettingId)) {
				notificationService.refresh();
			}
		}));
	}
}

registerWorkbenchContribution2(CloudSessionReadyNotificationContribution.ID, CloudSessionReadyNotificationContribution, WorkbenchPhase.AfterRestored);
